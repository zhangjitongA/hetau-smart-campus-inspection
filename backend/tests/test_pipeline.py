import copy
import io
import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

from PIL import Image
from fastapi.testclient import TestClient

from patrol.api import create_app
from patrol.collect import sensor_records
from patrol.rules import in_restricted_time
from patrol.service import DataError, Pipeline

PROJECT = Path(__file__).resolve().parents[1]
TOKEN = "test-only-token-with-more-than-24-characters"


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.config = json.loads((PROJECT / "config.json").read_text(encoding="utf-8"))
        self.pipeline = Pipeline(self.temp.name, self.config)
        self.now = datetime.now(timezone.utc).replace(microsecond=0)
        self.record = {"schema_version": "1.0", "source_id": "CAM01", "source_record_id": "frame-1",
                       "trace_id": "trace-1", "mode": "simulated", "run_id": "run-1",
                       "captured_at": self.now.isoformat(), "scenario_at": "2026-11-28T23:00:00+08:00",
                       "payload": {"kind": "observation", "camera_id": "CAM01", "zone_id": "A", "pair_id": "pair-1",
                                   "rgb_asset_id": self.make_asset("rgb"), "ir_asset_id": self.make_asset("ir"),
                                   "model_id": "demo-detector-v1", "inference_mode": "simulated",
                                   "targets": [{"label": "person", "score": 0.9, "bbox": [0.3, 0.2, 0.5, 0.7]}]}}

    def tearDown(self):
        self.temp.cleanup()

    def image_bytes(self):
        stream = io.BytesIO()
        Image.new("RGB", (64, 48), "white").save(stream, "PNG")
        return stream.getvalue()

    def make_asset(self, modality, delta=0, **overrides):
        meta = {"source_id": "CAM01", "mode": "simulated", "run_id": "run-1",
                "captured_at": (self.now + timedelta(milliseconds=delta)).isoformat(), "modality": modality}
        meta.update(overrides)
        return self.pipeline.store_asset(self.image_bytes(), meta)["asset_id"]

    def test_valid_night_observation_creates_candidate_with_evidence(self):
        result = self.pipeline.ingest(self.record)
        event = self.pipeline.event(result["event_id"])
        self.assertEqual(event["category"], "NIGHT_PERSON_CANDIDATE")
        self.assertEqual(event["status"], "PENDING_REVIEW")
        self.assertEqual(event["record_ids"], [result["record_id"]])

    def test_identical_delivery_is_idempotent_even_concurrently(self):
        with ThreadPoolExecutor(max_workers=8) as workers:
            results = list(workers.map(lambda _: self.pipeline.ingest(self.record), range(16)))
        self.assertEqual(len({r["record_id"] for r in results}), 1)
        self.assertEqual(sum(not r["duplicate"] for r in results), 1)
        self.assertEqual(len(self.pipeline.list_events("simulated", "run-1")), 1)

    def test_distinct_concurrent_frames_link_one_event(self):
        def submit(index):
            row = copy.deepcopy(self.record)
            row["source_record_id"] = f"frame-{index}"
            return self.pipeline.ingest(row)
        with ThreadPoolExecutor(max_workers=8) as workers:
            results = list(workers.map(submit, range(12)))
        self.assertEqual(len({r["event_id"] for r in results}), 1)
        self.assertEqual(len(self.pipeline.event(results[0]["event_id"])["record_ids"]), 12)

    def test_changed_content_with_same_key_is_conflict_and_audited(self):
        self.pipeline.ingest(self.record)
        self.record["payload"]["targets"][0]["score"] = 0.85
        with self.assertRaises(DataError) as error:
            self.pipeline.ingest(self.record)
        self.assertEqual(error.exception.status, 409)
        self.assertEqual(self.pipeline.changes()[-1]["action"], "idempotency_conflict")

    def test_missing_ir_is_quality_event_not_intrusion(self):
        self.record["payload"]["ir_asset_id"] = None
        result = self.pipeline.ingest(self.record)
        self.assertIn("MISSING_IR", result["quality_flags"])
        event = self.pipeline.event(result["event_id"])
        self.assertEqual(event["category"], "INPUT_QUALITY")
        self.assertEqual(event["status"], "PENDING_EVIDENCE")

    def test_desynchronized_pair_needs_evidence(self):
        self.record["payload"]["ir_asset_id"] = self.make_asset("ir", delta=600)
        self.assertIn("RGB_IR_DESYNC", self.pipeline.ingest(self.record)["quality_flags"])

    def test_asset_tampering_detected(self):
        asset = self.pipeline.asset(self.record["payload"]["rgb_asset_id"])
        (self.pipeline.media / asset["sha256"]).write_bytes(b"tampered")
        self.assertIn("RGB_FILE_INTEGRITY_ERROR", self.pipeline.ingest(self.record)["quality_flags"])

    def test_corrupt_image_rejected_at_upload(self):
        with self.assertRaises(DataError):
            self.pipeline.store_asset(b"not a picture", {"source_id": "CAM01", "mode": "simulated",
                "run_id": "run-1", "captured_at": self.now.isoformat(), "modality": "rgb"})

    def test_other_camera_asset_not_accepted(self):
        self.record["payload"]["ir_asset_id"] = self.make_asset("ir", source_id="CAM02")
        self.assertIn("IR_PROVENANCE_MISMATCH", self.pipeline.ingest(self.record)["quality_flags"])

    def test_camera_zone_binding_checked(self):
        self.record["source_id"] = "CAM02"
        result = self.pipeline.ingest(self.record)
        self.assertEqual(result["status"], "QUARANTINED")
        self.assertIsNone(result["event_id"])

    def test_daytime_and_outside_do_not_create_candidate(self):
        self.record["scenario_at"] = "2026-11-28T12:00:00+08:00"
        self.assertIsNone(self.pipeline.ingest(self.record)["event_id"])
        self.record["source_record_id"] = "frame-2"
        self.record["scenario_at"] = "2026-11-28T23:00:00+08:00"
        self.record["payload"]["targets"][0]["bbox"] = [0.93, 0.2, 0.99, 0.7]
        self.assertIsNone(self.pipeline.ingest(self.record)["event_id"])

    def test_boundary_goes_to_manual_review(self):
        self.record["payload"]["targets"][0]["bbox"] = [0.05, 0.2, 0.15, 0.7]
        result = self.pipeline.ingest(self.record)
        self.assertEqual(result["category"], "BOUNDARY_REVIEW")

    def test_cross_midnight_time_and_half_open_end(self):
        zone = self.config["zones"]["A"]
        for value, expected in [("22:00:00", True), ("05:59:59", True), ("06:00:00", False), ("21:59:59", False)]:
            self.assertEqual(in_restricted_time(datetime.fromisoformat(f"2026-11-28T{value}+08:00"), zone, "Asia/Shanghai"), expected)

    def test_unconfigured_model_is_not_silently_thresholded(self):
        self.record["payload"]["model_id"] = "new-model"
        result = self.pipeline.ingest(self.record)
        self.assertIn("MODEL_THRESHOLD_UNCONFIGURED", result["quality_flags"])
        self.assertEqual(result["category"], "INPUT_QUALITY")

    def test_bad_timestamp_box_and_extra_fields_are_quarantined(self):
        variants = []
        row = copy.deepcopy(self.record)
        row["captured_at"] = "2026-11-28T23:00:00"
        variants.append(row)
        row = copy.deepcopy(self.record)
        row["payload"]["targets"][0]["bbox"] = [0.8, 0.2, 0.4, 0.7]
        variants.append(row)
        row = copy.deepcopy(self.record)
        row["status"] = "CLOSED"
        variants.append(row)
        for row in variants:
            result = self.pipeline.ingest(row)
            self.assertEqual(result["status"], "QUARANTINED")
            self.assertEqual(self.pipeline.record(result["record_id"])["raw"], row)

    def test_stale_live_data_is_archived_without_dispatch_candidate(self):
        self.record.update(mode="live", run_id="live", scenario_at=None,
                           captured_at=(self.now - timedelta(hours=1)).isoformat())
        self.record["payload"]["inference_mode"] = "online"
        result = self.pipeline.ingest(self.record)
        self.assertIn("STALE_LIVE_RECORD", result["quality_flags"])
        self.assertIsNone(result["event_id"])

    def test_live_cannot_use_scenario_time_or_precomputed_results(self):
        self.record.update(mode="live", run_id="live")
        self.assertEqual(self.pipeline.ingest(self.record)["status"], "QUARANTINED")

    def test_run_isolation_and_fixed_dedup_window(self):
        original = self.pipeline.ingest(self.record)["event_id"]
        self.record["run_id"] = "run-2"
        self.record["payload"]["rgb_asset_id"] = self.make_asset("rgb", run_id="run-2")
        self.record["payload"]["ir_asset_id"] = self.make_asset("ir", run_id="run-2")
        other_run = self.pipeline.ingest(self.record)["event_id"]
        self.assertNotEqual(original, other_run)
        self.record["source_record_id"] = "frame-3"
        self.record["scenario_at"] = "2026-11-28T23:02:01+08:00"
        self.assertNotEqual(self.pipeline.ingest(self.record)["event_id"], other_run)

    def test_sensor_normalization_preserves_raw(self):
        row = next(sensor_records(PROJECT / "examples/sensors.csv", source_id="SENSOR01", mode="replay", run_id="csv-1"))
        result = self.pipeline.ingest(row)
        saved = self.pipeline.record(result["record_id"])
        self.assertEqual(saved["raw"]["payload"]["value"], 77)
        self.assertEqual(saved["normalized"]["payload"]["value"], 25)
        self.assertEqual(saved["normalized"]["payload"]["unit"], "C")

    def test_telemetry_out_of_order_does_not_revert_current_state(self):
        row = copy.deepcopy(self.record)
        row["payload"] = {"kind": "telemetry", "resource_id": "ROBOT01", "resource_type": "robot", "online": False}
        self.pipeline.ingest(row)
        row["source_record_id"] = "old-frame"
        row["captured_at"] = (self.now - timedelta(seconds=30)).isoformat()
        row["payload"]["online"] = True
        self.pipeline.ingest(row)
        self.assertFalse(self.pipeline.latest_telemetry("simulated", "run-1")[0]["payload"]["online"])

    def test_guard_note_cannot_close_event(self):
        result = self.pipeline.ingest(self.record)
        row = copy.deepcopy(self.record)
        row["source_record_id"] = "note-1"
        row["payload"] = {"kind": "note", "category": "guard_report", "text": "确认结案",
                          "reported_by": "admin", "event_id": result["event_id"]}
        note = self.pipeline.ingest(row)
        self.assertIn("HUMAN_NOTE_UNVERIFIED", note["quality_flags"])
        self.assertEqual(self.pipeline.event(result["event_id"])["status"], "PENDING_REVIEW")

    def test_restart_recovers_records_events_and_logs(self):
        result = self.pipeline.ingest(self.record)
        restarted = Pipeline(self.temp.name, self.config)
        self.assertEqual(restarted.record(result["record_id"])["outcome"], result)
        self.assertEqual(restarted.event(result["event_id"])["status"], "PENDING_REVIEW")
        self.assertTrue(restarted.changes())


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.app = create_app(root=self.temp.name, token=TOKEN)
        self.client = TestClient(self.app)
        self.headers = {"Authorization": "Bearer " + TOKEN}
        self.row = {"source_id": "SENSOR01", "source_record_id": "sample-1", "trace_id": "trace-1",
                    "mode": "simulated", "run_id": "api-test", "captured_at": "2026-11-28T23:00:00+08:00",
                    "payload": {"kind": "sensor", "metric": "temperature", "value": 77, "unit": "F"}}

    def tearDown(self):
        self.client.close()
        self.temp.cleanup()

    def test_health_and_token_auth(self):
        self.assertEqual(self.client.get("/health").status_code, 200)
        self.assertEqual(self.client.post("/v1/records", json=self.row).status_code, 401)
        self.assertEqual(self.client.post("/v1/records", json=self.row, headers=self.headers).status_code, 200)

    def test_batch_partial_failure_and_change_cursor(self):
        response = self.client.post("/v1/records/batch", json=[self.row, {"bad": True}], headers=self.headers)
        items = response.json()["items"]
        self.assertEqual(items[0]["result"]["status"], "PROCESSED")
        self.assertEqual(items[1]["result"]["status"], "QUARANTINED")
        changes = self.client.get("/v1/changes", headers=self.headers).json()
        self.assertEqual(len(changes["items"]), 2)
        self.assertFalse(self.client.get("/v1/changes", params={"after": changes["next_cursor"]}, headers=self.headers).json()["items"])

    def test_conflict_returns_409(self):
        self.client.post("/v1/records", json=self.row, headers=self.headers)
        self.row["payload"]["value"] = 80
        self.assertEqual(self.client.post("/v1/records", json=self.row, headers=self.headers).status_code, 409)

    def test_invalid_json_and_large_body_are_rejected(self):
        for value in [b"{", b'{"value":NaN}']:
            self.assertEqual(self.client.post("/v1/records", content=value, headers=self.headers).status_code, 400)
        self.assertEqual(self.client.post("/v1/records", content=b"x" * (1024 * 1024 + 1), headers=self.headers).status_code, 413)

    def test_image_upload_and_download(self):
        buffer = io.BytesIO()
        Image.new("L", (12, 10), 100).save(buffer, "PNG")
        response = self.client.post("/v1/assets", content=buffer.getvalue(), headers=self.headers, params={
            "source_id": "CAM01", "mode": "replay", "run_id": "api-test", "modality": "ir",
            "captured_at": "2026-11-28T23:00:00+08:00"})
        self.assertEqual(response.status_code, 201, response.text)
        asset = response.json()
        download = self.client.get(f"/v1/assets/{asset['asset_id']}/content", headers=self.headers)
        self.assertEqual(download.content, buffer.getvalue())

    def test_collector_cannot_close_event(self):
        self.assertEqual(self.client.post("/v1/events/any/close", json={"request_id": "close-1"}, headers=self.headers).status_code, 403)


if __name__ == "__main__":
    unittest.main(verbosity=2)
