"""通过真实 HTTP 接口跑通数据处理演示，素材和推理结果均为模拟。"""
import io
import json
import os
import uuid
from datetime import datetime, timezone

from PIL import Image

from patrol.collect import Collector


def main():
    run_id = "demo-" + uuid.uuid4().hex[:10]
    now = datetime.now(timezone.utc).isoformat()
    with Collector(os.environ.get("PATROL_API_URL", "http://127.0.0.1:8000"), os.environ.get("PATROL_API_TOKEN")) as collector:
        assets = {}
        for modality in ["rgb", "ir"]:
            buffer = io.BytesIO()
            Image.new("RGB" if modality == "rgb" else "L", (320, 240), 100).save(buffer, format="PNG")
            response = collector.client.post("/v1/assets", content=buffer.getvalue(), params={
                "source_id": "CAM01", "mode": "simulated", "run_id": run_id,
                "captured_at": now, "modality": modality})
            response.raise_for_status()
            assets[modality] = response.json()["asset_id"]
        record = {"schema_version": "1.0", "source_id": "CAM01", "source_record_id": "frame-001",
                  "trace_id": "trace-001", "mode": "simulated", "run_id": run_id, "captured_at": now,
                  "scenario_at": "2026-11-28T23:00:00+08:00",
                  "payload": {"kind": "observation", "camera_id": "CAM01", "zone_id": "A", "pair_id": "pair-001",
                              "rgb_asset_id": assets["rgb"], "ir_asset_id": assets["ir"],
                              "inference_mode": "simulated", "model_id": "demo-detector-v1",
                              "targets": [{"label": "person", "score": 0.9, "bbox": [0.3, 0.2, 0.5, 0.7]}]}}
        first = collector.submit(record)
        repeated = collector.submit(record)
        record["source_record_id"] = "frame-002"
        record["payload"]["ir_asset_id"] = None
        missing_ir = collector.submit(record)
        response = collector.client.get("/v1/events", params={"mode": "simulated", "run_id": run_id})
        response.raise_for_status()
        print(json.dumps({"run_id": run_id, "normal": first, "repeated": repeated,
                          "missing_ir": missing_ir, "events": response.json()}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
