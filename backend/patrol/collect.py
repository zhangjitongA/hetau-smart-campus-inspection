"""采集适配器：文件证据上传、统一 JSONL、传感器 CSV。"""
import argparse
import csv
import json
import os
import time
from pathlib import Path
from urllib.parse import urlparse

import httpx


class Collector:
    def __init__(self, url, token):
        parsed = urlparse(url)
        if parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}):
            raise ValueError("远程接入请使用 HTTPS；本机可使用 HTTP")
        if not token:
            raise ValueError("缺少 PATROL_API_TOKEN")
        self.client = httpx.Client(base_url=url, headers={"Authorization": f"Bearer {token}"}, timeout=30)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.client.close()

    def submit(self, record):
        # 同一数据重试保留 source_record_id 和 trace_id，后端事务保证幂等。
        for attempt in range(3):
            try:
                response = self.client.post("/v1/records", json=record)
                if response.status_code >= 500:
                    response.raise_for_status()
                response.raise_for_status()
                return response.json()
            except (httpx.TransportError, httpx.HTTPStatusError) as exc:
                retryable = not isinstance(exc, httpx.HTTPStatusError) or exc.response.status_code >= 500
                if not retryable or attempt == 2:
                    raise
                time.sleep(0.5 * (2 ** attempt))

    def upload(self, path, metadata):
        path = Path(path)
        if path.stat().st_size > 20 * 1024 * 1024:
            raise ValueError("单文件上限为 20 MiB，长视频请先抽帧或分片")
        response = self.client.post("/v1/assets", params=metadata, content=path.read_bytes(),
                                    headers={"Content-Type": "application/octet-stream"})
        response.raise_for_status()
        return response.json()


def jsonl_records(path):
    with Path(path).open(encoding="utf-8-sig") as file:
        for line_number, line in enumerate(file, 1):
            if line.strip():
                try:
                    yield json.loads(line)
                except ValueError as exc:
                    raise ValueError(f"JSONL 第 {line_number} 行解析失败") from exc


def sensor_records(path, *, source_id, mode, run_id):
    """CSV 表头 record_id,captured_at,metric,value,unit；记录 ID 来自稳定设备序号。"""
    with Path(path).open(newline="", encoding="utf-8-sig") as file:
        reader = csv.DictReader(file)
        if not {"record_id", "captured_at", "metric", "value", "unit"}.issubset(reader.fieldnames or []):
            raise ValueError("CSV 缺少要求的表头")
        for row in reader:
            yield {"schema_version": "1.0", "source_id": source_id, "source_record_id": row["record_id"],
                   "trace_id": "csv-" + row["record_id"], "mode": mode, "run_id": run_id,
                   "captured_at": row["captured_at"],
                   "payload": {"kind": "sensor", "metric": row["metric"], "value": float(row["value"]), "unit": row["unit"]}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8000")
    sub = parser.add_subparsers(dest="command", required=True)
    jsonl = sub.add_parser("jsonl", help="上传统一数据协议的 JSONL")
    jsonl.add_argument("file")
    csv_parser = sub.add_parser("sensor-csv", help="上传传感器 CSV")
    csv_parser.add_argument("file")
    csv_parser.add_argument("--source-id", required=True)
    csv_parser.add_argument("--mode", choices=["live", "replay", "simulated"], required=True)
    csv_parser.add_argument("--run-id", required=True)
    asset = sub.add_parser("asset", help="上传 RGB/IR/Depth 或其他原始文件")
    asset.add_argument("file")
    for name in ["source-id", "mode", "run-id", "captured-at", "modality"]:
        asset.add_argument("--" + name, required=True)
    args = parser.parse_args()
    with Collector(args.url, os.environ.get("PATROL_API_TOKEN")) as collector:
        if args.command == "asset":
            metadata = {name: getattr(args, name) for name in ["source_id", "mode", "run_id", "captured_at", "modality"]}
            print(json.dumps(collector.upload(args.file, metadata), ensure_ascii=False))
        else:
            records = jsonl_records(args.file) if args.command == "jsonl" else sensor_records(
                args.file, source_id=args.source_id, mode=args.mode, run_id=args.run_id)
            failed = False
            for row in records:
                result = collector.submit(row)
                print(json.dumps(result, ensure_ascii=False))
                failed |= result["status"] == "QUARANTINED"
            if failed:
                raise SystemExit(2)


if __name__ == "__main__":
    main()
