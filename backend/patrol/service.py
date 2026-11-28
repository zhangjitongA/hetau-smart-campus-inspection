"""事务化数据处理层；不依赖 HTTP，可由采集程序和 Agent 工具直接调用。"""
import hashlib
import io
import json
import sqlite3
import uuid
import warnings
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image
from pydantic import ValidationError

from .models import AssetMeta, Envelope, Observation, Sensor, Telemetry
from .rules import in_restricted_time, point_relation, stamp, validate_config

MAX_FILE_BYTES = 20 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 20_000_000


def dumps(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def uid(prefix):
    return prefix + "_" + uuid.uuid4().hex


class DataError(Exception):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


class Pipeline:
    def __init__(self, root, config):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.media = self.root / "media"
        self.media.mkdir(exist_ok=True)
        self.database = self.root / "patrol.sqlite3"
        self.config = validate_config(json.loads(dumps(config)))
        with self.connection() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
            CREATE TABLE IF NOT EXISTS assets (
              asset_id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, meta TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS records (
              record_id TEXT PRIMARY KEY, source_id TEXT, source_record_id TEXT,
              mode TEXT, run_id TEXT, fingerprint TEXT, kind TEXT,
              captured_at TEXT, received_at TEXT NOT NULL, trace_id TEXT,
              status TEXT NOT NULL, raw_json TEXT NOT NULL, normalized_json TEXT,
              outcome_json TEXT NOT NULL, event_id TEXT,
              UNIQUE(source_id, mode, run_id, source_record_id));
            CREATE TABLE IF NOT EXISTS events (
              event_id TEXT PRIMARY KEY, camera_id TEXT NOT NULL, zone_id TEXT NOT NULL,
              mode TEXT NOT NULL, run_id TEXT NOT NULL, category TEXT NOT NULL,
              anchor_epoch REAL NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
              status TEXT NOT NULL, rule_version TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS event_lookup
              ON events(camera_id, zone_id, mode, run_id, category, anchor_epoch);
            CREATE TABLE IF NOT EXISTS event_records (
              event_id TEXT NOT NULL REFERENCES events(event_id),
              record_id TEXT NOT NULL REFERENCES records(record_id),
              PRIMARY KEY(event_id, record_id));
            CREATE TABLE IF NOT EXISTS telemetry_latest (
              source_id TEXT NOT NULL, resource_id TEXT NOT NULL, mode TEXT NOT NULL,
              run_id TEXT NOT NULL, captured_at TEXT NOT NULL, payload TEXT NOT NULL,
              PRIMARY KEY(source_id, resource_id, mode, run_id));
            CREATE TABLE IF NOT EXISTS audit (
              sequence INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL,
              trace_id TEXT, record_id TEXT, event_id TEXT, action TEXT NOT NULL, detail TEXT NOT NULL);
            """)

    @contextmanager
    def connection(self, write=False):
        db = sqlite3.connect(self.database, timeout=15)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=15000")
        try:
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

    def audit(self, db, action, detail, record_id=None, event_id=None, trace_id=None):
        db.execute("INSERT INTO audit(at,trace_id,record_id,event_id,action,detail) VALUES(?,?,?,?,?,?)",
                   (stamp(datetime.now(timezone.utc)), trace_id, record_id, event_id, action, dumps(detail)))

    def store_asset(self, data: bytes, metadata: dict):
        try:
            meta = AssetMeta.model_validate(metadata).model_dump(mode="json")
        except ValidationError as exc:
            raise DataError(str(exc)) from exc
        if not data or len(data) > MAX_FILE_BYTES:
            raise DataError("文件为空或超过 20 MiB", 413)
        meta.update({"bytes": len(data), "validation": "opaque_unverified"})
        if meta["modality"] in {"rgb", "ir", "depth"}:
            try:
                with warnings.catch_warnings():
                    warnings.simplefilter("error", Image.DecompressionBombWarning)
                    with Image.open(io.BytesIO(data)) as im:
                        if im.format not in {"PNG", "JPEG", "TIFF"} or im.width * im.height > Image.MAX_IMAGE_PIXELS:
                            raise ValueError("仅接受 PNG/JPEG/TIFF 且不超过 2000 万像素")
                        meta.update({"width": im.width, "height": im.height, "image_mode": im.mode,
                                     "format": im.format, "validation": "image_decoded"})
                        im.verify()
                    with Image.open(io.BytesIO(data)) as im:
                        im.load()
            except (OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
                raise DataError("图像损坏、格式不支持或尺寸超限") from exc
        digest = hashlib.sha256(data).hexdigest()
        path = self.media / digest
        # 内容寻址，客户端文件名和路径不参与存储路径拼接。
        if not path.exists():
            temporary = self.media / (uid("upload") + ".tmp")
            try:
                temporary.write_bytes(data)
                temporary.replace(path)
            finally:
                temporary.unlink(missing_ok=True)
        asset_id = uid("asset")
        meta.update({"asset_id": asset_id, "sha256": digest})
        with self.connection(write=True) as db:
            db.execute("INSERT INTO assets VALUES(?,?,?)", (asset_id, digest, dumps(meta)))
            self.audit(db, "asset_stored", {"asset_id": asset_id, "modality": meta["modality"], "sha256": digest})
        return meta

    def asset(self, asset_id):
        with self.connection() as db:
            row = db.execute("SELECT * FROM assets WHERE asset_id=?", (asset_id,)).fetchone()
        if row is None:
            raise DataError("证据文件不存在", 404)
        return json.loads(row["meta"])

    def ingest(self, raw):
        try:
            raw_json = dumps(raw)
        except (ValueError, TypeError) as exc:
            raise DataError("请求必须是有限数值组成的 JSON") from exc
        if len(raw_json.encode("utf-8")) > 1024 * 1024:
            raise DataError("单条记录超过 1 MiB", 413)
        now = datetime.now(timezone.utc)
        record_id = uid("rec")
        try:
            envelope = Envelope.model_validate(raw)
            if envelope.mode == "live" and (envelope.captured_at - now).total_seconds() > 300:
                raise ValueError("实时采集时间超前服务器时间超过 5 分钟")
        except (ValidationError, ValueError) as exc:
            errors = exc.errors(include_url=False, include_context=False, include_input=False) if isinstance(exc, ValidationError) else [{"msg": str(exc)}]
            result = {"record_id": record_id, "status": "QUARANTINED", "errors": errors, "event_id": None}
            with self.connection(write=True) as db:
                db.execute("INSERT INTO records(record_id,received_at,status,raw_json,outcome_json) VALUES(?,?,?,?,?)",
                           (record_id, stamp(now), "QUARANTINED", raw_json, dumps(result)))
                self.audit(db, "schema_rejected", {"errors": errors}, record_id)
            return result
        normalized = envelope.model_dump(mode="json")
        fingerprint = hashlib.sha256(dumps(normalized).encode()).hexdigest()
        e = envelope
        key = (e.source_id, e.mode, e.run_id, e.source_record_id)
        conflict = False
        with self.connection(write=True) as db:
            old = db.execute("SELECT * FROM records WHERE source_id=? AND mode=? AND run_id=? AND source_record_id=?", key).fetchone()
            if old:
                if old["fingerprint"] != fingerprint:
                    self.audit(db, "idempotency_conflict", {"source_record_id": e.source_record_id}, old["record_id"], trace_id=e.trace_id)
                    conflict = True
                else:
                    self.audit(db, "duplicate_delivery", {}, old["record_id"], old["event_id"], e.trace_id)
                    return {**json.loads(old["outcome_json"]), "duplicate": True}
            else:
                result = {"record_id": record_id, "status": "PROCESSED", "event_id": None,
                          "quality_flags": [], "duplicate": False, "rules": []}
                db.execute("""INSERT INTO records(record_id,source_id,source_record_id,mode,run_id,fingerprint,
                  kind,captured_at,received_at,trace_id,status,raw_json,normalized_json,outcome_json)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                           (record_id, e.source_id, e.source_record_id, e.mode, e.run_id, fingerprint,
                            e.payload.kind, stamp(e.captured_at), stamp(now), e.trace_id, "PROCESSING", raw_json,
                            dumps(normalized), "{}"))
                if isinstance(e.payload, Observation):
                    result.update(self.process_observation(db, e, record_id, now))
                elif isinstance(e.payload, Telemetry):
                    p = e.payload
                    db.execute("""INSERT INTO telemetry_latest VALUES(?,?,?,?,?,?)
                      ON CONFLICT(source_id,resource_id,mode,run_id) DO UPDATE SET
                      captured_at=excluded.captured_at,payload=excluded.payload
                      WHERE excluded.captured_at > telemetry_latest.captured_at""",
                               (e.source_id, p.resource_id, e.mode, e.run_id, stamp(e.captured_at), dumps(normalized["payload"])))
                elif isinstance(e.payload, Sensor):
                    if e.payload.metric == "temperature" and e.payload.unit == "F":
                        normalized["payload"]["value"] = (e.payload.value - 32) * 5 / 9
                        normalized["payload"]["unit"] = "C"
                else:
                    # guard_report 是未经业务授权验证的原始陈述，不能推进/关闭事件。
                    result["quality_flags"].append("HUMAN_NOTE_UNVERIFIED")
                    if e.payload.event_id:
                        event = db.execute("SELECT * FROM events WHERE event_id=?", (e.payload.event_id,)).fetchone()
                        if event and event["mode"] == e.mode and event["run_id"] == e.run_id:
                            result["event_id"] = event["event_id"]
                            db.execute("INSERT INTO event_records VALUES(?,?)", (event["event_id"], record_id))
                        else:
                            result["quality_flags"].append("EVENT_REFERENCE_INVALID")
                db.execute("UPDATE records SET status=?, normalized_json=?,outcome_json=?,event_id=? WHERE record_id=?",
                           (result["status"], dumps(normalized), dumps(result), result["event_id"], record_id))
                self.audit(db, "ingest_processed", result, record_id, result["event_id"], e.trace_id)
        if conflict:
            raise DataError("相同幂等键对应不同内容，请修正数据或使用新 source_record_id", 409)
        return result

    def process_observation(self, db, e, record_id, now):
        p = e.payload
        flags = []
        assets = {}
        for modality in ("rgb", "ir", "depth"):
            asset_id = getattr(p, f"{modality}_asset_id")
            if not asset_id:
                if modality != "depth":
                    flags.append(f"MISSING_{modality.upper()}")
                continue
            row = db.execute("SELECT * FROM assets WHERE asset_id=?", (asset_id,)).fetchone()
            if not row:
                flags.append(f"UNKNOWN_{modality.upper()}_ASSET")
                continue
            a = json.loads(row["meta"])
            if (a["modality"] != modality or a["source_id"] != p.camera_id or
                    a["mode"] != e.mode or a["run_id"] != e.run_id):
                flags.append(f"{modality.upper()}_PROVENANCE_MISMATCH")
                continue
            path = self.media / a["sha256"]
            if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != a["sha256"]:
                flags.append(f"{modality.upper()}_FILE_INTEGRITY_ERROR")
                continue
            captured = datetime.fromisoformat(a["captured_at"].replace("Z", "+00:00"))
            if abs((captured - e.captured_at).total_seconds() * 1000) > self.config["capture_tolerance_ms"]:
                flags.append(f"{modality.upper()}_CAPTURE_MISMATCH")
            assets[modality] = captured
        if "rgb" in assets and "ir" in assets:
            delta = abs((assets["rgb"] - assets["ir"]).total_seconds() * 1000)
            if delta > self.config["pair_tolerance_ms"]:
                flags.append("RGB_IR_DESYNC")
        zone = self.config["zones"].get(p.zone_id)
        if not zone or zone["camera_id"] != p.camera_id or e.source_id != p.camera_id:
            return {"status": "QUARANTINED", "event_id": None, "quality_flags": flags + ["CAMERA_ZONE_MISMATCH"], "rules": ["R01"]}
        threshold = self.config["model_thresholds"].get(p.model_id)
        if threshold is None:
            flags.append("MODEL_THRESHOLD_UNCONFIGURED")
        when = e.scenario_at or e.captured_at
        night = in_restricted_time(when, zone, self.config["timezone"])
        relations = []
        for target in p.targets:
            if target.label == "person" and threshold is not None and target.score >= threshold:
                x1, _, x2, y2 = target.bbox
                relations.append(point_relation(((x1 + x2) / 2, y2), zone["polygon"], zone["boundary_margin"]))
        stale = e.mode == "live" and (now - e.captured_at).total_seconds() > self.config["max_live_age_seconds"]
        result = {"status": "NEEDS_REVIEW" if flags else "PROCESSED", "quality_flags": flags,
                  "event_id": None, "rules": ["R01", "R02"], "restricted_time": night,
                  "target_relations": relations, "business_time": stamp(when), "rules_version": self.config["rules_version"]}
        if stale:
            result["quality_flags"].append("STALE_LIVE_RECORD")
            result["status"] = "NEEDS_REVIEW"
            result["suppressed"] = "过期实时数据仅归档，不触发当前处置事件"
            return result
        if flags:
            # 输入质量问题单独归类，不能称为已检测到人员入侵。
            category, status = "INPUT_QUALITY", "PENDING_EVIDENCE"
        elif night and "inside" in relations:
            category, status = "NIGHT_PERSON_CANDIDATE", "PENDING_REVIEW"
        elif night and "boundary" in relations:
            category, status = "BOUNDARY_REVIEW", "PENDING_REVIEW"
            result["quality_flags"].append("NEAR_ZONE_BOUNDARY")
        else:
            return result
        window = self.config["dedup_seconds"]
        event = db.execute("""SELECT * FROM events WHERE camera_id=? AND zone_id=? AND mode=? AND run_id=?
          AND category=? AND status <> 'CLOSED' AND rule_version=? AND anchor_epoch BETWEEN ? AND ?
          ORDER BY ABS(anchor_epoch - ?) LIMIT 1""",
                           (p.camera_id, p.zone_id, e.mode, e.run_id, category, self.config["rules_version"],
                            when.timestamp() - window, when.timestamp() + window, when.timestamp())).fetchone()
        if event:
            event_id = event["event_id"]
            db.execute("UPDATE events SET first_seen=MIN(first_seen,?),last_seen=MAX(last_seen,?) WHERE event_id=?",
                       (stamp(when), stamp(when), event_id))
        else:
            event_id = uid("evt")
            db.execute("""INSERT INTO events(event_id,camera_id,zone_id,mode,run_id,category,
              anchor_epoch,first_seen,last_seen,status,rule_version) VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                       (event_id, p.camera_id, p.zone_id, e.mode, e.run_id, category, when.timestamp(),
                        stamp(when), stamp(when), status, self.config["rules_version"]))
        db.execute("INSERT INTO event_records VALUES(?,?)", (event_id, record_id))
        result.update({"event_id": event_id, "event_linked": bool(event), "category": category, "rules": ["R01", "R02", "R03"]})
        return result

    def record(self, record_id):
        with self.connection() as db:
            row = db.execute("SELECT * FROM records WHERE record_id=?", (record_id,)).fetchone()
        if row is None:
            raise DataError("记录不存在", 404)
        value = dict(row)
        for key in ("raw_json", "normalized_json", "outcome_json"):
            value[key.removesuffix("_json")] = json.loads(value.pop(key) or "null")
        return value

    def list_events(self, mode, run_id, limit=100):
        with self.connection() as db:
            return [dict(row) for row in db.execute("SELECT * FROM events WHERE mode=? AND run_id=? ORDER BY last_seen DESC LIMIT ?",
                                                  (mode, run_id, min(max(limit, 1), 500)))]

    def event(self, event_id):
        with self.connection() as db:
            row = db.execute("SELECT * FROM events WHERE event_id=?", (event_id,)).fetchone()
            if row is None:
                raise DataError("事件不存在", 404)
            records = [r[0] for r in db.execute("SELECT record_id FROM event_records WHERE event_id=?", (event_id,))]
        return {**dict(row), "record_ids": records}

    def latest_telemetry(self, mode, run_id):
        with self.connection() as db:
            rows = db.execute("SELECT * FROM telemetry_latest WHERE mode=? AND run_id=?", (mode, run_id)).fetchall()
        now = datetime.now(timezone.utc)
        results = []
        for row in rows:
            data = dict(row)
            data["payload"] = json.loads(data["payload"])
            data["stale"] = (now - datetime.fromisoformat(data["captured_at"].replace("Z", "+00:00"))).total_seconds() > 60
            # 设备自报 online 不等同于当前可派单；调度模块需同时校验 stale 和占用状态。
            results.append(data)
        return results

    def changes(self, after=0, limit=100):
        with self.connection() as db:
            rows = db.execute("SELECT * FROM audit WHERE sequence>? ORDER BY sequence LIMIT ?", (after, min(max(limit, 1), 500))).fetchall()
        return [{**dict(row), "detail": json.loads(row["detail"])} for row in rows]
