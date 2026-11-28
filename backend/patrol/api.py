"""FastAPI 适配层。启动：uvicorn patrol.api:create_app --factory。"""
import hmac
import asyncio
import json
import os
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from .models import Envelope, Mode
from .service import DataError, MAX_FILE_BYTES, Pipeline
from .workflow import Workflow
from .workflow_api import build_router

PROJECT = Path(__file__).resolve().parents[1]


async def bounded_body(request: Request, maximum: int) -> bytes:
    chunks = bytearray()
    async for chunk in request.stream():
        if len(chunks) + len(chunk) > maximum:
            raise HTTPException(413, "请求体超出大小限制")
        chunks.extend(chunk)
    return bytes(chunks)


async def json_body(request):
    try:
        data = await bounded_body(request, 1024 * 1024)
        # 禁止 Python JSON 默认接受的 NaN / Infinity。
        return json.loads(data, parse_constant=lambda _: (_ for _ in ()).throw(ValueError("非有限数字")))
    except (UnicodeDecodeError, ValueError) as exc:
        raise HTTPException(400, "必须提交有效的 UTF-8 JSON") from exc


def create_app(root=None, config_path=None, token=None, admin_token=None, guard_tokens=None, worker=True):
    secret = token or os.environ.get("PATROL_API_TOKEN")
    if not secret or len(secret) < 24:
        raise RuntimeError("请设置至少 24 字符的 PATROL_API_TOKEN；服务默认只绑定本机")
    config_file = Path(config_path or os.environ.get("PATROL_CONFIG", PROJECT / "config.json"))
    pipeline = Pipeline(root or os.environ.get("PATROL_DATA_DIR", PROJECT / "data"),
                        json.loads(config_file.read_text(encoding="utf-8")))
    admin_secret = admin_token or os.environ.get("PATROL_ADMIN_TOKEN")
    guards = guard_tokens if guard_tokens is not None else json.loads(os.environ.get("PATROL_GUARD_TOKENS", "{}"))
    if not isinstance(guards, dict) or any(not isinstance(k, str) or not isinstance(v, str) or len(v) < 24 for k, v in guards.items()):
        raise RuntimeError("PATROL_GUARD_TOKENS 必须为 {保安编号: 至少24字符令牌}")
    if admin_secret and len(admin_secret) < 24:
        raise RuntimeError("PATROL_ADMIN_TOKEN 至少24字符")
    secrets = [secret, *guards.values(), *([admin_secret] if admin_secret else [])]
    if len(set(secrets)) != len(secrets):
        raise RuntimeError("采集端、管理端和各保安令牌必须互不相同")
    workflow = Workflow(pipeline)

    @asynccontextmanager
    async def lifespan(_):
        from starlette.concurrency import run_in_threadpool
        stop = asyncio.Event()

        async def recover():
            while not stop.is_set():
                try:
                    await run_in_threadpool(workflow.tick)
                except Exception as exc:
                    # 记录类型，避免将环境配置或敏感上下文写入日志。
                    with pipeline.connection(write=True) as db:
                        workflow.log(db, "workflow_worker_error", {"error_type": type(exc).__name__})
                try:
                    await asyncio.wait_for(stop.wait(), timeout=5)
                except asyncio.TimeoutError:
                    pass
        task = asyncio.create_task(recover()) if worker else None
        try:
            yield
        finally:
            stop.set()
            if task:
                await task

    app = FastAPI(title="校园巡检数据与协同处置后端", version="0.2.0", lifespan=lifespan)
    allowed_origins = [origin.strip() for origin in os.environ.get(
        "PATROL_CORS_ORIGINS", "http://127.0.0.1:8080,http://localhost:8080").split(",") if origin.strip()]
    app.add_middleware(CORSMiddleware, allow_origins=allowed_origins, allow_methods=["GET", "POST", "PUT", "OPTIONS"],
                       allow_headers=["Authorization", "Content-Type"], max_age=600)
    app.state.pipeline = pipeline
    app.state.workflow = workflow
    app.include_router(build_router(workflow, secret, admin_secret, guards))

    def ingest_and_advance(raw):
        result = pipeline.ingest(raw)
        if result.get("event_id"):
            result["workflow"] = workflow.advance(result["event_id"], raw.get("trace_id"))
        return result

    def authenticated(authorization: Annotated[str | None, Header()] = None):
        if authorization is None or not hmac.compare_digest(authorization.encode(), ("Bearer " + secret).encode()):
            raise HTTPException(401, "无效的接入令牌", headers={"WWW-Authenticate": "Bearer"})

    secured = [Depends(authenticated)]

    @app.exception_handler(DataError)
    async def data_error(_, error):
        return JSONResponse(status_code=error.status, content={"detail": str(error)})

    @app.get("/health")
    def health():
        return {"status": "ok", "version": "0.2.0", "orchestrator": "deterministic_rules"}

    @app.get("/v1/schema", dependencies=secured)
    def schema():
        return Envelope.model_json_schema()

    @app.post("/v1/assets", dependencies=secured, status_code=201)
    async def upload_asset(request: Request, source_id: str, mode: Mode, run_id: str,
                           captured_at: datetime, modality: str):
        body = await bounded_body(request, MAX_FILE_BYTES)
        # 解码和落盘放入线程池，避免阻塞 ASGI 事件循环。
        from starlette.concurrency import run_in_threadpool
        return await run_in_threadpool(pipeline.store_asset, body, {
            "source_id": source_id, "mode": mode, "run_id": run_id,
            "captured_at": captured_at, "modality": modality})

    @app.get("/v1/assets/{asset_id}", dependencies=secured)
    def get_asset(asset_id: str):
        return pipeline.asset(asset_id)

    @app.get("/v1/assets/{asset_id}/content", dependencies=secured)
    def download_asset(asset_id: str):
        meta = pipeline.asset(asset_id)
        path = pipeline.media / meta["sha256"]
        if not path.is_file():
            raise DataError("证据文件已丢失", 404)
        return FileResponse(path, media_type="application/octet-stream", filename=asset_id,
                            headers={"X-Content-Type-Options": "nosniff"})

    @app.post("/v1/records", dependencies=secured)
    async def ingest_record(request: Request):
        from starlette.concurrency import run_in_threadpool
        return await run_in_threadpool(ingest_and_advance, await json_body(request))

    @app.post("/v1/records/batch", dependencies=secured)
    async def ingest_batch(request: Request):
        from starlette.concurrency import run_in_threadpool
        rows = await json_body(request)
        if not isinstance(rows, list) or not 1 <= len(rows) <= 100:
            raise HTTPException(422, "批量请求必须包含 1~100 条记录")
        results = []
        # 逐条事务，显式返回每条失败；一条坏数据不会回滚其他数据。
        for index, row in enumerate(rows):
            try:
                results.append({"index": index, "result": await run_in_threadpool(ingest_and_advance, row)})
            except DataError as exc:
                results.append({"index": index, "error": str(exc), "http_status": exc.status})
        return {"items": results}

    @app.get("/v1/records/{record_id}", dependencies=secured)
    def get_record(record_id: str):
        return pipeline.record(record_id)

    @app.get("/v1/events", dependencies=secured)
    def get_events(mode: Mode, run_id: str, limit: int = Query(100, ge=1, le=500)):
        return {"items": pipeline.list_events(mode, run_id, limit)}

    @app.get("/v1/events/{event_id}", dependencies=secured)
    def get_event(event_id: str):
        return pipeline.event(event_id)

    @app.get("/v1/telemetry/latest", dependencies=secured)
    def get_telemetry(mode: Mode, run_id: str):
        return {"items": pipeline.latest_telemetry(mode, run_id)}

    @app.get("/v1/changes", dependencies=secured)
    def changes(after: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=500)):
        rows = pipeline.changes(after, limit)
        return {"items": rows, "next_cursor": rows[-1]["sequence"] if rows else after}

    return app
