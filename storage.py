from __future__ import annotations

import json
import os
import shutil
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
DATA_DIR = Path(os.getenv("VIDEO_TRANSCRIBER_DATA_DIR", ROOT / "data")).resolve()
DB_PATH = DATA_DIR / "app.db"
UPLOAD_DIR = DATA_DIR / "uploads"
EXPORT_DIR = DATA_DIR / "exports"

SCHEMA = """
CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','disabled')),
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, approved_at TEXT, approved_by TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL, revoked_at TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, source_type TEXT NOT NULL, source TEXT,
  media_path TEXT, status TEXT NOT NULL DEFAULT 'pending', progress INTEGER NOT NULL DEFAULT 0,
  error TEXT, duration REAL NOT NULL DEFAULT 0, language TEXT DEFAULT 'zh',
  segments_json TEXT NOT NULL DEFAULT '[]', chapters_json TEXT NOT NULL DEFAULT '[]',
  translations_json TEXT NOT NULL DEFAULT '[]',
  paragraphs_json TEXT NOT NULL DEFAULT '[]',
  summary_md TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  completed_at TEXT, owner_id TEXT NOT NULL REFERENCES users(id),
  queued_at TEXT, started_at TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  worker_id TEXT, lease_until TEXT, heartbeat TEXT, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_id TEXT PRIMARY KEY, heartbeat TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worker_heartbeats_time ON worker_heartbeats(heartbeat);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
);
"""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 30000")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def init_db() -> None:
    for directory in (DATA_DIR, UPLOAD_DIR, EXPORT_DIR):
        directory.mkdir(parents=True, exist_ok=True)
    with connect() as conn:
        conn.executescript(SCHEMA)
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(tasks)")}
        if "owner_id" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN owner_id TEXT REFERENCES users(id)")
        queue_columns = {
            "queued_at": "TEXT", "started_at": "TEXT", "attempts": "INTEGER NOT NULL DEFAULT 0",
            "worker_id": "TEXT", "lease_until": "TEXT", "heartbeat": "TEXT", "finished_at": "TEXT",
        }
        for name, declaration in queue_columns.items():
            if name not in columns:
                conn.execute(f"ALTER TABLE tasks ADD COLUMN {name} {declaration}")
        if "translations_json" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN translations_json TEXT NOT NULL DEFAULT '[]'")
        if "paragraphs_json" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN paragraphs_json TEXT NOT NULL DEFAULT '[]'")
        conn.execute("UPDATE tasks SET queued_at=COALESCE(queued_at, created_at) WHERE status='pending'")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tasks_owner_created ON tasks(owner_id, created_at DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tasks_queue ON tasks(status, queued_at, created_at)")
        conn.executescript("""
        CREATE TRIGGER IF NOT EXISTS tasks_owner_required_insert
        BEFORE INSERT ON tasks WHEN NEW.owner_id IS NULL
        BEGIN SELECT RAISE(ABORT, 'tasks.owner_id is required'); END;
        CREATE TRIGGER IF NOT EXISTS tasks_owner_required_update
        BEFORE UPDATE OF owner_id ON tasks WHEN NEW.owner_id IS NULL
        BEGIN SELECT RAISE(ABORT, 'tasks.owner_id is required'); END;
        """)
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(1, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(2, ?)", (now_iso(),))


def capabilities() -> dict[str, bool]:
    ffprobe = shutil.which("ffprobe") is not None
    ffmpeg = shutil.which("ffmpeg") is not None
    try:
        import yt_dlp  # noqa: F401
        yt_dlp_available = True
    except ImportError:
        yt_dlp_available = False
    try:
        import faster_whisper  # noqa: F401
        whisper = True
    except ImportError:
        try:
            import whisper  # type: ignore # noqa: F401
            whisper = True
        except ImportError:
            whisper = False
    return {"yt_dlp": yt_dlp_available, "ffmpeg": ffmpeg, "ffprobe": ffprobe, "whisper": whisper}


def _dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row else None


def create_user(email: str, password_hash: str, *, role: str = "user", status: str = "pending",
                must_change_password: bool = False) -> dict[str, Any]:
    with connect() as conn:
        if conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] >= 20:
            raise ValueError("用户数量已达到上限")
        user_id = uuid.uuid4().hex
        now = now_iso()
        try:
            conn.execute(
                "INSERT INTO users(id,email,password_hash,role,status,must_change_password,created_at,approved_at) VALUES(?,?,?,?,?,?,?,?)",
                (user_id, email, password_hash, role, status, int(must_change_password), now, now if status == "approved" else None),
            )
        except sqlite3.IntegrityError as exc:
            raise ValueError("无法完成注册") from exc
    return get_user(user_id)  # type: ignore[return-value]


def ensure_admin(email: str, password_hash: str) -> dict[str, Any]:
    user = get_user_by_email(email)
    if user:
        if user["role"] != "admin":
            raise ValueError("管理员邮箱已被普通用户占用")
    else:
        user = create_user(email, password_hash, role="admin", status="approved", must_change_password=False)
    with connect() as conn:
        conn.execute("UPDATE tasks SET owner_id = ? WHERE owner_id IS NULL", (user["id"],))
    return user


def get_user(user_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        return _dict(conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone())


def get_user_by_email(email: str) -> dict[str, Any] | None:
    with connect() as conn:
        return _dict(conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone())


def list_users() -> list[dict[str, Any]]:
    with connect() as conn:
        return [dict(row) for row in conn.execute("SELECT * FROM users ORDER BY created_at")]


def update_user_status(user_id: str, status: str, approved_by: str) -> dict[str, Any] | None:
    approved_at = now_iso() if status == "approved" else None
    with connect() as conn:
        cur = conn.execute("UPDATE users SET status=?, approved_at=?, approved_by=? WHERE id=?", (status, approved_at, approved_by, user_id))
        if not cur.rowcount:
            return None
        if status != "approved":
            conn.execute("UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL", (now_iso(), user_id))
    return get_user(user_id)


def set_user_password(user_id: str, password_hash: str, *, must_change: bool) -> None:
    with connect() as conn:
        conn.execute("UPDATE users SET password_hash=?, must_change_password=? WHERE id=?", (password_hash, int(must_change), user_id))


def create_session(token_hash: str, user_id: str, expires_at: str) -> None:
    with connect() as conn:
        conn.execute("INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)", (token_hash, user_id, now_iso(), expires_at))


def get_session_user(token_hash: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.status='approved'",
            (token_hash, now_iso()),
        ).fetchone()
        return _dict(row)


def revoke_session(token_hash: str) -> None:
    with connect() as conn:
        conn.execute("UPDATE sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL", (now_iso(), token_hash))


def revoke_user_sessions(user_id: str) -> None:
    with connect() as conn:
        conn.execute("UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL", (now_iso(), user_id))


def row_to_task(row: sqlite3.Row) -> dict[str, Any]:
    item = dict(row)
    item["segments"] = json.loads(item.pop("segments_json"))
    item["chapters"] = json.loads(item.pop("chapters_json"))
    item["translations"] = json.loads(item.pop("translations_json", None) or "[]")
    item["paragraphs"] = json.loads(item.pop("paragraphs_json", None) or "[]")
    return item


def create_task(task: dict[str, Any]) -> dict[str, Any]:
    owner_id = task.get("owner_id")
    if not owner_id:
        raise ValueError("任务必须关联所有者")
    now = now_iso()
    values = {
        "id": task["id"], "title": task["title"], "source_type": task["source_type"],
        "source": task.get("source"), "media_path": task.get("media_path"),
        "status": task.get("status", "pending"), "progress": int(task.get("progress", 0)),
        "error": task.get("error"), "duration": float(task.get("duration", 0)),
        "language": task.get("language", "zh"), "segments_json": json.dumps(task.get("segments", []), ensure_ascii=False),
        "chapters_json": json.dumps(task.get("chapters", []), ensure_ascii=False),
        "translations_json": json.dumps(task.get("translations", []), ensure_ascii=False),
        "paragraphs_json": json.dumps(task.get("paragraphs", []), ensure_ascii=False),
        "summary_md": task.get("summary_md", ""), "created_at": now, "updated_at": now,
        "completed_at": task.get("completed_at"), "owner_id": owner_id,
        "queued_at": now if task.get("status", "pending") == "pending" else task.get("queued_at"),
    }
    with connect() as conn:
        conn.execute(f"INSERT INTO tasks ({','.join(values)}) VALUES ({','.join('?' for _ in values)})", tuple(values.values()))
    return get_task(task["id"])  # type: ignore[return-value]


def _with_queue_metadata(task: dict[str, Any], positions: dict[str, int]) -> dict[str, Any]:
    status = task.get("status")
    attempts = int(task.get("attempts") or 0)
    task["attempts"] = attempts
    task["queue_position"] = positions.get(task["id"]) if status == "pending" else None
    task["queue_stage"] = {
        "pending": "requeued" if attempts > 0 else "queued",
        "processing": "processing",
        "success": "completed",
        "failed": "failed",
    }.get(status, "unknown")
    return task


def _pending_positions(conn: sqlite3.Connection) -> dict[str, int]:
    rows = conn.execute(
        """SELECT id FROM tasks WHERE status='pending'
           ORDER BY COALESCE(queued_at, created_at), created_at, id"""
    ).fetchall()
    return {row["id"]: position for position, row in enumerate(rows, start=1)}


def get_task(task_id: str, owner_id: str | None = None) -> dict[str, Any] | None:
    sql, params = "SELECT * FROM tasks WHERE id = ?", [task_id]
    if owner_id is not None:
        sql += " AND owner_id = ?"; params.append(owner_id)
    with connect() as conn:
        conn.execute("BEGIN")
        row = conn.execute(sql, params).fetchone()
        if not row:
            return None
        return _with_queue_metadata(row_to_task(row), _pending_positions(conn))


def list_tasks(owner_id: str | None = None) -> list[dict[str, Any]]:
    sql, params = "SELECT * FROM tasks", []
    if owner_id is not None:
        sql += " WHERE owner_id = ?"; params.append(owner_id)
    sql += " ORDER BY created_at DESC"
    with connect() as conn:
        conn.execute("BEGIN")
        positions = _pending_positions(conn)
        return [_with_queue_metadata(row_to_task(row), positions) for row in conn.execute(sql, params).fetchall()]


def count_active_tasks() -> int:
    with connect() as conn:
        return int(conn.execute("SELECT COUNT(*) FROM tasks WHERE status IN ('pending','processing')").fetchone()[0])


def update_task(task_id: str, *, expected_owner_id: str | None = None, **changes: Any) -> dict[str, Any] | None:
    allowed = {"title", "source", "media_path", "status", "progress", "error", "duration", "language", "summary_md", "completed_at", "owner_id"}
    mapped: dict[str, Any] = {}
    for key, value in changes.items():
        if key == "segments": mapped["segments_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "chapters": mapped["chapters_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "translations": mapped["translations_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "paragraphs": mapped["paragraphs_json"] = json.dumps(value, ensure_ascii=False)
        elif key in allowed: mapped[key] = value
        else: raise ValueError(f"Unsupported task field: {key}")
    complete_if_missing = mapped.get("status") == "success" and "completed_at" not in mapped
    if mapped.get("status") != "success" and "status" in mapped and "completed_at" not in mapped:
        mapped["completed_at"] = None
    mapped["updated_at"] = now_iso()
    assignments = [f"{key} = ?" for key in mapped]
    values = list(mapped.values())
    if complete_if_missing:
        assignments.append("completed_at = COALESCE(completed_at, ?)")
        values.append(now_iso())
    where = "id = ?"
    where_values: tuple[Any, ...] = (task_id,)
    if expected_owner_id is not None:
        where += " AND owner_id = ?"
        where_values += (expected_owner_id,)
    with connect() as conn:
        conn.execute(f"UPDATE tasks SET {', '.join(assignments)} WHERE {where}", (*values, *where_values))
    return get_task(task_id, owner_id=expected_owner_id)


def merge_translations(task_id: str, start: int, texts: list[str], expected_owner_id: str | None = None) -> dict[str, Any] | None:
    """事务内把 [start, start+len(texts)) 的译文合并进已存 translations,避免并发请求互相覆盖已存译文。"""
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT segments_json, translations_json, owner_id FROM tasks WHERE id=?", (task_id,)).fetchone()
        if row is None or (expected_owner_id is not None and row["owner_id"] != expected_owner_id):
            conn.rollback()
            return None
        total = len(json.loads(row["segments_json"] or "[]"))
        merged = json.loads(row["translations_json"] or "[]")
        if len(merged) < total:
            merged.extend([""] * (total - len(merged)))
        merged = merged[:total]
        for offset, text in enumerate(texts):
            if 0 <= start + offset < total:
                merged[start + offset] = text
        conn.execute("UPDATE tasks SET translations_json=?, updated_at=? WHERE id=?",
                     (json.dumps(merged, ensure_ascii=False), now_iso(), task_id))
        conn.commit()
    return get_task(task_id, owner_id=expected_owner_id)


def update_claim(task_id: str, worker_id: str, **changes: Any) -> bool:
    """Update a processing task only while the caller still owns its lease."""
    allowed = {"title", "source", "media_path", "progress", "error", "duration", "language", "summary_md"}
    mapped: dict[str, Any] = {}
    for key, value in changes.items():
        if key == "segments": mapped["segments_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "chapters": mapped["chapters_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "paragraphs": mapped["paragraphs_json"] = json.dumps(value, ensure_ascii=False)
        elif key in allowed: mapped[key] = value
        else: raise ValueError(f"Unsupported claimed task field: {key}")
    if not mapped:
        return True
    mapped["updated_at"] = now_iso()
    assignments = ", ".join(f"{key} = ?" for key in mapped)
    with connect() as conn:
        cursor = conn.execute(
            f"UPDATE tasks SET {assignments} WHERE id=? AND status='processing' AND worker_id=?",
            (*mapped.values(), task_id, worker_id),
        )
    return cursor.rowcount == 1


def record_worker_heartbeat(worker_id: str, at: str | None = None) -> None:
    """Record liveness for a worker slot, including while it is idle."""
    if not worker_id:
        raise ValueError("worker_id is required")
    heartbeat = at or now_iso()
    with connect() as conn:
        conn.execute(
            """INSERT INTO worker_heartbeats(worker_id, heartbeat) VALUES(?, ?)
               ON CONFLICT(worker_id) DO UPDATE SET heartbeat=excluded.heartbeat""",
            (worker_id, heartbeat),
        )


def worker_activity(max_age_seconds: float = 90, now: datetime | None = None) -> dict[str, Any]:
    """Return active worker-slot evidence without exposing host/process identifiers."""
    if max_age_seconds <= 0:
        raise ValueError("max_age_seconds must be positive")
    current = now or datetime.now(timezone.utc)
    cutoff = (current - timedelta(seconds=max_age_seconds)).isoformat()
    with connect() as conn:
        row = conn.execute(
            """SELECT COUNT(*) AS active_workers, MAX(heartbeat) AS latest_heartbeat
               FROM worker_heartbeats WHERE heartbeat >= ?""",
            (cutoff,),
        ).fetchone()
    return {
        "active_workers": int(row["active_workers"]),
        "latest_heartbeat": row["latest_heartbeat"],
        "max_age_seconds": max_age_seconds,
    }


def queue_task(task_id: str) -> dict[str, Any] | None:
    """Put an existing task into the durable FIFO queue.

    重排队意味着将重新转录:一并清空旧译文与 AI 语义断点(新片段配旧断点/旧译文都会错位)。
    """
    now = now_iso()
    with connect() as conn:
        conn.execute(
            """UPDATE tasks SET status='pending', progress=0, error=NULL, queued_at=?,
               started_at=NULL, worker_id=NULL, lease_until=NULL, heartbeat=NULL,
               finished_at=NULL, completed_at=NULL, translations_json='[]',
               paragraphs_json='[]', updated_at=? WHERE id=?""",
            (now, now, task_id),
        )
    return get_task(task_id)


def requeue_expired_leases(now: str | None = None) -> int:
    """Return abandoned processing tasks to the queue after their lease expires.

    达到重试上限的过期任务直接判 failed(毒丸熔断),避免反复压垮 worker 的任务永久占队头。
    """
    current = now or now_iso()
    try:
        max_attempts = max(1, int(os.getenv("TRANSCRIBE_MAX_ATTEMPTS", "3")))
    except ValueError:
        max_attempts = 3
    with connect() as conn:
        conn.execute(
            """UPDATE tasks SET status='failed',
               error='转录多次失败(疑似媒体导致转录进程中断),已达重试上限并停止',
               worker_id=NULL, lease_until=NULL, heartbeat=NULL, finished_at=?,
               completed_at=NULL, progress=0, updated_at=?
               WHERE status='processing' AND lease_until IS NOT NULL AND lease_until < ?
                 AND attempts >= ?""",
            (current, current, current, max_attempts),
        )
        cursor = conn.execute(
            """UPDATE tasks SET status='pending', worker_id=NULL, lease_until=NULL,
               heartbeat=NULL, queued_at=COALESCE(queued_at, ?), updated_at=?
               WHERE status='processing' AND lease_until IS NOT NULL AND lease_until < ?
                 AND attempts < ?""",
            (current, current, current, max_attempts),
        )
    return cursor.rowcount


def claim_next_task(worker_id: str, lease_seconds: int = 120) -> dict[str, Any] | None:
    """Atomically lease the oldest queued task to exactly one worker."""
    if not worker_id:
        raise ValueError("worker_id is required")
    if lease_seconds < 1:
        raise ValueError("lease_seconds must be positive")
    now_dt = datetime.now(timezone.utc)
    now, lease_until = now_dt.isoformat(), (now_dt + timedelta(seconds=lease_seconds)).isoformat()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            """SELECT id FROM tasks WHERE status='pending'
               ORDER BY COALESCE(queued_at, created_at), created_at, id LIMIT 1"""
        ).fetchone()
        if row is None:
            conn.commit()
            return None
        cursor = conn.execute(
            """UPDATE tasks SET status='processing', progress=MAX(progress, 1),
               started_at=COALESCE(started_at, ?), attempts=attempts+1,
               worker_id=?, lease_until=?, heartbeat=?, updated_at=?
               WHERE id=? AND status='pending'""",
            (now, worker_id, lease_until, now, now, row["id"]),
        )
        if cursor.rowcount != 1:
            conn.rollback()
            return None
        claimed = conn.execute("SELECT * FROM tasks WHERE id=?", (row["id"],)).fetchone()
        conn.commit()
    return row_to_task(claimed)


def heartbeat_task(task_id: str, worker_id: str, lease_seconds: int = 120) -> bool:
    if lease_seconds < 1:
        raise ValueError("lease_seconds must be positive")
    now_dt = datetime.now(timezone.utc)
    now, lease_until = now_dt.isoformat(), (now_dt + timedelta(seconds=lease_seconds)).isoformat()
    with connect() as conn:
        cursor = conn.execute(
            """UPDATE tasks SET heartbeat=?, lease_until=?, updated_at=?
               WHERE id=? AND status='processing' AND worker_id=?""",
            (now, lease_until, now, task_id, worker_id),
        )
    return cursor.rowcount == 1


def finish_claim(task_id: str, worker_id: str, status: str, error: str | None = None) -> bool:
    if status not in {"success", "failed"}:
        raise ValueError("terminal status must be success or failed")
    now = now_iso()
    with connect() as conn:
        cursor = conn.execute(
            """UPDATE tasks SET status=?, error=?, progress=CASE WHEN ?='success' THEN 100 ELSE 0 END,
               worker_id=NULL, lease_until=NULL, heartbeat=NULL, finished_at=?,
               completed_at=CASE WHEN ?='success' THEN ? ELSE NULL END, updated_at=?
               WHERE id=? AND status='processing' AND worker_id=?""",
            (status, error, status, now, status, now, now, task_id, worker_id),
        )
    return cursor.rowcount == 1


def queue_position(task_id: str) -> int | None:
    with connect() as conn:
        task = conn.execute("SELECT status, queued_at, created_at FROM tasks WHERE id=?", (task_id,)).fetchone()
        if task is None or task["status"] != "pending":
            return None
        return int(conn.execute(
            """SELECT COUNT(*) + 1 FROM tasks WHERE status='pending' AND
               (COALESCE(queued_at, created_at) < COALESCE(?, ?) OR
                (COALESCE(queued_at, created_at) = COALESCE(?, ?) AND created_at < ?))""",
            (task["queued_at"], task["created_at"], task["queued_at"], task["created_at"], task["created_at"]),
        ).fetchone()[0])


def _task_artifacts(item: dict[str, Any]) -> list[Path]:
    candidates: list[Path] = []
    if item.get("media_path"): candidates.append(Path(item["media_path"]))
    candidates.extend(EXPORT_DIR.glob(f"{item['id']}.*"))
    safe, seen = [], set()
    for candidate in candidates:
        resolved = candidate.resolve(strict=False)
        if resolved in seen: continue
        if not any(resolved == base or base in resolved.parents for base in (UPLOAD_DIR, EXPORT_DIR)): continue
        seen.add(resolved); safe.append(resolved)
    return safe


def delete_task(task_id: str) -> dict[str, Any] | None:
    item = get_task(task_id)
    if not item: return None
    for path in _task_artifacts(item): path.unlink(missing_ok=True)
    with connect() as conn: conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
    return item


def cleanup_expired_tasks(cutoff: datetime) -> dict[str, Any]:
    cutoff_utc = cutoff.astimezone(timezone.utc)
    with connect() as conn:
        candidates = conn.execute("SELECT * FROM tasks WHERE status='success' AND completed_at IS NOT NULL AND media_path IS NOT NULL ORDER BY completed_at").fetchall()
    rows = [row for row in candidates if datetime.fromisoformat(row["completed_at"]).astimezone(timezone.utc) <= cutoff_utc]
    cleaned, failed = [], {}
    for row in rows:
        item = row_to_task(row)
        try:
            for path in _task_artifacts(item): path.unlink(missing_ok=True)
            update_task(item["id"], media_path=None); cleaned.append(item["id"])
        except OSError as exc: failed[item["id"]] = str(exc)
    return {"cleaned": cleaned, "failed": failed}


# ---- 键值设置表:目前用于站长「共享模型」(0.8.2) ----

def get_setting(key: str) -> str | None:
    with connect() as conn:
        row = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else None


def set_setting(key: str, value: str) -> None:
    with connect() as conn:
        conn.execute(
            "INSERT INTO settings(key, value, updated_at) VALUES(?,?,?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            (key, value, now_iso()),
        )
        conn.commit()


def delete_setting(key: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM settings WHERE key=?", (key,))
        conn.commit()


_SHARED_AI_KEY = "shared_ai"


def get_shared_ai_config() -> dict[str, str] | None:
    """站长设的全站共享 AI 配置(JSON)。无 key 视为未配置,返回 None。"""
    raw = get_setting(_SHARED_AI_KEY)
    if not raw:
        return None
    try:
        data = json.loads(raw)
    except (ValueError, json.JSONDecodeError):
        return None
    key = (data.get("key") or "").strip()
    if not key:
        return None
    return {"key": key, "base_url": (data.get("base_url") or "").strip(), "model": (data.get("model") or "").strip()}


def set_shared_ai_config(key: str, base_url: str, model: str) -> None:
    """写共享配置。key 传空则保留原 key(仅改 base_url/model),便于站长改模型时不必重填 key。"""
    key = (key or "").strip()
    if not key:
        existing = get_shared_ai_config()
        key = existing["key"] if existing else ""
    if not key:
        raise ValueError("首次设置共享 AI 必须提供 API Key")
    set_setting(_SHARED_AI_KEY, json.dumps(
        {"key": key, "base_url": (base_url or "").strip(), "model": (model or "").strip()},
        ensure_ascii=False,
    ))


def clear_shared_ai_config() -> None:
    delete_setting(_SHARED_AI_KEY)
