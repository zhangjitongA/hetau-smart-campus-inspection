"""确定性工具编排：查询资源→判断→事务派单→异常改派→授权人工归档。

这不是大模型推理实现。每次分支都使用数据库实际状态，并留下可核查工具日志。
"""
import hashlib
import json
import time
from datetime import datetime

from .service import DataError, dumps, uid


class Workflow:
    def __init__(self, pipeline, *, heartbeat_seconds=60, task_seconds=120, clock=time.time):
        self.p = pipeline
        self.clock = clock
        self.heartbeat_seconds = heartbeat_seconds
        self.task_seconds = task_seconds
        with self.p.connection() as db:
            db.executescript("""
            CREATE TABLE IF NOT EXISTS resources (
              resource_id TEXT NOT NULL, mode TEXT NOT NULL, run_id TEXT NOT NULL,
              kind TEXT NOT NULL, zone_id TEXT NOT NULL, online INTEGER NOT NULL,
              on_duty INTEGER NOT NULL, last_seen REAL NOT NULL, busy_task_id TEXT,
              PRIMARY KEY(resource_id,mode,run_id));
            CREATE TABLE IF NOT EXISTS tasks (
              task_id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(event_id),
              resource_id TEXT NOT NULL, mode TEXT NOT NULL, run_id TEXT NOT NULL,
              kind TEXT NOT NULL, state TEXT NOT NULL, created_at REAL NOT NULL,
              deadline REAL NOT NULL, finished_at REAL, reason TEXT, result_json TEXT);
            CREATE UNIQUE INDEX IF NOT EXISTS one_active_task_per_event ON tasks(event_id)
              WHERE state IN ('PENDING','ACCEPTED');
            CREATE UNIQUE INDEX IF NOT EXISTS one_active_task_per_resource ON tasks(resource_id,mode,run_id)
              WHERE state IN ('PENDING','ACCEPTED');
            CREATE TABLE IF NOT EXISTS task_assets (
              task_id TEXT NOT NULL REFERENCES tasks(task_id), asset_id TEXT NOT NULL REFERENCES assets(asset_id),
              PRIMARY KEY(task_id,asset_id));
            CREATE TABLE IF NOT EXISTS workflow_requests (
              actor TEXT NOT NULL, action TEXT NOT NULL, request_id TEXT NOT NULL,
              fingerprint TEXT NOT NULL, result_json TEXT NOT NULL,
              PRIMARY KEY(actor,action,request_id));
            CREATE TABLE IF NOT EXISTS closures (
              event_id TEXT PRIMARY KEY REFERENCES events(event_id), guard_id TEXT NOT NULL,
              task_id TEXT NOT NULL REFERENCES tasks(task_id), at REAL NOT NULL, resolution TEXT NOT NULL,
              comment TEXT NOT NULL, evidence_snapshot TEXT NOT NULL);
            """)

    def log(self, db, tool, detail, event_id=None, actor="system", trace_id=None):
        self.p.audit(db, tool, {"actor": actor, **detail}, event_id=event_id, trace_id=trace_id)

    def denied(self, path, role):
        with self.p.connection(write=True) as db:
            self.log(db, "authorization_denied", {"path": path, "required_role": role}, actor="unauthorized")

    def _event(self, db, event_id):
        event = db.execute("SELECT * FROM events WHERE event_id=?", (event_id,)).fetchone()
        if not event:
            raise DataError("事件不存在", 404)
        return event

    def _resource_valid(self, resource):
        return bool(resource and resource["online"] and resource["on_duty"] and
                    self.clock() - resource["last_seen"] <= self.heartbeat_seconds)

    def register(self, resource):
        with self.p.connection(write=True) as db:
            key = (resource["resource_id"], resource["mode"], resource["run_id"])
            previous = db.execute("SELECT * FROM resources WHERE resource_id=? AND mode=? AND run_id=?", key).fetchone()
            if previous and (previous["kind"] != resource["kind"] or previous["zone_id"] != resource["zone_id"]):
                raise DataError("已注册资源不能修改类型或区域，请使用新的资源编号", 409)
            if resource["zone_id"] not in self.p.config["zones"]:
                raise DataError("未知区域")
            db.execute("""INSERT INTO resources VALUES(?,?,?,?,?,?,?,?,NULL)
              ON CONFLICT(resource_id,mode,run_id) DO UPDATE SET
              online=excluded.online,on_duty=excluded.on_duty,last_seen=excluded.last_seen""",
                       (*key, resource["kind"], resource["zone_id"], int(resource["online"]),
                        int(resource["on_duty"]), self.clock()))
            self.log(db, "resource_heartbeat", resource, actor="admin")
        # 离线立即释放/改派；资源恢复后立即尝试接管等待中的事件。
        self.tick()
        return {"resource_id": resource["resource_id"], "saved": True}

    def _advance(self, db, event_id, trace_id=None):
        event = self._event(db, event_id)
        if event["status"] in {"CLOSED", "PENDING_CLOSE"}:
            return {"event_id": event_id, "status": event["status"], "action": "NONE"}
        active = db.execute("SELECT * FROM tasks WHERE event_id=? AND state IN ('PENDING','ACCEPTED')", (event_id,)).fetchone()
        if active:
            return {"event_id": event_id, "status": event["status"], "action": "EXISTING_TASK", "task_id": active["task_id"]}
        history = db.execute("SELECT * FROM tasks WHERE event_id=?", (event_id,)).fetchall()
        # 只允许首轮人员候选事件尝试机器人；机器人失败/完成后进入人工阶段。
        kinds = ["robot", "guard"] if event["category"] == "NIGHT_PERSON_CANDIDATE" and not history else ["guard"]
        rows = db.execute("SELECT * FROM resources WHERE zone_id=? AND mode=? AND run_id=? ORDER BY resource_id",
                          (event["zone_id"], event["mode"], event["run_id"])).fetchall()
        attempted = {task["resource_id"] for task in history if task["state"] in {"FAILED", "REJECTED", "CANCELLED"}}
        readings = [{"resource_id": r["resource_id"], "kind": r["kind"], "online": bool(r["online"]),
                     "on_duty": bool(r["on_duty"]), "stale": self.clock() - r["last_seen"] > self.heartbeat_seconds,
                     "busy": r["busy_task_id"] is not None, "already_failed": r["resource_id"] in attempted} for r in rows]
        chosen = next((r for kind in kinds for r in rows if r["kind"] == kind and self._resource_valid(r)
                       and not r["busy_task_id"] and r["resource_id"] not in attempted), None)
        if chosen is None and event["status"] == "PENDING_DISPATCH":
            last = db.execute("SELECT detail FROM audit WHERE event_id=? AND action='dispatch_deferred' ORDER BY sequence DESC LIMIT 1", (event_id,)).fetchone()
            if last and json.loads(last["detail"]).get("availability") == readings:
                return {"event_id": event_id, "status": "PENDING_DISPATCH", "action": "WAIT_FOR_RESOURCE"}
        self.log(db, "query_available_resources", {"resources": readings, "rules": ["R04", "R05"]}, event_id, trace_id=trace_id)
        if chosen is None:
            db.execute("UPDATE events SET status='PENDING_DISPATCH' WHERE event_id=?", (event_id,))
            self.log(db, "dispatch_deferred", {"reason": "NO_ELIGIBLE_RESOURCE", "previous_state": event["status"],
                     "next_state": "PENDING_DISPATCH", "availability": readings,
                     "action_required": "值班负责人补充资源或人工接管"}, event_id, trace_id=trace_id)
            return {"event_id": event_id, "status": "PENDING_DISPATCH", "action": "WAIT_FOR_RESOURCE"}
        task_id = uid("task")
        now = self.clock()
        db.execute("INSERT INTO tasks VALUES(?,?,?,?,?,?, 'PENDING',?,?,NULL,NULL,NULL)",
                   (task_id, event_id, chosen["resource_id"], event["mode"], event["run_id"], chosen["kind"], now, now + self.task_seconds))
        updated = db.execute("""UPDATE resources SET busy_task_id=? WHERE resource_id=? AND mode=? AND run_id=? AND busy_task_id IS NULL""",
                             (task_id, chosen["resource_id"], event["mode"], event["run_id"])).rowcount
        if updated != 1:
            raise DataError("资源已被占用，请重试", 409)
        next_state = "PENDING_EVIDENCE" if event["category"] == "INPUT_QUALITY" else "VERIFYING"
        db.execute("UPDATE events SET status=? WHERE event_id=?", (next_state, event_id))
        self.log(db, "dispatch_task", {"task_id": task_id, "resource_id": chosen["resource_id"], "kind": chosen["kind"],
                 "previous_state": event["status"], "next_state": next_state, "rules": ["R04", "R05", "R06"],
                 "reason": "ROBOT_FIRST" if chosen["kind"] == "robot" else "HUMAN_VERIFICATION_REQUIRED"}, event_id, trace_id=trace_id)
        return {"event_id": event_id, "status": next_state, "action": "DISPATCH", "task_id": task_id, "resource_id": chosen["resource_id"]}

    def advance(self, event_id, trace_id=None):
        with self.p.connection(write=True) as db:
            return self._advance(db, event_id, trace_id)

    def _release(self, db, task, state, reason=None, result=None):
        db.execute("UPDATE tasks SET state=?,finished_at=?,reason=?,result_json=? WHERE task_id=?",
                   (state, self.clock(), reason, dumps(result) if result is not None else None, task["task_id"]))
        db.execute("UPDATE resources SET busy_task_id=NULL WHERE busy_task_id=?", (task["task_id"],))

    def _mutate(self, action, actor, body, operation):
        fingerprint = hashlib.sha256(dumps(body).encode()).hexdigest()
        request_id = body["request_id"]
        error = None
        result = None
        with self.p.connection(write=True) as db:
            old = db.execute("SELECT * FROM workflow_requests WHERE actor=? AND action=? AND request_id=?",
                             (actor, action, request_id)).fetchone()
            if old:
                if old["fingerprint"] != fingerprint:
                    error = DataError("动作幂等键对应不同内容", 409)
                    self.log(db, "workflow_idempotency_conflict", {"action": action, "request_id": request_id}, actor=actor)
                else:
                    return {**json.loads(old["result_json"]), "duplicate": True}
            else:
                db.execute("SAVEPOINT mutation")
                try:
                    result = operation(db)
                    db.execute("RELEASE mutation")
                    db.execute("INSERT INTO workflow_requests VALUES(?,?,?,?,?)",
                               (actor, action, request_id, fingerprint, dumps(result)))
                except DataError as exc:
                    db.execute("ROLLBACK TO mutation")
                    db.execute("RELEASE mutation")
                    self.log(db, "workflow_action_blocked", {"action": action, "reason": str(exc),
                             "request_id": request_id}, body.get("event_id"), actor)
                    error = exc
        if error:
            raise error
        return result

    def _task(self, db, task_id, *, actor=None, kind=None, active=True):
        task = db.execute("SELECT * FROM tasks WHERE task_id=?", (task_id,)).fetchone()
        if not task:
            raise DataError("任务不存在", 404)
        if kind and task["kind"] != kind:
            raise DataError("任务类型不匹配", 409)
        if actor is not None and task["resource_id"] != actor:
            raise DataError("仅被指派的保安可操作此任务", 403)
        if active:
            if task["state"] not in {"PENDING", "ACCEPTED"}:
                raise DataError("任务已结束", 409)
            resource = db.execute("SELECT * FROM resources WHERE resource_id=? AND mode=? AND run_id=?",
                                  (task["resource_id"], task["mode"], task["run_id"])).fetchone()
            if task["deadline"] <= self.clock() or not self._resource_valid(resource):
                raise DataError("任务已超时或资源不可用，等待重新派单", 409)
        return task

    def accept(self, actor, body):
        def operation(db):
            task = self._task(db, body["task_id"], actor=actor, kind="guard")
            if task["state"] != "PENDING":
                raise DataError("仅待接单任务可接单", 409)
            db.execute("UPDATE tasks SET state='ACCEPTED',deadline=? WHERE task_id=?",
                       (self.clock() + self.task_seconds, task["task_id"]))
            db.execute("UPDATE events SET status='VERIFYING' WHERE event_id=?", (task["event_id"],))
            self.log(db, "accept_task", {"task_id": task["task_id"], "next_state": "VERIFYING"}, task["event_id"], actor)
            return {"task_id": task["task_id"], "state": "ACCEPTED"}
        return self._mutate("accept", actor, body, operation)

    def reject(self, actor, body):
        def operation(db):
            task = self._task(db, body["task_id"], actor=actor, kind="guard")
            self._release(db, task, "REJECTED", body["reason"])
            self.log(db, "reject_task", {"task_id": task["task_id"], "reason": body["reason"]}, task["event_id"], actor)
            return {"task_id": task["task_id"], "state": "REJECTED", "next": self._advance(db, task["event_id"])}
        return self._mutate("reject", actor, body, operation)

    def robot_result(self, body):
        def operation(db):
            task = self._task(db, body["task_id"], kind="robot")
            if body["success"]:
                if not body["asset_ids"]:
                    raise DataError("机器人完成复核必须回传可读图像证据", 422)
                for asset_id in body["asset_ids"]:
                    row = db.execute("SELECT * FROM assets WHERE asset_id=?", (asset_id,)).fetchone()
                    if not row:
                        raise DataError("机器人证据不存在", 422)
                    meta = json.loads(row["meta"])
                    path = self.p.media / meta["sha256"]
                    captured = datetime.fromisoformat(meta["captured_at"].replace("Z", "+00:00")).timestamp()
                    if (meta["source_id"] != task["resource_id"] or meta["mode"] != task["mode"] or
                            meta["run_id"] != task["run_id"] or meta["validation"] != "image_decoded" or
                            captured < task["created_at"] - 5 or captured > self.clock() + 5 or
                            not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != meta["sha256"]):
                        raise DataError("机器人证据来源/模式/时间/内容不匹配", 422)
                    db.execute("INSERT OR IGNORE INTO task_assets VALUES(?,?)", (task["task_id"], asset_id))
                state = "COMPLETED"
            else:
                if not body["reason"].strip():
                    raise DataError("任务失败必须提供原因")
                state = "FAILED"
            self._release(db, task, state, body["reason"], {"asset_ids": body["asset_ids"]})
            self.log(db, "robot_verification_result", {"task_id": task["task_id"], "state": state,
                     "asset_ids": body["asset_ids"], "reason": body["reason"]}, task["event_id"], "robot-adapter")
            return {"task_id": task["task_id"], "state": state, "next": self._advance(db, task["event_id"])}
        return self._mutate("robot_result", "robot-adapter", body, operation)

    def _snapshot(self, db, event_id):
        return {"records": [r[0] for r in db.execute("SELECT record_id FROM event_records WHERE event_id=? ORDER BY record_id", (event_id,))],
                "task_assets": [r[0] for r in db.execute("""SELECT a.asset_id FROM task_assets a JOIN tasks t ON t.task_id=a.task_id
                  WHERE t.event_id=? ORDER BY a.asset_id""", (event_id,))]}

    def submit_guard(self, actor, body):
        def operation(db):
            task = self._task(db, body["task_id"], actor=actor, kind="guard", active=False)
            event = self._event(db, task["event_id"])
            if task["state"] == "ACCEPTED":
                self._task(db, task["task_id"], actor=actor, kind="guard")
            elif not (task["state"] == "COMPLETED" and event["status"] == "PENDING_CLOSE"):
                raise DataError("需先接单；仅待关闭阶段允许重新提交意见", 409)
            if event["status"] not in {"VERIFYING", "PENDING_CLOSE"}:
                raise DataError("当前事件状态不允许提交处置结果", 409)
            if not body["evidence_verified"]:
                raise DataError("需保安明确确认现场核实和证据复核完成；不得自动结案", 422)
            result = {"guard_id": actor, "resolution": body["resolution"], "comment": body["comment"],
                      "evidence_verified": True, "evidence_snapshot": self._snapshot(db, event["event_id"])}
            self._release(db, task, "COMPLETED", result=result)
            db.execute("UPDATE events SET status='PENDING_CLOSE' WHERE event_id=?", (event["event_id"],))
            self.log(db, "submit_guard_result", {"task_id": task["task_id"], **result, "next_state": "PENDING_CLOSE", "rules": ["R06", "R07"]}, event["event_id"], actor)
            return {"event_id": event["event_id"], "status": "PENDING_CLOSE", "task_id": task["task_id"]}
        return self._mutate("submit_guard", actor, body, operation)

    def close(self, actor, body):
        def operation(db):
            event = self._event(db, body["event_id"])
            if event["status"] != "PENDING_CLOSE":
                raise DataError("事件必须先由授权保安核实并提交意见", 409)
            task = db.execute("""SELECT * FROM tasks WHERE event_id=? AND kind='guard' AND state='COMPLETED'
              ORDER BY finished_at DESC LIMIT 1""", (event["event_id"],)).fetchone()
            if not task or task["resource_id"] != actor:
                raise DataError("仅提交该事件处理结果的保安可以确认关闭", 403)
            result = json.loads(task["result_json"] or "{}")
            if not result.get("comment", "").strip() or not result.get("evidence_verified"):
                raise DataError("缺少处理意见或证据核实确认", 422)
            if result["evidence_snapshot"] != self._snapshot(db, event["event_id"]):
                raise DataError("提交意见后新增了证据，请复核并重新提交处理意见", 409)
            db.execute("INSERT INTO closures VALUES(?,?,?,?,?,?,?)", (event["event_id"], actor, task["task_id"], self.clock(),
                       result["resolution"], result["comment"], dumps(result["evidence_snapshot"])))
            db.execute("UPDATE events SET status='CLOSED' WHERE event_id=?", (event["event_id"],))
            self.log(db, "close_event", {"previous_state": "PENDING_CLOSE", "next_state": "CLOSED", "rules": ["R07"],
                     "task_id": task["task_id"], "resolution": result["resolution"]}, event["event_id"], actor)
            return {"event_id": event["event_id"], "status": "CLOSED"}
        return self._mutate("close", actor, body, operation)

    def tick(self):
        """持久化任务恢复；后台定时运行，也可由管理端显式触发。"""
        failed = []
        with self.p.connection(write=True) as db:
            active = db.execute("SELECT * FROM tasks WHERE state IN ('PENDING','ACCEPTED')").fetchall()
            for task in active:
                resource = db.execute("SELECT * FROM resources WHERE resource_id=? AND mode=? AND run_id=?",
                                      (task["resource_id"], task["mode"], task["run_id"])).fetchone()
                if task["deadline"] <= self.clock() or not self._resource_valid(resource):
                    reason = "TASK_TIMEOUT" if task["deadline"] <= self.clock() else "RESOURCE_OFFLINE_OR_STALE"
                    self._release(db, task, "FAILED", reason)
                    self.log(db, "recover_failed_task", {"task_id": task["task_id"], "reason": reason, "resource_released": True}, task["event_id"])
                    failed.append(task["task_id"])
            events = db.execute("SELECT event_id FROM events WHERE status IN ('PENDING_REVIEW','PENDING_EVIDENCE','PENDING_DISPATCH','VERIFYING')").fetchall()
            results = [self._advance(db, row["event_id"]) for row in events]
        return {"recovered_tasks": failed, "events": results}

    def view(self, event_id):
        with self.p.connection() as db:
            event = dict(self._event(db, event_id))
            tasks = []
            for row in db.execute("SELECT * FROM tasks WHERE event_id=? ORDER BY created_at,task_id", (event_id,)):
                task = dict(row)
                task["result"] = json.loads(task.pop("result_json") or "null")
                task["asset_ids"] = [r[0] for r in db.execute("SELECT asset_id FROM task_assets WHERE task_id=?", (task["task_id"],))]
                tasks.append(task)
            closure = db.execute("SELECT * FROM closures WHERE event_id=?", (event_id,)).fetchone()
            logs = [{**dict(row), "detail": json.loads(row["detail"])} for row in db.execute("SELECT * FROM audit WHERE event_id=? ORDER BY sequence", (event_id,))]
            return {"event": event, "tasks": tasks, "closure": dict(closure) if closure else None, "timeline": logs}

    def resources(self, mode, run_id):
        with self.p.connection() as db:
            return [{**dict(r), "eligible": self._resource_valid(r) and not r["busy_task_id"]}
                    for r in db.execute("SELECT * FROM resources WHERE mode=? AND run_id=? ORDER BY resource_id", (mode, run_id))]

    def overview(self, mode, run_id, limit=200):
        """单次查询返回大屏所需事件、任务、资源和规则执行记录。"""
        events = self.p.list_events(mode, run_id, limit)
        details = [self.view(event["event_id"]) for event in events]
        with self.p.connection() as db:
            active = db.execute("SELECT COUNT(*) FROM tasks WHERE mode=? AND run_id=? AND state IN ('PENDING','ACCEPTED')",
                                (mode, run_id)).fetchone()[0]
            pending = db.execute("SELECT COUNT(*) FROM events WHERE mode=? AND run_id=? AND status IN ('PENDING_DISPATCH','PENDING_EVIDENCE','PENDING_REVIEW','PENDING_CLOSE')",
                                 (mode, run_id)).fetchone()[0]
            audit = [dict(row) for row in db.execute("SELECT * FROM audit WHERE sequence > (SELECT COALESCE(MAX(sequence)-1000,0) FROM audit) ORDER BY sequence DESC LIMIT 200")]
            record_ids = {row[0] for row in db.execute("SELECT r.record_id FROM records r WHERE r.mode=? AND r.run_id=?", (mode, run_id))}
            event_ids = {event["event"]["event_id"] for event in details}
        for row in audit:
            row["detail"] = json.loads(row["detail"])
        timeline = [row for row in audit if row["event_id"] in event_ids or row["record_id"] in record_ids or
                    (row["action"] == "resource_heartbeat" and row["detail"].get("mode") == mode and row["detail"].get("run_id") == run_id)]
        return {"mode": mode, "run_id": run_id, "counts": {"events": len(events), "active_tasks": active, "pending_events": pending,
                "closed_events": sum(e["event"]["status"] == "CLOSED" for e in details)},
                "events": details, "resources": self.resources(mode, run_id), "timeline": timeline}

    def runs(self, mode, limit=30):
        with self.p.connection() as db:
            rows = db.execute("""SELECT mode,run_id,MAX(last_seen) AS latest,COUNT(*) AS event_count
              FROM events WHERE mode=? GROUP BY mode,run_id ORDER BY latest DESC LIMIT ?""",
                              (mode, min(max(limit, 1), 100))).fetchall()
            known = {row["run_id"] for row in rows}
            resources = db.execute("SELECT run_id,COUNT(*) AS resource_count FROM resources WHERE mode=? GROUP BY run_id ORDER BY run_id DESC", (mode,)).fetchall()
        seen = set(known)
        result = []
        for row in rows:
            item = dict(row)
            resource = next((value for value in resources if value["run_id"] == item["run_id"]), None)
            item["resource_count"] = resource["resource_count"] if resource else 0
            result.append(item)
        for row in resources:
            if row["run_id"] not in seen:
                seen.add(row["run_id"])
                result.append({"mode": mode, "run_id": row["run_id"], "latest": None, "event_count": 0, "resource_count": row["resource_count"]})
        return result[:limit]
