"""真实 HTTP 的完整闭环和异常演示。设备、素材、检测结果明确标为模拟。"""
import io
import json
import os
import uuid
from datetime import datetime, timezone

import httpx
from PIL import Image


def main():
    base = os.environ.get("PATROL_API_URL", "http://127.0.0.1:8000")
    guards = json.loads(os.environ["PATROL_GUARD_TOKENS"])
    tokens = {"collector": os.environ["PATROL_API_TOKEN"], "admin": os.environ["PATROL_ADMIN_TOKEN"], **guards}
    reports = []
    with httpx.Client(base_url=base, timeout=15, trust_env=False) as client:
        def request(method, path, actor="collector", expected=200, **kwargs):
            response = client.request(method, path, headers={"Authorization": "Bearer " + tokens[actor]}, **kwargs)
            if response.status_code != expected:
                raise RuntimeError(f"{method} {path}: {response.status_code}: {response.text}")
            return response.json()

        def action(path, actor, expected=200, **body):
            return request("POST", path, actor, expected, json={"request_id": uuid.uuid4().hex, **body})

        for scenario in ["normal", "robot_offline", "no_resources", "missing_ir", "guard_rejected", "robot_failed"]:
            run_id = "flow-demo-" + uuid.uuid4().hex[:12]
            captured = datetime.now(timezone.utc).isoformat()

            def resource(resource_id, kind, online):
                return request("PUT", "/v1/resources", "admin", json={"resource_id": resource_id, "kind": kind,
                    "zone_id": "A", "online": online, "mode": "simulated", "run_id": run_id})

            resource("R01", "robot", scenario in {"normal", "missing_ir", "robot_failed"})
            resource("G01", "guard", scenario != "no_resources")
            if scenario == "guard_rejected":
                resource("G02", "guard", True)

            def asset(source="CAM01", modality="rgb"):
                buffer = io.BytesIO()
                Image.new("RGB", (64, 48), "white").save(buffer, "PNG")
                value = request("POST", "/v1/assets", expected=201, content=buffer.getvalue(), params={
                    "source_id": source, "modality": modality, "mode": "simulated", "run_id": run_id,
                    "captured_at": captured})
                return value["asset_id"]

            record = {"source_id": "CAM01", "source_record_id": "frame-1", "trace_id": "trace-1", "mode": "simulated",
                "run_id": run_id, "captured_at": captured, "scenario_at": "2026-11-28T23:00:00+08:00",
                "payload": {"kind": "observation", "camera_id": "CAM01", "zone_id": "A", "pair_id": "pair-1",
                    "rgb_asset_id": asset(), "ir_asset_id": None if scenario == "missing_ir" else asset(modality="ir"),
                    "model_id": "demo-detector-v1", "inference_mode": "simulated",
                    "targets": [{"label": "person", "score": 0.9, "bbox": [0.3, 0.2, 0.5, 0.7]}]}}
            submitted = request("POST", "/v1/records", json=record)
            repeated = request("POST", "/v1/records", json=record)
            assert repeated["duplicate"] and submitted["record_id"] == repeated["record_id"]
            event_id = submitted["event_id"]

            def view():
                return request("GET", f"/v1/workflow/events/{event_id}")

            initial = view()
            initial_state = initial["event"]["status"]
            initial_tasks = len(initial["tasks"])
            # 采集端不能通过猜测 event_id 越权关闭，也不接受前端传入的身份。
            action(f"/v1/events/{event_id}/close", "collector", expected=403)
            if scenario == "no_resources":
                assert initial_state == "PENDING_DISPATCH" and initial_tasks == 0
                resource("G01", "guard", True)

            def active():
                return next(t for t in view()["tasks"] if t["state"] in {"PENDING", "ACCEPTED"})

            task = active()
            if task["kind"] == "robot":
                if scenario == "robot_failed":
                    action(f"/v1/tasks/{task['task_id']}/robot-result", "admin", success=False, reason="模拟导航失败")
                else:
                    action(f"/v1/tasks/{task['task_id']}/robot-result", "admin", success=True, asset_ids=[asset("R01")])
                task = active()
            if scenario == "guard_rejected":
                action(f"/v1/tasks/{task['task_id']}/reject", "G01", reason="模拟：正在处理另一现场任务")
                task = active()
                assert task["resource_id"] == "G02"
            guard = task["resource_id"]
            action(f"/v1/events/{event_id}/close", guard, expected=409)
            action(f"/v1/tasks/{task['task_id']}/accept", guard)
            if scenario == "missing_ir":
                action(f"/v1/tasks/{task['task_id']}/guard-result", guard, expected=422,
                       resolution="authorized_entry", comment="尚未完成复核", evidence_verified=False)
            action(f"/v1/tasks/{task['task_id']}/guard-result", guard, resolution="authorized_entry",
                   comment="模拟演示：保安到场核实为授权进入；已完成现场与证据复核。", evidence_verified=True)
            action(f"/v1/events/{event_id}/close", guard)
            final = view()
            assert final["event"]["status"] == "CLOSED" and final["closure"]["guard_id"] == guard
            resources = request("GET", "/v1/resources", params={"mode": "simulated", "run_id": run_id})["items"]
            assert all(r["busy_task_id"] is None for r in resources)
            reports.append({"scenario": scenario, "run_id": run_id, "event_id": event_id,
                "initial_state": initial_state, "initial_task_count_after_duplicate": initial_tasks,
                "final_state": final["event"]["status"], "guard_id": guard, "resources_released": True,
                "tasks": final["tasks"], "closure": final["closure"], "timeline": final["timeline"]})
    print(json.dumps({"mode": "simulated", "orchestrator": "deterministic_rules", "scenarios_passed": len(reports),
                      "scenarios": reports}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
