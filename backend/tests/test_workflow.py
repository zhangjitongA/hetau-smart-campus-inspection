import io
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from fastapi.testclient import TestClient
from PIL import Image

from patrol.api import create_app
from patrol.workflow import Workflow

COLLECTOR = "collector-test-secret-1234567890"
ADMIN = "admin-test-secret-123456789012345"
GUARD1 = "guard-one-test-secret-1234567890"
GUARD2 = "guard-two-test-secret-1234567890"


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.app = create_app(root=self.temp.name, token=COLLECTOR, admin_token=ADMIN,
                              guard_tokens={"G01": GUARD1, "G02": GUARD2}, worker=False)
        self.client = TestClient(self.app)
        self.sequence = 0
        self.now = datetime.now(timezone.utc).isoformat()
        self.register("R01", "robot")
        self.register("G01", "guard")

    def tearDown(self):
        self.client.close()
        self.temp.cleanup()

    def headers(self, token):
        return {"Authorization": "Bearer " + token}

    def register(self, resource_id, kind, online=True, run_id="flow-1"):
        response = self.client.put("/v1/resources", headers=self.headers(ADMIN), json={
            "resource_id": resource_id, "kind": kind, "mode": "simulated", "run_id": run_id,
            "zone_id": "A", "online": online})
        self.assertEqual(response.status_code, 200, response.text)

    def asset(self, source_id="CAM01", modality="rgb"):
        buffer = io.BytesIO()
        Image.new("RGB", (32, 24), "white").save(buffer, "PNG")
        response = self.client.post("/v1/assets", content=buffer.getvalue(), headers=self.headers(COLLECTOR), params={
            "source_id": source_id, "mode": "simulated", "run_id": "flow-1", "modality": modality, "captured_at": self.now})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["asset_id"]

    def raw_event(self, key="frame-1", at="2026-11-28T23:00:00+08:00", missing_ir=False):
        return {"source_id": "CAM01", "source_record_id": key, "trace_id": "trace-" + key,
                "mode": "simulated", "run_id": "flow-1", "captured_at": self.now, "scenario_at": at,
                "payload": {"kind": "observation", "camera_id": "CAM01", "zone_id": "A", "pair_id": key,
                            "rgb_asset_id": self.asset(), "ir_asset_id": None if missing_ir else self.asset(modality="ir"),
                            "inference_mode": "simulated", "model_id": "demo-detector-v1",
                            "targets": [{"label": "person", "score": 0.9, "bbox": [0.3, 0.2, 0.5, 0.7]}]}}

    def event(self, **kwargs):
        response = self.client.post("/v1/records", json=self.raw_event(**kwargs), headers=self.headers(COLLECTOR))
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["event_id"]

    def view(self, event_id):
        return self.client.get(f"/v1/workflow/events/{event_id}", headers=self.headers(COLLECTOR)).json()

    def active(self, event_id):
        return next(t for t in self.view(event_id)["tasks"] if t["state"] in {"PENDING", "ACCEPTED"})

    def action(self, path, token=GUARD1, expected=200, **body):
        self.sequence += 1
        response = self.client.post(path, headers=self.headers(token), json={"request_id": f"req-{self.sequence}", **body})
        self.assertEqual(response.status_code, expected, response.text)
        return response.json()

    def robot_complete(self, event_id):
        task = self.active(event_id)
        self.action(f"/v1/tasks/{task['task_id']}/robot-result", token=ADMIN, success=True,
                    asset_ids=[self.asset(source_id="R01")])

    def submit(self, task_id, **overrides):
        body = {"resolution": "authorized_entry", "comment": "现场核实为授权科研人员，已核查进入理由。", "evidence_verified": True}
        body.update(overrides)
        return self.action(f"/v1/tasks/{task_id}/guard-result", **body)

    def test_full_loop_robot_guard_close_archive(self):
        event_id = self.event()
        self.assertEqual(self.active(event_id)["kind"], "robot")
        self.robot_complete(event_id)
        guard = self.active(event_id)
        self.assertEqual(guard["resource_id"], "G01")
        self.action(f"/v1/tasks/{guard['task_id']}/accept")
        self.submit(guard["task_id"])
        self.action(f"/v1/events/{event_id}/close")
        view = self.view(event_id)
        self.assertEqual(view["event"]["status"], "CLOSED")
        self.assertEqual(view["closure"]["guard_id"], "G01")
        self.assertTrue(all(t["state"] == "COMPLETED" for t in view["tasks"]))
        resources = self.app.state.workflow.resources("simulated", "flow-1")
        self.assertTrue(all(r["busy_task_id"] is None for r in resources))
        tools = {log["action"] for log in view["timeline"]}
        self.assertTrue({"query_available_resources", "dispatch_task", "robot_verification_result", "submit_guard_result", "close_event"}.issubset(tools))

    def test_robot_offline_routes_to_guard(self):
        self.register("R01", "robot", online=False)
        self.assertEqual(self.active(self.event())["kind"], "guard")

    def test_no_resources_wait_and_later_recover(self):
        self.register("R01", "robot", online=False)
        self.register("G01", "guard", online=False)
        event_id = self.event()
        self.assertEqual(self.view(event_id)["event"]["status"], "PENDING_DISPATCH")
        self.assertFalse(self.view(event_id)["tasks"])
        self.register("G01", "guard")
        self.assertEqual(self.active(event_id)["resource_id"], "G01")

    def test_quality_issue_skips_robot_and_requires_explicit_guard_review(self):
        event_id = self.event(missing_ir=True)
        task = self.active(event_id)
        self.assertEqual(task["kind"], "guard")
        self.assertEqual(self.view(event_id)["event"]["status"], "PENDING_EVIDENCE")
        self.action(f"/v1/tasks/{task['task_id']}/accept")
        self.submit(task["task_id"], evidence_verified=False, expected=422)
        self.assertEqual(self.view(event_id)["event"]["status"], "VERIFYING")

    def test_duplicate_deliveries_do_not_dispatch_again(self):
        raw = self.raw_event()
        first = self.client.post("/v1/records", json=raw, headers=self.headers(COLLECTOR)).json()
        second = self.client.post("/v1/records", json=raw, headers=self.headers(COLLECTOR)).json()
        self.assertEqual(first["event_id"], second["event_id"])
        self.assertEqual(len(self.view(first["event_id"])["tasks"]), 1)

    def test_concurrent_events_cannot_occupy_same_resource(self):
        raw = [self.raw_event(key="a"), self.raw_event(key="b", at="2026-11-28T23:10:00+08:00")]
        event_ids = [self.app.state.pipeline.ingest(row)["event_id"] for row in raw]
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(self.app.state.workflow.advance, event_ids))
        self.assertEqual(len({r["resource_id"] for r in results}), 2)
        self.assertEqual({r["resource_id"] for r in results}, {"R01", "G01"})

    def test_mid_task_offline_releases_robot_and_reassigns(self):
        event_id = self.event()
        old = self.active(event_id)
        self.register("R01", "robot", online=False)
        self.assertEqual(self.active(event_id)["kind"], "guard")
        previous = next(t for t in self.view(event_id)["tasks"] if t["task_id"] == old["task_id"])
        self.assertEqual(previous["state"], "FAILED")
        self.assertEqual(previous["reason"], "RESOURCE_OFFLINE_OR_STALE")

    def test_expired_task_releases_resource_and_is_recovered(self):
        event_id = self.event()
        workflow = self.app.state.workflow
        now = workflow.clock()
        workflow.clock = lambda: now + 121
        self.register("G01", "guard")
        view = self.view(event_id)
        self.assertTrue(any(t["reason"] == "TASK_TIMEOUT" for t in view["tasks"]))
        self.assertEqual(self.active(event_id)["kind"], "guard")

    def test_guard_rejection_goes_to_other_guard(self):
        self.register("R01", "robot", online=False)
        self.register("G02", "guard")
        event_id = self.event()
        task = self.active(event_id)
        self.action(f"/v1/tasks/{task['task_id']}/reject", reason="正在处理其他现场任务")
        self.assertEqual(self.active(event_id)["resource_id"], "G02")
        self.assertIsNone(next(r for r in self.app.state.workflow.resources("simulated", "flow-1") if r["resource_id"] == "G01")["busy_task_id"])

    def test_robot_failure_reassigns_and_fake_success_is_blocked(self):
        event_id = self.event()
        task = self.active(event_id)
        self.action(f"/v1/tasks/{task['task_id']}/robot-result", token=ADMIN, success=True, asset_ids=[], expected=422)
        self.action(f"/v1/tasks/{task['task_id']}/robot-result", token=ADMIN, success=False, reason="模拟导航失败")
        self.assertEqual(self.active(event_id)["kind"], "guard")

    def test_illegal_close_and_wrong_guard_blocked_and_logged(self):
        event_id = self.event()
        self.action(f"/v1/events/{event_id}/close", token=COLLECTOR, expected=403)
        self.action(f"/v1/events/{event_id}/close", token=ADMIN, expected=403)
        self.action(f"/v1/events/{event_id}/close", expected=409)
        self.robot_complete(event_id)
        guard = self.active(event_id)
        self.action(f"/v1/tasks/{guard['task_id']}/accept", token=GUARD2, expected=403)
        self.submit(guard["task_id"], expected=409)
        self.assertNotEqual(self.view(event_id)["event"]["status"], "CLOSED")
        self.assertTrue(any(r["action"] == "workflow_action_blocked" for r in self.app.state.pipeline.changes()))

    def test_new_evidence_invalidates_prior_close_confirmation(self):
        event_id = self.event()
        self.robot_complete(event_id)
        task = self.active(event_id)
        self.action(f"/v1/tasks/{task['task_id']}/accept")
        self.submit(task["task_id"])
        self.assertEqual(self.event(key="new-evidence"), event_id)
        self.action(f"/v1/events/{event_id}/close", expected=409)
        self.submit(task["task_id"], comment="已复核新增证据，再次确认属于授权进入。")
        self.action(f"/v1/events/{event_id}/close")

    def test_action_retry_idempotent_and_changed_body_conflicts(self):
        self.register("R01", "robot", online=False)
        task = self.active(self.event())
        path = f"/v1/tasks/{task['task_id']}/accept"
        body = {"request_id": "stable-request"}
        first = self.client.post(path, json=body, headers=self.headers(GUARD1))
        second = self.client.post(path, json=body, headers=self.headers(GUARD1))
        self.assertEqual(first.status_code, 200)
        self.assertTrue(second.json()["duplicate"])
        self.submit(task["task_id"])
        event_id = task["event_id"]
        response = self.client.post(f"/v1/events/{event_id}/close", json=body, headers=self.headers(GUARD1))
        self.assertEqual(response.status_code, 200)
        repeated = self.client.post(f"/v1/events/{event_id}/close", json=body, headers=self.headers(GUARD1))
        self.assertTrue(repeated.json()["duplicate"])

    def test_restart_preserves_tasks_and_busy_state(self):
        event_id = self.event()
        task_id = self.active(event_id)["task_id"]
        recovered = Workflow(self.app.state.pipeline)
        recovered.tick()
        self.assertEqual(recovered.view(event_id)["tasks"][0]["task_id"], task_id)
        robot = next(r for r in recovered.resources("simulated", "flow-1") if r["resource_id"] == "R01")
        self.assertEqual(robot["busy_task_id"], task_id)

    def test_simulated_resources_cannot_be_used_in_other_run(self):
        raw = self.raw_event()
        raw["run_id"] = "other-run"
        event_id = self.app.state.pipeline.ingest(raw)["event_id"]
        result = self.app.state.workflow.advance(event_id)
        self.assertEqual(result["status"], "PENDING_DISPATCH")

    def test_overview_and_latest_run_are_scoped(self):
        event_id = self.event()
        runs = self.client.get("/v1/workflow/runs", params={"mode": "simulated"}, headers=self.headers(COLLECTOR))
        self.assertEqual(runs.status_code, 200)
        self.assertEqual(runs.json()["items"][0]["run_id"], "flow-1")
        overview = self.client.get("/v1/workflow/overview", params={"mode": "simulated", "run_id": "flow-1"}, headers=self.headers(COLLECTOR))
        self.assertEqual(overview.status_code, 200)
        self.assertEqual(overview.json()["events"][0]["event"]["event_id"], event_id)
        self.assertTrue(all(row.get("detail", {}).get("run_id", "flow-1") == "flow-1" for row in overview.json()["timeline"]))

    def test_cors_preflight_allows_default_frontend_origin(self):
        response = self.client.options("/v1/workflow/runs?mode=simulated", headers={
            "Origin": "http://127.0.0.1:8080", "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["access-control-allow-origin"], "http://127.0.0.1:8080")

    def test_old_robot_image_cannot_pretend_task_was_completed(self):
        event_id = self.event()
        task = self.active(event_id)
        self.now = "2020-01-01T00:00:00+00:00"
        old_asset = self.asset(source_id="R01")
        self.action(f"/v1/tasks/{task['task_id']}/robot-result", token=ADMIN, success=True, asset_ids=[old_asset], expected=422)
        self.assertEqual(self.active(event_id)["task_id"], task["task_id"])

    def test_empty_comment_and_frontend_identity_are_rejected(self):
        self.register("R01", "robot", online=False)
        task = self.active(self.event())
        self.action(f"/v1/tasks/{task['task_id']}/accept")
        self.submit(task["task_id"], comment="   ", expected=422)
        self.submit(task["task_id"], guard_id="G01", expected=422)

    def test_same_action_key_with_different_content_returns_conflict(self):
        self.register("R01", "robot", online=False)
        task = self.active(self.event())
        path = f"/v1/tasks/{task['task_id']}/reject"
        body = {"request_id": "same-key", "reason": "第一次拒单原因"}
        self.assertEqual(self.client.post(path, json=body, headers=self.headers(GUARD1)).status_code, 200)
        body["reason"] = "不同的拒单原因"
        self.assertEqual(self.client.post(path, json=body, headers=self.headers(GUARD1)).status_code, 409)

    def test_unchanged_waiting_state_does_not_flood_audit(self):
        self.register("R01", "robot", online=False)
        self.register("G01", "guard", online=False)
        event_id = self.event()
        before = len(self.view(event_id)["timeline"])
        for _ in range(5):
            self.app.state.workflow.tick()
        self.assertEqual(len(self.view(event_id)["timeline"]), before)


if __name__ == "__main__":
    unittest.main(verbosity=2)
