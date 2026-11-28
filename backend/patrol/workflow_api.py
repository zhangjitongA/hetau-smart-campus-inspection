import hmac
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import Field, model_validator

from .models import Identifier, Mode, StrictModel


class ResourceUpdate(StrictModel):
    resource_id: Identifier
    mode: Mode
    run_id: Identifier
    kind: Literal["robot", "guard"]
    zone_id: Identifier
    online: bool
    on_duty: bool = True

    @model_validator(mode="after")
    def scope(self):
        if self.mode == "live" and self.run_id != "live":
            raise ValueError("live 模式必须使用 run_id=live")
        return self


class Action(StrictModel):
    request_id: Identifier


class Rejection(Action):
    reason: str = Field(min_length=1, max_length=1000)


class RobotResult(Action):
    success: bool
    asset_ids: list[Identifier] = Field(default_factory=list, max_length=20)
    reason: str = Field(default="", max_length=1000)


class GuardResult(Action):
    resolution: Literal["false_alarm", "authorized_entry", "resolved"]
    comment: str = Field(min_length=1, max_length=3000)
    evidence_verified: bool


def build_router(workflow, ingest_token, admin_token, guard_tokens):
    router = APIRouter()

    def role(required):
        def authenticate(request: Request, authorization: Annotated[str | None, Header()] = None):
            supplied = (authorization or "").encode()
            candidates = []
            if required in {"admin", "reader"} and admin_token:
                candidates.append(("admin", admin_token))
            if required in {"guard", "reader"}:
                candidates.extend(guard_tokens.items())
            if required == "reader":
                candidates.append(("collector", ingest_token))
            for actor, token in candidates:
                if hmac.compare_digest(supplied, ("Bearer " + token).encode()):
                    return actor
            workflow.denied(request.url.path, required)
            raise HTTPException(403, f"该操作需要 {required} 身份")
        return authenticate

    admin = role("admin")
    guard = role("guard")
    reader = role("reader")

    @router.put("/v1/resources", dependencies=[Depends(admin)])
    def register(body: ResourceUpdate):
        return workflow.register(body.model_dump())

    @router.get("/v1/resources", dependencies=[Depends(reader)])
    def resources(mode: Mode, run_id: str):
        return {"items": workflow.resources(mode, run_id)}

    @router.post("/v1/workflow/tick", dependencies=[Depends(admin)])
    def tick():
        return workflow.tick()

    @router.get("/v1/workflow/events/{event_id}", dependencies=[Depends(reader)])
    def event(event_id: str):
        return workflow.view(event_id)

    @router.get("/v1/workflow/overview", dependencies=[Depends(reader)])
    def overview(mode: Mode, run_id: str, limit: int = 200):
        return workflow.overview(mode, run_id, min(max(limit, 1), 500))

    @router.get("/v1/workflow/runs", dependencies=[Depends(reader)])
    def runs(mode: Mode, limit: int = 30):
        return {"items": workflow.runs(mode, min(max(limit, 1), 100))}

    @router.post("/v1/tasks/{task_id}/accept")
    def accept(task_id: str, body: Action, actor: str = Depends(guard)):
        return workflow.accept(actor, {**body.model_dump(), "task_id": task_id})

    @router.post("/v1/tasks/{task_id}/reject")
    def reject(task_id: str, body: Rejection, actor: str = Depends(guard)):
        return workflow.reject(actor, {**body.model_dump(), "task_id": task_id})

    @router.post("/v1/tasks/{task_id}/robot-result", dependencies=[Depends(admin)])
    def robot_result(task_id: str, body: RobotResult):
        return workflow.robot_result({**body.model_dump(), "task_id": task_id})

    @router.post("/v1/tasks/{task_id}/guard-result")
    def guard_result(task_id: str, body: GuardResult, actor: str = Depends(guard)):
        return workflow.submit_guard(actor, {**body.model_dump(), "task_id": task_id})

    @router.post("/v1/events/{event_id}/close")
    def close(event_id: str, body: Action, actor: str = Depends(guard)):
        return workflow.close(actor, {**body.model_dump(), "event_id": event_id})

    return router
