"""执行单元/接口测试，并启动真实 HTTP 服务验证演示与持久化。"""
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent


def main():
    output = ROOT / "test-results"
    output.mkdir(exist_ok=True)
    suite = unittest.defaultTestLoader.discover(str(ROOT / "tests"))
    with (output / "unittest.txt").open("w", encoding="utf-8") as stream:
        result = unittest.TextTestRunner(stream=stream, verbosity=2).run(suite)
    summary = {"checked_at": datetime.now(timezone.utc).isoformat(), "tests_run": result.testsRun,
               "failures": len(result.failures), "errors": len(result.errors), "http_demo": "not_run", "workflow_scenarios_passed": 0}
    if result.wasSuccessful():
        with tempfile.TemporaryDirectory(prefix="patrol-smoke-", dir=output) as temporary:
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            environment = os.environ.copy()
            environment.update(PATROL_API_TOKEN=secrets.token_urlsafe(32), PATROL_DATA_DIR=temporary,
                               PATROL_API_URL=f"http://127.0.0.1:{port}", PYTHONIOENCODING="utf-8")
            environment["PATROL_ADMIN_TOKEN"] = secrets.token_urlsafe(32)
            environment["PATROL_GUARD_TOKENS"] = json.dumps({"G01": secrets.token_urlsafe(32), "G02": secrets.token_urlsafe(32)})
            command = [sys.executable, "-m", "uvicorn", "patrol.api:create_app", "--factory", "--host", "127.0.0.1", "--port", str(port)]
            with (output / "server.log").open("w", encoding="utf-8") as log:
                server = subprocess.Popen(command, cwd=ROOT, env=environment, stdout=log, stderr=log)
                try:
                    with httpx.Client(base_url=environment["PATROL_API_URL"], timeout=2, trust_env=False) as client:
                        for attempt in range(40):
                            try:
                                if client.get("/health").status_code == 200:
                                    break
                            except httpx.TransportError:
                                pass
                            if server.poll() is not None:
                                raise RuntimeError("服务启动失败，请检查 test-results/server.log")
                            time.sleep(0.25)
                        else:
                            raise RuntimeError("服务启动超时")
                        run = subprocess.run([sys.executable, "demo.py"], cwd=ROOT, env=environment,
                                             text=True, encoding="utf-8", capture_output=True, timeout=30, check=True)
                        (output / "http-demo.json").write_text(run.stdout, encoding="utf-8")
                        demo = json.loads(run.stdout)
                        assert demo["normal"]["category"] == "NIGHT_PERSON_CANDIDATE"
                        assert demo["repeated"]["duplicate"] is True
                        assert demo["normal"]["record_id"] == demo["repeated"]["record_id"]
                        assert demo["missing_ir"]["category"] == "INPUT_QUALITY"
                        assert len(demo["events"]["items"]) == 2
                        summary["http_demo"] = "passed"
                        workflow_run = subprocess.run([sys.executable, "demo_workflow.py"], cwd=ROOT, env=environment,
                            text=True, encoding="utf-8", capture_output=True, timeout=60, check=True)
                        (output / "workflow-demo.json").write_text(workflow_run.stdout, encoding="utf-8")
                        summary["workflow_scenarios_passed"] = json.loads(workflow_run.stdout)["scenarios_passed"]
                except Exception as exc:
                    summary["http_demo"] = "failed"
                    summary["http_error"] = str(exc)
                finally:
                    server.terminate()
                    try:
                        server.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        server.kill()
                        server.wait()
    (output / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0 if result.wasSuccessful() and summary["http_demo"] == "passed" and summary["workflow_scenarios_passed"] == 6 else 1


if __name__ == "__main__":
    raise SystemExit(main())
