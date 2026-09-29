"""SQLite persistence implementation for the VideoTranscriber monolith."""

from __future__ import annotations

import hashlib
import json
from urllib.parse import urlsplit
import os
import secrets
import shutil
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from videotranscriber.domain.asr_metadata import validate_engine, validate_fallbacks, validate_model
from videotranscriber.domain.email import is_reachable_email, normalize_email
from videotranscriber.domain.task_retry import retry_block_reason
from videotranscriber.integrations.platform_urls import platform_source_key

ROOT = Path(__file__).resolve().parents[2]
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
  retention_days INTEGER NOT NULL DEFAULT 7 CHECK(retention_days IN (7,14)),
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
  title_revision INTEGER NOT NULL DEFAULT 0,
  title_user_edited INTEGER NOT NULL DEFAULT 0,
  source_key TEXT,
  media_path TEXT, status TEXT NOT NULL DEFAULT 'pending', progress INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT '排队等待处理', error TEXT, duration REAL NOT NULL DEFAULT 0, language TEXT DEFAULT 'zh',
  segments_json TEXT NOT NULL DEFAULT '[]', chapters_json TEXT NOT NULL DEFAULT '[]',
  translations_json TEXT NOT NULL DEFAULT '[]',
  -- A task keeps one translation cache.  Its language is required to decide whether it is reusable.
  translation_lang TEXT,
  -- One browser translation run owns all of its batches.  A newer run replaces this token so
  -- an older tab cannot reclaim the cache with a later batch.
  translation_generation TEXT,
  translation_visible INTEGER NOT NULL DEFAULT 0,
  -- Every transcript mutation gets a new revision.  AI derivatives may only be saved when
  -- the revision they read is still current, so a slow request can never revive stale content.
  content_revision INTEGER NOT NULL DEFAULT 0,
  paragraphs_json TEXT NOT NULL DEFAULT '[]',
  terms_json TEXT NOT NULL DEFAULT '[]',
  mindmap_json TEXT NOT NULL DEFAULT '{}',
  -- Mind-map edits are full snapshots.  A separate revision prevents two tabs from silently
  -- replacing each other's layout/text customizations while the source summary is unchanged.
  mindmap_revision INTEGER NOT NULL DEFAULT 0,
  imported_transcript INTEGER NOT NULL DEFAULT 0,
  subtitle_origin TEXT NOT NULL DEFAULT '',
  asr_engine TEXT NOT NULL DEFAULT '',
  asr_model TEXT NOT NULL DEFAULT '',
  asr_fallbacks TEXT NOT NULL DEFAULT '[]',
  summary_md TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  completed_at TEXT, owner_id TEXT NOT NULL REFERENCES users(id),
  queued_at TEXT, started_at TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  worker_id TEXT, lease_until TEXT, heartbeat TEXT, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_id TEXT PRIMARY KEY, heartbeat TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worker_heartbeats_time ON worker_heartbeats(heartbeat);
CREATE TABLE IF NOT EXISTS user_model_configs (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slot TEXT NOT NULL CHECK(slot IN ('asr_primary', 'asr_backup', 'ai')),
  provider TEXT NOT NULL, base_url TEXT NOT NULL, model TEXT NOT NULL,
  key_ciphertext TEXT NOT NULL, key_hint TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, slot)
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_threads (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, owner_id TEXT NOT NULL, title TEXT NOT NULL,
  content_revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_chat_threads_task_owner ON chat_threads(task_id, owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_threads_expiry ON chat_threads(expires_at);
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user','assistant')), content TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]', followups_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  FOREIGN KEY(thread_id) REFERENCES chat_threads(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_thread_created ON chat_messages(thread_id, created_at, id);
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id TEXT PRIMARY KEY, actor_id TEXT, actor_email TEXT NOT NULL, action TEXT NOT NULL,
  target_id TEXT, target_email TEXT, detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_log(created_at DESC);
CREATE TABLE IF NOT EXISTS summary_jobs (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, owner_id TEXT NOT NULL,
  template TEXT NOT NULL DEFAULT 'general', content_revision INTEGER NOT NULL,
  expected_summary_signature TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','success','failed')),
  stage TEXT NOT NULL DEFAULT '等待后台生成', progress INTEGER NOT NULL DEFAULT 0,
  completed_steps INTEGER NOT NULL DEFAULT 0, total_steps INTEGER NOT NULL DEFAULT 1,
  error TEXT, runner_id TEXT, lease_until TEXT,
  created_at TEXT NOT NULL, started_at TEXT, updated_at TEXT NOT NULL, finished_at TEXT,
  FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_summary_jobs_task_created ON summary_jobs(task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_summary_jobs_owner_status ON summary_jobs(owner_id, status, created_at);
CREATE TABLE IF NOT EXISTS summary_evidence_cache (
  task_id TEXT NOT NULL, owner_id TEXT NOT NULL, content_revision INTEGER NOT NULL,
  template TEXT NOT NULL, prompt_version INTEGER NOT NULL DEFAULT 1,
  chunk_index INTEGER NOT NULL, chunk_total INTEGER NOT NULL, chunk_signature TEXT NOT NULL,
  evidence TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(task_id, content_revision, template, prompt_version, chunk_index),
  FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_summary_evidence_owner ON summary_evidence_cache(owner_id, task_id);
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL,
  created_at TEXT NOT NULL, last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens(user_id, created_at);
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
        user_columns = {row["name"] for row in conn.execute("PRAGMA table_info(users)")}
        if "retention_days" not in user_columns:
            conn.execute("ALTER TABLE users ADD COLUMN retention_days INTEGER NOT NULL DEFAULT 7")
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
        # NULL deliberately means an unlabelled legacy cache.  It remains readable, but must never
        # be reused for a newly selected target language.
        if "translation_lang" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN translation_lang TEXT")
        if "translation_generation" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN translation_generation TEXT")
        # 译文缓存和是否在详情页展示是两件事。旧任务也默认收起，不能因缓存存在而自动露出。
        if "translation_visible" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN translation_visible INTEGER NOT NULL DEFAULT 0")
        if "content_revision" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 0")
        if "paragraphs_json" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN paragraphs_json TEXT NOT NULL DEFAULT '[]'")
        if "terms_json" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN terms_json TEXT NOT NULL DEFAULT '[]'")
        if "mindmap_json" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN mindmap_json TEXT NOT NULL DEFAULT '{}'")
        if "mindmap_revision" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN mindmap_revision INTEGER NOT NULL DEFAULT 0")
        if "imported_transcript" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN imported_transcript INTEGER NOT NULL DEFAULT 0")
        if "asr_model" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN asr_model TEXT NOT NULL DEFAULT ''")
        if "asr_engine" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN asr_engine TEXT NOT NULL DEFAULT ''")
        if "asr_fallbacks" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN asr_fallbacks TEXT NOT NULL DEFAULT '[]'")
        if "subtitle_origin" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN subtitle_origin TEXT NOT NULL DEFAULT ''")
        if "source_key" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN source_key TEXT")
        if "title_revision" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN title_revision INTEGER NOT NULL DEFAULT 0")
        if "title_user_edited" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN title_user_edited INTEGER NOT NULL DEFAULT 0")
        if "stage" not in columns:
            conn.execute("ALTER TABLE tasks ADD COLUMN stage TEXT NOT NULL DEFAULT '排队等待处理'")
        chat_columns = {row["name"] for row in conn.execute("PRAGMA table_info(chat_threads)")}
        if "content_revision" not in chat_columns:
            # Existing conversations are conservatively tied to revision 0.  Tasks that have
            # already changed will expose those threads as read-only stale history after upgrade.
            conn.execute("ALTER TABLE chat_threads ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 0")
        conn.execute("UPDATE tasks SET queued_at=COALESCE(queued_at, created_at) WHERE status='pending'")
        for row in conn.execute("SELECT id,source FROM tasks WHERE source IS NOT NULL AND COALESCE(source_key,'')='' ").fetchall():
            key = platform_source_key(row["source"] or "")
            if key:
                conn.execute("UPDATE tasks SET source_key=? WHERE id=?", (key, row["id"]))
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tasks_owner_created ON tasks(owner_id, created_at DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tasks_owner_source_key ON tasks(owner_id, source_key)")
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
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(3, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(4, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(5, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(6, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(7, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(8, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(9, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(10, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(10, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(11, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(12, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(13, ?)", (now_iso(),))
        conn.execute("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(14, ?)", (now_iso(),))


def capabilities() -> dict[str, bool]:
    ffprobe = shutil.which("ffprobe") is not None
    ffmpeg = shutil.which("ffmpeg") is not None
    engine = os.getenv("TRANSCRIBE_ENGINE", "faster-whisper")
    whisper = False
    try:
        if engine == "faster-whisper":
            import faster_whisper  # noqa: F401
            whisper = True
        elif engine == "sensevoice":
            import sherpa_onnx  # noqa: F401
            directory = Path(os.getenv("SENSEVOICE_DIR", "data/models/sensevoice")).expanduser()
            whisper = all((directory / name).is_file() for name in (
                "model.int8.onnx", "tokens.txt", "silero_vad.onnx",
            ))
    except ImportError:
        whisper = False
    return {
        "ffmpeg": ffmpeg,
        "ffprobe": ffprobe,
        "whisper": whisper,
    }


def _dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row else None


def create_user(email: str, password_hash: str, *, role: str = "user", status: str = "pending",
                must_change_password: bool = False, bypass_gate: bool = False,
                invite_code: str | None = None) -> dict[str, Any]:
    """Create an account.

    ``bypass_gate`` skips the public registration switch and the seat cap.  Only the admin
    bootstrap and the站长's own console may use it, so closing registration can never lock the
    owner out of their own server.

    ``invite_code`` 走邀请码通道:核销成功即 ``status="approved"``,朋友不必等站长批准。
    它**跳过公开注册开关**(站长关掉公开注册后仍要能定向放人,这正是邀请码的用途),
    但**照样受名额上限约束**——否则链接被转发出去会把 2 核服务器撑爆。

    核销与建号在同一个 ``BEGIN IMMEDIATE`` 事务内完成。缺了这一步,并发注册会出现
    「码消耗了但建号失败」,或两人同时抢到最后一个名额。

    邮箱在**进入事务之前**先过 ``normalize_email``——和登录路径同一个函数。放在这里
    (而不是各调用方各自处理)是因为它是所有建号路径的唯一入口:注册、邀请码、站长
    引导都要经过。不合法就抛 ``ValueError`` 直接中止,绝不建一个登不进去的账号;
    顺序上也必须早于 ``_consume_invite``,否则邀请码会为一个建不出来的账号白白核销。
    """
    email = normalize_email(email)
    settings = registration_settings()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if invite_code:
            _consume_invite(conn, invite_code, email)
            status = "approved"
        elif not bypass_gate and not settings["open"]:
            raise ValueError("站长已暂停新账号注册")
        if not bypass_gate and conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] >= settings["max_users"]:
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
    """站长引导:确保这个邮箱存在且是 admin。

    ``normalize_email`` 必须在**查库之前**执行,而不是只靠 ``create_user`` 兜底:
    查库用的键要和登录时用的键一致,否则「已存在」判断会漏掉,接着建号又撞 UNIQUE,
    最后抛出来的是一句看不懂的「无法完成注册」。

    邮箱不合法时这里直接抛 ``ValueError``,由调用方(启动流程)把它变成明确的启动
    失败。宁可服务起不来,也不要像以前那样默默建出一个 `admin@localhost` ——
    那个账号建得成、登不进,用户完全看不出为什么。
    """
    email = normalize_email(email)
    user = get_user_by_email(email)
    if user:
        if user["role"] != "admin":
            raise ValueError("管理员邮箱已被普通用户占用")
    else:
        user = create_user(email, password_hash, role="admin", status="approved",
                           must_change_password=False, bypass_gate=True)
    adopt_orphan_tasks(user["id"])
    return user


def adopt_orphan_tasks(owner_id: str) -> int:
    """把没有归属的历史任务挂到这个账号名下,返回本次改动的行数。

    这是站长引导的第二项职责,和「建号」是两回事:早期版本的任务行 ``owner_id`` 为
    NULL,不认领就没有任何人能在列表里看到它们。启动流程即便因为邮箱配置有问题走了
    降级分支(不建号、沿用库里已有的站长),这一步也必须照常执行,否则「不阻止启动」
    会顺手退化成「悄悄少做一件事」。

    只认领 ``owner_id IS NULL`` 的行,不会把别人名下的任务改走。
    """
    with connect() as conn:
        return conn.execute("UPDATE tasks SET owner_id = ? WHERE owner_id IS NULL", (owner_id,)).rowcount


def find_usable_admin() -> dict[str, Any] | None:
    """库里是否已经有一个**真的能登进去**的站长账号?没有就返回 ``None``。

    启动流程用它决定:``VIDEO_TRANSCRIBER_ADMIN_EMAIL`` 不合法或没配时,是拒绝启动
    (全新部署,不挡就会建出废账号),还是降级成警告(老实例已经在正常服务)。判据
    必须严格到「拿这一行当降级依据是安全的」,四条缺一不可:

      1. 行存在;
      2. ``role='admin'`` —— 普通用户进不了站长后台;
      3. ``status='approved'`` —— pending/rejected/disabled 会被 ``verify_login`` 和
         ``get_session_user`` 挡在门外,等于登不进去;
      4. ``is_reachable_email(email)`` —— 邮箱本身规范化后仍等于自己。修复之前建出的
         ``admin@localhost`` 也是 role=admin、status=approved 的,但登录查库用的是规范
         形式,永远匹配不上。拿这种废账号当「已有可用站长」等于把 fail-closed 保护
         绕过去了。

    这里**只读**,不建号、不改号、不动密码。
    """
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM users WHERE role = 'admin' AND status = 'approved' ORDER BY created_at"
        ).fetchall()
    for row in rows:
        user = dict(row)
        if is_reachable_email(str(user.get("email") or "")):
            return user
    return None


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
            changed = now_iso()
            conn.execute("UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL", (changed, user_id))
            # Revoke active worker claims in the same transaction as the account status change.
            # Re-approving later must start a fresh claim, never resurrect the old process.
            conn.execute(
                """UPDATE tasks SET status='pending', progress=0, worker_id=NULL, lease_until=NULL,
                   heartbeat=NULL, stage='排队等待处理', queued_at=COALESCE(queued_at, ?),
                   attempts=MAX(0, attempts-1), error=NULL,
                   asr_engine='', asr_model='', asr_fallbacks='[]',
                   segments_json=CASE WHEN imported_transcript=1 THEN segments_json ELSE '[]' END,
                   translations_json='[]', translation_lang=NULL, translation_generation=NULL,
                   translation_visible=0, paragraphs_json='[]', terms_json='[]', summary_md='', chapters_json='[]',
                   mindmap_json='{}', mindmap_revision=mindmap_revision+1, completed_at=NULL,
                   content_revision=content_revision+1, updated_at=?
                   WHERE owner_id=? AND status='processing'""",
                (changed, changed, user_id),
            )
    return get_user(user_id)


def set_user_password(user_id: str, password_hash: str, *, must_change: bool) -> None:
    with connect() as conn:
        conn.execute("UPDATE users SET password_hash=?, must_change_password=? WHERE id=?", (password_hash, int(must_change), user_id))


def set_user_retention_days(user_id: str, retention_days: int) -> dict[str, Any] | None:
    if retention_days not in {7, 14}:
        raise ValueError("保存期限只能是 7 天或 14 天")
    with connect() as conn:
        cursor = conn.execute("UPDATE users SET retention_days=? WHERE id=?", (retention_days, user_id))
        if cursor.rowcount != 1:
            return None
    return get_user(user_id)


def delete_user(user_id: str) -> dict[str, Any] | None:
    """Remove an account together with every task, artifact and session it owns.

    ``tasks.owner_id`` was added by a guarded ALTER TABLE and therefore has no ON DELETE
    CASCADE, so the tasks (and their media/export files) must be removed explicitly first.
    Sessions, chat threads and messages do cascade.
    """
    user = get_user(user_id)
    if not user:
        return None
    with connect() as conn:
        rows = [dict(row) for row in conn.execute("SELECT * FROM tasks WHERE owner_id=?", (user_id,)).fetchall()]
    freed_bytes = 0
    for item in rows:
        freed_bytes += _artifact_bytes(item)
        for path in _task_artifacts(item):
            path.unlink(missing_ok=True)
    with connect() as conn:
        conn.execute("DELETE FROM tasks WHERE owner_id=?", (user_id,))
        conn.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))
        conn.execute("DELETE FROM settings WHERE key IN (?, ?)",
                     (f"asr_alerts:{user_id}", f"asr_notice_read_at:{user_id}"))
        conn.execute("DELETE FROM users WHERE id=?", (user_id,))
    return {"id": user_id, "email": user.get("email"), "deleted_tasks": len(rows), "freed_bytes": freed_bytes}


def delete_users_bulk(targets: list[dict[str, str]], *, actor_id: str) -> dict[str, Any]:
    """Validate the complete selection and remove accounts atomically.

    Status snapshots prevent a pending selection from deleting newly approved users.
    Files are removed only after the database commit; cleanup failures are reported.
    """
    ids = [target["id"] for target in targets]
    if not ids or len(ids) > 200 or len(ids) != len(set(ids)):
        raise ValueError("请选择 1 到 200 个不重复的账号")
    artifacts: set[Path] = set()
    placeholders = ",".join("?" for _ in ids)
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        rows = {row["id"]: dict(row) for row in conn.execute(
            f"SELECT id,email,role,status FROM users WHERE id IN ({placeholders})", ids,
        )}
        for target in targets:
            user = rows.get(target["id"])
            if not user:
                raise ValueError("所选账号已变化，请刷新列表后重新选择")
            if user["id"] == actor_id or user["role"] == "admin":
                raise PermissionError("不能批量删除自己或管理员")
            if user["status"] != target["status"]:
                raise ValueError("所选账号状态已变化，请刷新列表后重新选择")
        tasks = [dict(row) for row in conn.execute(
            f"SELECT * FROM tasks WHERE owner_id IN ({placeholders})", ids,
        )]
        if any(task["status"] in {"pending", "processing"} for task in tasks):
            raise ValueError("所选账号有进行中的任务，请先完成或停止任务")
        for task in tasks:
            artifacts.update(_task_artifacts(task))
        conn.execute(f"DELETE FROM tasks WHERE owner_id IN ({placeholders})", ids)
        conn.execute(f"DELETE FROM sessions WHERE user_id IN ({placeholders})", ids)
        for user_id in ids:
            conn.execute("DELETE FROM settings WHERE key IN (?, ?)",
                         (f"asr_alerts:{user_id}", f"asr_notice_read_at:{user_id}"))
        conn.execute(f"DELETE FROM users WHERE id IN ({placeholders})", ids)
    freed = failed = 0
    for path in artifacts:
        try:
            size = path.stat().st_size if path.exists() else 0
            path.unlink(missing_ok=True)
            freed += size
        except OSError:
            failed += 1
    return {"ok": True, "deleted_count": len(ids), "deleted_tasks": len(tasks),
            "freed_bytes": freed, "cleanup_failed": failed}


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


def purge_expired_sessions(*, grace_days: int = 1, now: datetime | None = None) -> int:
    """删掉已经**没有任何作用**的会话行,返回删除条数。

    `get_session_user` 早就不认过期和已吊销的行了,但它们一条都没被删过:每次
    登录、每次改密码都新增一行,只增不减。一个长期运行的站点最后会拖着一张
    只剩垃圾的表,每次鉴权都要在里面查一次。

    `grace_days` 是留给排查的余量——刚过期就抹掉,出了问题连「他确实登录过」
    都查不到了。只删过期或吊销**超过**这段时间的行。
    """
    moment = now or datetime.now(timezone.utc)
    cutoff = (moment - timedelta(days=max(0, grace_days))).isoformat()
    with connect() as conn:
        cursor = conn.execute(
            "DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)",
            (cutoff, cutoff),
        )
        return int(cursor.rowcount or 0)


def _chat_expiry(retention_hours: float = 168) -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=max(1.0, retention_hours))).isoformat()


def _chat_thread_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    item = dict(row)
    item["message_count"] = int(item.get("message_count") or 0)
    return item


def _chat_message_dict(row: sqlite3.Row) -> dict[str, Any]:
    item = dict(row)
    item["citations"] = json.loads(item.pop("citations_json", None) or "[]")
    item["followups"] = json.loads(item.pop("followups_json", None) or "[]")
    return item


def create_chat_thread(task_id: str, owner_id: str, title: str = "新对话", *, retention_hours: float = 168) -> dict[str, Any]:
    thread_id, created = uuid.uuid4().hex, now_iso()
    clean_title = " ".join(str(title or "新对话").split())[:80] or "新对话"
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        task = conn.execute(
            """SELECT t.content_revision FROM tasks t JOIN users u ON u.id=t.owner_id
               WHERE t.id=? AND t.owner_id=? AND u.status='approved'""",
            (task_id, owner_id),
        ).fetchone()
        if task is None:
            conn.rollback()
            raise ValueError("任务不存在")
        conn.execute(
            """INSERT INTO chat_threads(
                   id,task_id,owner_id,title,content_revision,created_at,updated_at,expires_at
               ) VALUES(?,?,?,?,?,?,?,?)""",
            (thread_id, task_id, owner_id, clean_title, int(task["content_revision"] or 0),
             created, created, _chat_expiry(retention_hours)),
        )
        conn.commit()
    return get_chat_thread(thread_id, task_id=task_id, owner_id=owner_id)  # type: ignore[return-value]


def get_chat_thread(thread_id: str, *, task_id: str, owner_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(
            """SELECT t.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id=t.id) AS message_count
               FROM chat_threads t WHERE t.id=? AND t.task_id=? AND t.owner_id=?""",
            (thread_id, task_id, owner_id),
        ).fetchone()
    return _chat_thread_dict(row)


def list_chat_threads(task_id: str, owner_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            """SELECT t.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id=t.id) AS message_count
               FROM chat_threads t WHERE t.task_id=? AND t.owner_id=?
               ORDER BY t.updated_at DESC, t.created_at DESC""",
            (task_id, owner_id),
        ).fetchall()
    return [_chat_thread_dict(row) for row in rows]  # type: ignore[misc]


def rename_chat_thread(thread_id: str, *, task_id: str, owner_id: str, title: str) -> dict[str, Any] | None:
    clean_title = " ".join(str(title).split())[:80] or "新对话"
    with connect() as conn:
        conn.execute(
            "UPDATE chat_threads SET title=?, updated_at=? WHERE id=? AND task_id=? AND owner_id=?",
            (clean_title, now_iso(), thread_id, task_id, owner_id),
        )
    return get_chat_thread(thread_id, task_id=task_id, owner_id=owner_id)


def list_chat_messages(thread_id: str, *, task_id: str, owner_id: str, limit: int | None = None) -> list[dict[str, Any]]:
    params: list[Any] = [thread_id, task_id, owner_id]
    base = """SELECT m.* FROM chat_messages m JOIN chat_threads t ON t.id=m.thread_id
              WHERE m.thread_id=? AND t.task_id=? AND t.owner_id=?"""
    if limit is not None:
        sql = "SELECT * FROM (" + base + " ORDER BY m.created_at DESC, m.id DESC LIMIT ?) ORDER BY created_at, id"
        params.append(max(1, int(limit)))
    else:
        sql = base + " ORDER BY m.created_at, m.id"
    with connect() as conn:
        rows = conn.execute(sql, params).fetchall()
    return [_chat_message_dict(row) for row in rows]


def append_chat_message(thread_id: str, *, task_id: str, owner_id: str, role: str, content: str,
                        citations: list[Any] | None = None, followups: list[str] | None = None,
                        retention_hours: float = 168) -> dict[str, Any]:
    if role not in {"user", "assistant"}:
        raise ValueError("不支持的对话角色")
    message_id, created = uuid.uuid4().hex, now_iso()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        exists = conn.execute(
            "SELECT 1 FROM chat_threads WHERE id=? AND task_id=? AND owner_id=?",
            (thread_id, task_id, owner_id),
        ).fetchone()
        if not exists:
            conn.rollback()
            raise ValueError("对话不存在")
        conn.execute(
            """INSERT INTO chat_messages(id,thread_id,role,content,citations_json,followups_json,created_at)
               VALUES(?,?,?,?,?,?,?)""",
            (message_id, thread_id, role, str(content)[:50000], json.dumps(citations or [], ensure_ascii=False),
             json.dumps(followups or [], ensure_ascii=False), created),
        )
        conn.execute(
            "UPDATE chat_threads SET updated_at=?, expires_at=? WHERE id=?",
            (created, _chat_expiry(retention_hours), thread_id),
        )
        row = conn.execute("SELECT * FROM chat_messages WHERE id=?", (message_id,)).fetchone()
        conn.commit()
    return _chat_message_dict(row)


def append_chat_turn(*, thread_id: str | None, task_id: str, owner_id: str, title: str,
                     user_content: str, assistant_content: str,
                     user_citations: list[Any] | None = None,
                     citations: list[Any] | None = None, followups: list[str] | None = None,
                     expected_content_revision: int, retention_hours: float = 168) -> dict[str, Any]:
    """Atomically persist one user/assistant turn against the transcript version it used.

    A slow answer must not survive a transcript edit or account disable, and a concurrent thread
    deletion must never leave only the user half of a turn behind.
    """
    user_message_id, assistant_message_id = uuid.uuid4().hex, uuid.uuid4().hex
    user_created = now_iso()
    assistant_created = (datetime.fromisoformat(user_created) + timedelta(microseconds=1)).isoformat()
    clean_title = " ".join(str(title or "新对话").split())[:80] or "新对话"
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        owner = conn.execute("SELECT status FROM users WHERE id=?", (owner_id,)).fetchone()
        if owner is None or owner["status"] != "approved":
            conn.rollback()
            return {"status": "owner_inactive"}
        task = conn.execute(
            "SELECT status, content_revision FROM tasks WHERE id=? AND owner_id=?",
            (task_id, owner_id),
        ).fetchone()
        if task is None:
            conn.rollback()
            return {"status": "task_missing"}
        if task["status"] != "success" or int(task["content_revision"] or 0) != expected_content_revision:
            conn.rollback()
            return {"status": "task_stale"}

        current_thread_id = thread_id
        if current_thread_id:
            thread = conn.execute(
                """SELECT t.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id=t.id) AS message_count
                   FROM chat_threads t WHERE t.id=? AND t.task_id=? AND t.owner_id=?""",
                (current_thread_id, task_id, owner_id),
            ).fetchone()
            if thread is None:
                conn.rollback()
                return {"status": "thread_missing"}
            if int(thread["content_revision"] or 0) != expected_content_revision:
                conn.rollback()
                return {"status": "thread_stale"}
            message_count = int(thread["message_count"] or 0)
        else:
            current_thread_id = uuid.uuid4().hex
            conn.execute(
                """INSERT INTO chat_threads(
                       id,task_id,owner_id,title,content_revision,created_at,updated_at,expires_at
                   ) VALUES(?,?,?,?,?,?,?,?)""",
                (current_thread_id, task_id, owner_id, clean_title, expected_content_revision,
                 user_created, assistant_created, _chat_expiry(retention_hours)),
            )
            message_count = 0

        conn.execute(
            """INSERT INTO chat_messages(id,thread_id,role,content,citations_json,followups_json,created_at)
               VALUES(?,?,?,?,?,?,?)""",
            (user_message_id, current_thread_id, "user", str(user_content)[:50000],
             json.dumps(user_citations or [], ensure_ascii=False), json.dumps([], ensure_ascii=False), user_created),
        )
        conn.execute(
            """INSERT INTO chat_messages(id,thread_id,role,content,citations_json,followups_json,created_at)
               VALUES(?,?,?,?,?,?,?)""",
            (assistant_message_id, current_thread_id, "assistant", str(assistant_content)[:50000],
             json.dumps(citations or [], ensure_ascii=False), json.dumps(followups or [], ensure_ascii=False),
             assistant_created),
        )
        conn.execute(
            """UPDATE chat_threads SET title=CASE WHEN ?=0 THEN ? ELSE title END,
                      updated_at=?, expires_at=? WHERE id=?""",
            (message_count, clean_title, assistant_created, _chat_expiry(retention_hours), current_thread_id),
        )
        user_row = conn.execute("SELECT * FROM chat_messages WHERE id=?", (user_message_id,)).fetchone()
        assistant_row = conn.execute("SELECT * FROM chat_messages WHERE id=?", (assistant_message_id,)).fetchone()
        thread_row = conn.execute(
            """SELECT t.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id=t.id) AS message_count
               FROM chat_threads t WHERE t.id=?""",
            (current_thread_id,),
        ).fetchone()
        conn.commit()
    return {
        "status": "ok",
        "thread": _chat_thread_dict(thread_row),
        "user_message": _chat_message_dict(user_row),
        "assistant_message": _chat_message_dict(assistant_row),
    }


def delete_chat_thread(thread_id: str, *, task_id: str, owner_id: str) -> bool:
    with connect() as conn:
        cursor = conn.execute(
            "DELETE FROM chat_threads WHERE id=? AND task_id=? AND owner_id=?",
            (thread_id, task_id, owner_id),
        )
    return cursor.rowcount == 1


def delete_task_chat_threads(task_id: str, *, owner_id: str) -> int:
    with connect() as conn:
        cursor = conn.execute("DELETE FROM chat_threads WHERE task_id=? AND owner_id=?", (task_id, owner_id))
    return cursor.rowcount


def cleanup_expired_chat_threads(now: datetime | None = None) -> int:
    current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat()
    with connect() as conn:
        cursor = conn.execute("DELETE FROM chat_threads WHERE expires_at <= ?", (current,))
    return cursor.rowcount


def row_to_task(row: sqlite3.Row) -> dict[str, Any]:
    item = dict(row)
    item["title_revision"] = max(0, int(item.get("title_revision") or 0))
    item["title_user_edited"] = bool(item.get("title_user_edited"))
    item["content_revision"] = max(0, int(item.get("content_revision") or 0))
    item["mindmap_revision"] = max(0, int(item.get("mindmap_revision") or 0))
    item["segments"] = json.loads(item.pop("segments_json"))
    item["chapters"] = json.loads(item.pop("chapters_json"))
    item["translations"] = json.loads(item.pop("translations_json", None) or "[]")
    # None is intentional for caches written before translation_lang existed.  Do not guess a
    # language from their contents: a guess could silently reuse the wrong language.
    item["translation_lang"] = item.get("translation_lang") or None
    item["translation_generation"] = item.get("translation_generation") or None
    item["translation_visible"] = bool(item.get("translation_visible"))
    item["paragraphs"] = json.loads(item.pop("paragraphs_json", None) or "[]")
    item["terms"] = json.loads(item.pop("terms_json", None) or "[]")
    try:
        item["mindmap"] = json.loads(item.pop("mindmap_json", None) or "{}")
    except (TypeError, json.JSONDecodeError):
        item["mindmap"] = {}
    item["imported_transcript"] = bool(item.get("imported_transcript"))
    item["subtitle_origin"] = item.get("subtitle_origin") or ""
    item["asr_engine"] = validate_engine(item.get("asr_engine") or "", legacy=True)
    item["asr_model"] = validate_model(item.get("asr_model") or "")
    item["asr_fallbacks"] = validate_fallbacks(json.loads(item.get("asr_fallbacks") or "[]"), legacy=True)
    return item


def create_task(task: dict[str, Any]) -> dict[str, Any]:
    owner_id = task.get("owner_id")
    if not owner_id:
        raise ValueError("任务必须关联所有者")
    now = now_iso()
    values = {
        "id": task["id"], "title": task["title"], "source_type": task["source_type"],
        "title_revision": max(0, int(task.get("title_revision", 0))),
        "title_user_edited": int(bool(task.get("title_user_edited", False))),
        "source": task.get("source"), "source_key": task.get("source_key") or platform_source_key(task.get("source") or ""),
        "media_path": task.get("media_path"),
        "status": task.get("status", "pending"), "progress": int(task.get("progress", 0)),
        "stage": task.get("stage", "排队等待处理"), "error": task.get("error"), "duration": float(task.get("duration", 0)),
        "language": task.get("language", "zh"), "segments_json": json.dumps(task.get("segments", []), ensure_ascii=False),
        "chapters_json": json.dumps(task.get("chapters", []), ensure_ascii=False),
        "translations_json": json.dumps(task.get("translations", []), ensure_ascii=False),
        "translation_lang": task.get("translation_lang"),
        "translation_generation": task.get("translation_generation"),
        "translation_visible": int(bool(task.get("translation_visible", False))),
        "content_revision": max(0, int(task.get("content_revision", 0))),
        "paragraphs_json": json.dumps(task.get("paragraphs", []), ensure_ascii=False),
        "terms_json": json.dumps(task.get("terms", []), ensure_ascii=False),
        "mindmap_json": json.dumps(task.get("mindmap", {}), ensure_ascii=False),
        "mindmap_revision": max(0, int(task.get("mindmap_revision", 0))),
        "imported_transcript": int(bool(task.get("imported_transcript", False))),
        "subtitle_origin": task.get("subtitle_origin") or "",
        "asr_engine": validate_engine(task.get("asr_engine") or ""),
        "asr_model": validate_model(task.get("asr_model") or ""),
        "asr_fallbacks": json.dumps(validate_fallbacks(task.get("asr_fallbacks", []))),
        "summary_md": task.get("summary_md", ""), "created_at": now, "updated_at": now,
        "completed_at": task.get("completed_at"), "owner_id": owner_id,
        "queued_at": now if task.get("status", "pending") == "pending" else task.get("queued_at"),
    }
    with connect() as conn:
        conn.execute(f"INSERT INTO tasks ({','.join(values)}) VALUES ({','.join('?' for _ in values)})", tuple(values.values()))
    return get_task(task["id"])  # type: ignore[return-value]


def _with_queue_metadata(task: dict[str, Any], metrics: dict[str, dict[str, Any]]) -> dict[str, Any]:
    status = task.get("status")
    attempts = int(task.get("attempts") or 0)
    task["attempts"] = attempts
    info = metrics.get(task["id"]) or {}
    task["queue_position"] = info.get("position") if status == "pending" else None
    # 预计剩余秒数:排队中算「前面都跑完 + 自己跑完」,处理中算「自己还剩多少」。
    task["queue_eta_seconds"] = info.get("eta_seconds") if status in {"pending", "processing"} else None
    # 时长还没解析出来时,前端要说“正在解析”,不能报一个编出来的分钟数。
    task["queue_duration_known"] = info.get("duration_known") if status in {"pending", "processing"} else None
    task["queue_stage"] = {
        "pending": "requeued" if attempts > 0 else "queued",
        "processing": "processing",
        "success": "completed",
        "failed": "failed",
    }.get(status, "unknown")
    return task


def _queue_metrics(conn: sqlite3.Connection, workers: int | None = None) -> dict[str, dict[str, Any]]:
    """整条队列的位次与预计完成时间。

    位次沿用 worker 领取任务的排序(``claim_next_task``),两者必须一致,
    否则界面显示的「第 2 位」和实际被领取的顺序会对不上。

    ETA 要把别人的任务也算进去——它们同样占着转录槽,只看自己会严重偏乐观。
    """
    rows = conn.execute(
        """SELECT t.id, t.status, t.duration, t.progress, t.started_at
           FROM tasks t JOIN users u ON u.id=t.owner_id
           WHERE t.status IN ('pending','processing') AND u.status='approved'
           ORDER BY CASE t.status WHEN 'processing' THEN 0 ELSE 1 END,
                    COALESCE(t.queued_at, t.created_at), t.created_at, t.id"""
    ).fetchall()
    if not rows:
        return {}

    slot_count = _transcribe_workers() if workers is None else max(1, int(workers))
    factor = transcription_realtime_factor(conn)
    now = datetime.now(timezone.utc)
    running = [row for row in rows if row["status"] == "processing"]
    waiting = [row for row in rows if row["status"] == "pending"]
    metrics: dict[str, dict[str, Any]] = {}

    # 正在跑的各占一个槽,槽的空闲时刻就是它的剩余时间。
    slots = [_remaining_seconds(row, factor, now) for row in running[:slot_count]]
    for row in running:
        metrics[row["id"]] = {
            "position": None,
            "eta_seconds": round(_remaining_seconds(row, factor, now)),
            "duration_known": float(row["duration"] or 0) > 0,
        }
    while len(slots) < slot_count:
        slots.append(0.0)

    for position, row in enumerate(waiting, start=1):
        slots.sort()
        duration = float(row["duration"] or 0)
        slots[0] += (duration or _UNKNOWN_DURATION_SECONDS) * factor
        metrics[row["id"]] = {
            "position": position,
            "eta_seconds": round(slots[0]),
            "duration_known": duration > 0,
        }
    return metrics


def find_task_by_source(owner_id: str, source: str) -> dict[str, Any] | None:
    """按原视频链接找该用户已有的任务(0.11.2 去重用)。

    扩展重复点同一个视频会建出一堆同名任务;导入前先查一下,已有就直接打开旧的。
    只认成功/进行中的,失败的允许重导。
    """
    if not owner_id or not source:
        return None
    key = platform_source_key(source)
    with connect() as conn:
        if key:
            row = conn.execute(
                """SELECT * FROM tasks WHERE owner_id=? AND source_key=?
                   AND status IN ('success','pending','processing') ORDER BY created_at DESC LIMIT 1""",
                (owner_id, key),
            ).fetchone()
        else:
            row = conn.execute(
                """SELECT * FROM tasks WHERE owner_id=? AND source=?
                   AND status IN ('success','pending','processing') ORDER BY created_at DESC LIMIT 1""",
                (owner_id, source),
            ).fetchone()
    return row_to_task(row) if row else None


def get_task(task_id: str, owner_id: str | None = None) -> dict[str, Any] | None:
    sql, params = "SELECT * FROM tasks WHERE id = ?", [task_id]
    if owner_id is not None:
        sql += " AND owner_id = ?"; params.append(owner_id)
    with connect() as conn:
        conn.execute("BEGIN")
        row = conn.execute(sql, params).fetchone()
        if not row:
            return None
        return _with_queue_metadata(row_to_task(row), _queue_metrics(conn))


def list_tasks(owner_id: str | None = None) -> list[dict[str, Any]]:
    sql, params = "SELECT * FROM tasks", []
    if owner_id is not None:
        sql += " WHERE owner_id = ?"; params.append(owner_id)
    sql += " ORDER BY created_at DESC"
    with connect() as conn:
        conn.execute("BEGIN")
        metrics = _queue_metrics(conn)
        return [_with_queue_metadata(row_to_task(row), metrics) for row in conn.execute(sql, params).fetchall()]


def list_task_summaries(owner_id: str | None = None) -> list[dict[str, Any]]:
    """Return owner-scoped task metadata for the library and status polling.

    Media references, transcripts, notes, translations and mind maps belong to the full task
    route. The list stays metadata-only so frequent polling never downloads private content.
    """
    # media_path 只用于在服务端算出 retryable,不会出现在返回值里(见下方 pop)。
    # 「媒体文件还在不在」只有服务端知道,前端自己判不出来,老前端正因此会显示
    # 一个点下去必得 409 的重试按钮。
    fields = """
      id,title,source_type,status,progress,stage,error,duration,language,
      title_revision,title_user_edited,content_revision,imported_transcript,created_at,updated_at,completed_at,
      queued_at,started_at,attempts,media_path
    """
    sql, params = f"SELECT {fields} FROM tasks", []
    if owner_id is not None:
        sql += " WHERE owner_id = ?"; params.append(owner_id)
    sql += " ORDER BY created_at DESC"
    with connect() as conn:
        conn.execute("BEGIN")
        metrics = _queue_metrics(conn)
        rows = conn.execute(sql, params).fetchall()
    tasks: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        item["title_revision"] = max(0, int(item.get("title_revision") or 0))
        item["title_user_edited"] = bool(item.get("title_user_edited"))
        item["imported_transcript"] = bool(item.get("imported_transcript"))
        item["content_revision"] = max(0, int(item.get("content_revision") or 0))
        reason = retry_block_reason(item) if item.get("status") == "failed" else "只有失败任务可以重试"
        item.pop("media_path", None)  # 媒体路径绝不进列表响应
        item["retryable"] = reason is None
        item["retry_block_reason"] = reason
        tasks.append(_with_queue_metadata(item, metrics))
    return tasks


# ---- 排队位次与预计完成时间 ----
#
# 「还要等多久」只能靠这台机器自己的历史来回答:同一个 Whisper 模型、同样的 2 核 CPU,
# 转录耗时与媒体时长的比值相当稳定。所以速度取最近若干次真实转录的中位数,
# 而不是写死一个常数。样本不足时给一个偏保守的默认值,宁可说慢也别说快。

_DEFAULT_REALTIME_FACTOR = float(os.getenv("TRANSCRIBE_DEFAULT_REALTIME_FACTOR", "1.0"))
_RATE_SAMPLE_SIZE = 20
# 时长还没解析出来的任务(刚贴的链接)按这个数估,免得整条队列的预计时间塌成 0。
_UNKNOWN_DURATION_SECONDS = 600.0


def _parse_iso(raw: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(raw)).astimezone(timezone.utc)
    except (TypeError, ValueError):
        return None


def _transcribe_workers() -> int:
    """转录槽数。worker.py 才是真正消费它的地方,这里只用来推算排队时间。

    每次现读环境变量而不是缓存成模块常量:测试会用 monkeypatch 改它。
    """
    try:
        return max(1, min(3, int(os.getenv("TRANSCRIBE_WORKERS", "1"))))
    except (TypeError, ValueError):
        return 1


def transcription_realtime_factor(conn: sqlite3.Connection | None = None) -> float:
    """最近成功任务的「转录耗时 ÷ 媒体时长」中位数。

    导入字幕的任务几乎瞬间完成,必须排除,否则会把速度估得快得离谱。
    """
    def _query(handle: sqlite3.Connection) -> list[float]:
        rows = handle.execute(
            """SELECT duration, started_at, finished_at FROM tasks
               WHERE status='success' AND imported_transcript=0 AND duration>0
                 AND started_at IS NOT NULL AND finished_at IS NOT NULL
               ORDER BY finished_at DESC LIMIT ?""",
            (_RATE_SAMPLE_SIZE,),
        ).fetchall()
        factors = []
        for row in rows:
            started, finished = _parse_iso(row["started_at"]), _parse_iso(row["finished_at"])
            if not started or not finished:
                continue
            elapsed = (finished - started).total_seconds()
            if elapsed > 0:
                factors.append(elapsed / float(row["duration"]))
        return factors

    samples = _query(conn) if conn is not None else _query_with_new_connection(_query)
    if not samples:
        return _DEFAULT_REALTIME_FACTOR
    samples.sort()
    return samples[len(samples) // 2]


def _query_with_new_connection(fn):
    with connect() as conn:
        return fn(conn)


def _remaining_seconds(row: sqlite3.Row, factor: float, now: datetime) -> float:
    """处理中任务还要多久。有真实进度就用进度外推,否则退回时长×速度。"""
    duration = float(row["duration"] or 0) or _UNKNOWN_DURATION_SECONDS
    budget = duration * factor
    started = _parse_iso(row["started_at"])
    elapsed = max(0.0, (now - started).total_seconds()) if started else 0.0
    progress = int(row["progress"] or 0)
    if progress > 5 and elapsed > 0:
        # 进度条本身不完全线性,但比什么都不用强;并且不允许它算出负数。
        return max(5.0, elapsed / progress * (100 - progress))
    return max(5.0, budget - elapsed)


def count_active_tasks(owner_id: str | None = None) -> int:
    """进行中(排队+处理)的任务数。传 owner_id 则只数这个人的。

    全局数用于「服务器还吃得下吗」,单人数用于「一个人不能占满全场」。
    """
    sql = """SELECT COUNT(*) FROM tasks t JOIN users u ON u.id=t.owner_id
             WHERE t.status IN ('pending','processing') AND u.status='approved'"""
    params: tuple[Any, ...] = ()
    if owner_id is not None:
        sql += " AND t.owner_id=?"
        params = (owner_id,)
    with connect() as conn:
        return int(conn.execute(sql, params).fetchone()[0])


def update_task(task_id: str, *, expected_owner_id: str | None = None,
                expected_content_revision: int | None = None,
                expected_summary_md: str | None = None,
                expected_mindmap_revision: int | None = None,
                expected_title_revision: int | None = None,
                **changes: Any) -> dict[str, Any] | None:
    allowed = {"title", "title_user_edited", "source", "source_key", "media_path", "status", "progress", "stage", "error", "duration", "language", "summary_md", "completed_at", "owner_id", "translation_visible"}
    mapped: dict[str, Any] = {}
    for key, value in changes.items():
        if key == "segments": mapped["segments_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "chapters": mapped["chapters_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "translations": mapped["translations_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "translation_lang": mapped["translation_lang"] = value
        elif key == "translation_generation": mapped["translation_generation"] = value
        elif key == "paragraphs": mapped["paragraphs_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "terms": mapped["terms_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "mindmap": mapped["mindmap_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "subtitle_origin":
            if value not in ("", "ai", "manual"):
                raise ValueError("Invalid subtitle origin")
            mapped[key] = value
        elif key == "asr_model": mapped[key] = validate_model(value)
        elif key == "asr_engine": mapped[key] = validate_engine(value)
        elif key == "asr_fallbacks": mapped[key] = json.dumps(validate_fallbacks(value))
        elif key in allowed: mapped[key] = value
        else: raise ValueError(f"Unsupported task field: {key}")
    if "source" in mapped and "source_key" not in mapped:
        mapped["source_key"] = platform_source_key(mapped["source"] or "")
    complete_if_missing = mapped.get("status") == "success" and "completed_at" not in mapped
    if mapped.get("status") != "success" and "status" in mapped and "completed_at" not in mapped:
        mapped["completed_at"] = None
    mapped["updated_at"] = now_iso()
    assignments = [f"{key} = ?" for key in mapped]
    values = list(mapped.values())
    # Do this in the same UPDATE as the content write.  A separate read/modify/write would let
    # a concurrent AI response observe the old revision and overwrite a newly edited transcript.
    if "segments_json" in mapped:
        assignments.append("content_revision = content_revision + 1")
    if "mindmap_json" in mapped:
        assignments.append("mindmap_revision = mindmap_revision + 1")
    if "title" in mapped:
        assignments.append("title_revision = title_revision + 1")
    if complete_if_missing:
        assignments.append("completed_at = COALESCE(completed_at, ?)")
        values.append(now_iso())
    where = "id = ?"
    where_values: tuple[Any, ...] = (task_id,)
    if expected_owner_id is not None:
        # The session can be revoked while a slow AI request is still running.  Make approval
        # part of the same atomic write instead of relying only on middleware checked minutes ago.
        where += " AND owner_id = ? AND EXISTS (SELECT 1 FROM users WHERE users.id=tasks.owner_id AND users.status='approved')"
        where_values += (expected_owner_id,)
    if expected_content_revision is not None:
        where += " AND content_revision = ?"
        where_values += (expected_content_revision,)
    if expected_summary_md is not None:
        where += " AND summary_md = ?"
        where_values += (expected_summary_md,)
    if expected_mindmap_revision is not None:
        where += " AND mindmap_revision = ?"
        where_values += (expected_mindmap_revision,)
    if expected_title_revision is not None:
        where += " AND title_revision = ?"
        where_values += (expected_title_revision,)
    with connect() as conn:
        cursor = conn.execute(f"UPDATE tasks SET {', '.join(assignments)} WHERE {where}", (*values, *where_values))
        if cursor.rowcount != 1:
            return None
        if "segments_json" in mapped:
            conn.execute("DELETE FROM summary_evidence_cache WHERE task_id=?", (task_id,))
    return get_task(task_id, owner_id=expected_owner_id)


# ---------------------------------------------------------------------------
# Long-video AI note jobs.  The job table stores only operational metadata;
# provider credentials stay in the web process memory for the lifetime of the
# request that started the background runner.  Intermediate evidence is scoped
# to the owning task and disappears through the task foreign-key cascade.
# ---------------------------------------------------------------------------

_SUMMARY_ACTIVE = {"queued", "running"}
_SUMMARY_PROMPT_VERSION = 1


def _summary_signature(value: str) -> str:
    return hashlib.sha256(str(value or "").encode("utf-8")).hexdigest()[:24]


def _public_summary_job(row: sqlite3.Row | dict[str, Any] | None) -> dict[str, Any] | None:
    if row is None:
        return None
    item = dict(row)
    return {
        "id": item["id"],
        "task_id": item["task_id"],
        "template": item.get("template") or "general",
        "content_revision": int(item.get("content_revision") or 0),
        "status": item.get("status") or "failed",
        "stage": item.get("stage") or "",
        "progress": max(0, min(100, int(item.get("progress") or 0))),
        "completed_steps": max(0, int(item.get("completed_steps") or 0)),
        "total_steps": max(1, int(item.get("total_steps") or 1)),
        "error": item.get("error") or "",
        "created_at": item.get("created_at"),
        "started_at": item.get("started_at"),
        "updated_at": item.get("updated_at"),
        "finished_at": item.get("finished_at"),
    }


def _expire_stale_summary_jobs(conn: sqlite3.Connection, owner_id: str | None = None) -> None:
    """Turn abandoned runners into a retryable terminal state.

    A running job owns a short renewable lease.  Queued jobs get a longer grace
    period because a busy in-process executor may not have claimed them yet.
    """
    now_dt = datetime.now(timezone.utc)
    now = now_dt.isoformat()
    queued_cutoff = (now_dt - timedelta(minutes=10)).isoformat()
    owner_sql = " AND owner_id=?" if owner_id is not None else ""
    owner_values: tuple[Any, ...] = (owner_id,) if owner_id is not None else ()
    conn.execute(
        f"""UPDATE summary_jobs SET status='failed', stage='后台生成已中断', progress=0,
               error='后台服务曾中断；已完成的分段分析仍保留，重新生成即可继续',
               runner_id=NULL, lease_until=NULL, finished_at=?, updated_at=?
            WHERE status='running' AND lease_until IS NOT NULL AND lease_until<=?{owner_sql}""",
        (now, now, now, *owner_values),
    )
    conn.execute(
        f"""UPDATE summary_jobs SET status='failed', stage='后台生成未启动', progress=0,
               error='后台任务未能启动；重新生成即可继续', finished_at=?, updated_at=?
            WHERE status='queued' AND created_at<=?{owner_sql}""",
        (now, now, queued_cutoff, *owner_values),
    )


def latest_summary_job(task_id: str, owner_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        _expire_stale_summary_jobs(conn, owner_id)
        row = conn.execute(
            "SELECT * FROM summary_jobs WHERE task_id=? AND owner_id=? ORDER BY created_at DESC LIMIT 1",
            (task_id, owner_id),
        ).fetchone()
    return _public_summary_job(row)


def reserve_summary_job(task_id: str, owner_id: str, *, template: str, content_revision: int,
                        expected_summary_md: str, total_steps: int,
                        active_limit: int = 1, global_limit: int = 10) -> tuple[dict[str, Any], bool]:
    """Create one background job or return the already-active job atomically."""
    now = now_iso()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        _expire_stale_summary_jobs(conn, owner_id)
        task = conn.execute(
            """SELECT t.* FROM tasks t JOIN users u ON u.id=t.owner_id
               WHERE t.id=? AND t.owner_id=? AND t.status='success' AND u.status='approved'""",
            (task_id, owner_id),
        ).fetchone()
        if task is None:
            conn.rollback()
            raise ValueError("任务不存在或当前不可生成")
        if int(task["content_revision"] or 0) != int(content_revision):
            conn.rollback()
            raise ValueError("字幕已变化，请刷新后重新生成")
        if _summary_signature(task["summary_md"] or "") != _summary_signature(expected_summary_md):
            conn.rollback()
            raise ValueError("笔记已变化，请刷新后重新生成")
        active = conn.execute(
            """SELECT * FROM summary_jobs WHERE task_id=? AND owner_id=?
               AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1""",
            (task_id, owner_id),
        ).fetchone()
        if active is not None:
            conn.commit()
            return _public_summary_job(active), False  # type: ignore[return-value]
        active_count = int(conn.execute(
            "SELECT COUNT(*) FROM summary_jobs WHERE owner_id=? AND status IN ('queued','running')",
            (owner_id,),
        ).fetchone()[0])
        if active_count >= max(1, int(active_limit)):
            conn.rollback()
            raise ValueError("已有一个长视频正在生成 AI 笔记，请等待完成后再开始新的任务")
        global_count = int(conn.execute(
            "SELECT COUNT(*) FROM summary_jobs WHERE status IN ('queued','running')"
        ).fetchone()[0])
        if global_count >= max(1, int(global_limit)):
            conn.rollback()
            raise ValueError("后台 AI 生成队列已满，请稍后再试")
        job_id = uuid.uuid4().hex
        conn.execute(
            """INSERT INTO summary_jobs(
                   id,task_id,owner_id,template,content_revision,expected_summary_signature,
                   status,stage,progress,completed_steps,total_steps,created_at,updated_at
               ) VALUES(?,?,?,?,?,?,'queued','等待后台生成',2,0,?,?,?)""",
            (
                job_id, task_id, owner_id, template, int(content_revision),
                _summary_signature(expected_summary_md), max(1, int(total_steps)), now, now,
            ),
        )
        conn.execute(
            """DELETE FROM summary_jobs WHERE task_id=? AND status IN ('success','failed') AND id NOT IN (
                   SELECT id FROM summary_jobs WHERE task_id=? AND status IN ('success','failed')
                   ORDER BY created_at DESC LIMIT 20
               )""",
            (task_id, task_id),
        )
        row = conn.execute("SELECT * FROM summary_jobs WHERE id=?", (job_id,)).fetchone()
        conn.commit()
    return _public_summary_job(row), True  # type: ignore[return-value]


def record_failed_summary_job(task_id: str, owner_id: str, *, error: str,
                              content_revision: int, template: str = "general") -> dict[str, Any] | None:
    """把「转录完自动写笔记时失败了」记成一条终态 job，让详情页说得出原因。

    转录 worker 出片时会顺手生成 AI 笔记（见 services/transcription._finalize_task）。
    这一步失败时字幕仍然成功交付，于是**任务本身没有任何失败痕迹**：详情页只看到
    summary_md 是空的，显示「还没有 AI 笔记」——听起来像是从没试过，用户不知道是
    共享 AI 配置有问题，也不知道重试有没有意义。

    这里复用前台后台生成用的同一张表和同一套前端判定（job.status=failed → 面板显示
    「这次生成没成功」+ 原因 + 重新生成）。只写终态，不占 queued/running 名额，
    因此不会挡住用户随后手动点「重新生成」。
    """
    now = now_iso()
    safe_error = " ".join(str(error or "AI 笔记生成失败").split())[:600]
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        exists = conn.execute(
            "SELECT 1 FROM tasks t JOIN users u ON u.id=t.owner_id WHERE t.id=? AND t.owner_id=?",
            (task_id, owner_id),
        ).fetchone()
        if exists is None:
            conn.rollback()
            return None
        active = conn.execute(
            """SELECT 1 FROM summary_jobs WHERE task_id=? AND owner_id=?
               AND status IN ('queued','running') LIMIT 1""",
            (task_id, owner_id),
        ).fetchone()
        if active is not None:
            # 用户已经自己发起了一次后台生成：那条单据才是当前真相，不要用旧失败盖掉它。
            conn.rollback()
            return None
        job_id = uuid.uuid4().hex
        conn.execute(
            """INSERT INTO summary_jobs(
                   id,task_id,owner_id,template,content_revision,expected_summary_signature,
                   status,stage,progress,completed_steps,total_steps,error,
                   created_at,started_at,updated_at,finished_at
               ) VALUES(?,?,?,?,?,?,'failed','转录完成后自动生成未成功',0,0,1,?,?,?,?,?)""",
            (
                job_id, task_id, owner_id, template, int(content_revision),
                _summary_signature(""), safe_error, now, now, now, now,
            ),
        )
        row = conn.execute("SELECT * FROM summary_jobs WHERE id=?", (job_id,)).fetchone()
        conn.commit()
    return _public_summary_job(row)


def claim_summary_job(job_id: str, runner_id: str, *, lease_seconds: int = 75) -> dict[str, Any] | None:
    now_dt = datetime.now(timezone.utc)
    now = now_dt.isoformat()
    lease = (now_dt + timedelta(seconds=max(15, int(lease_seconds)))).isoformat()
    with connect() as conn:
        cursor = conn.execute(
            """UPDATE summary_jobs SET status='running', stage='准备转录内容', progress=3,
                   runner_id=?, lease_until=?, started_at=COALESCE(started_at,?), updated_at=?
               WHERE id=? AND status='queued'
                 AND EXISTS (SELECT 1 FROM users u WHERE u.id=summary_jobs.owner_id AND u.status='approved')""",
            (runner_id, lease, now, now, job_id),
        )
        if cursor.rowcount != 1:
            return None
        row = conn.execute("SELECT * FROM summary_jobs WHERE id=?", (job_id,)).fetchone()
    return dict(row) if row else None


def heartbeat_summary_job(job_id: str, runner_id: str, *, lease_seconds: int = 75) -> bool:
    now_dt = datetime.now(timezone.utc)
    now = now_dt.isoformat()
    lease = (now_dt + timedelta(seconds=max(15, int(lease_seconds)))).isoformat()
    with connect() as conn:
        cursor = conn.execute(
            """UPDATE summary_jobs SET lease_until=?, updated_at=?
               WHERE id=? AND status='running' AND runner_id=?
                 AND EXISTS (SELECT 1 FROM users u WHERE u.id=summary_jobs.owner_id AND u.status='approved')""",
            (lease, now, job_id, runner_id),
        )
    return cursor.rowcount == 1


def update_summary_job_progress(job_id: str, runner_id: str, *, stage: str,
                                completed_steps: int, total_steps: int,
                                lease_seconds: int = 75) -> bool:
    total = max(1, int(total_steps))
    completed = max(0, min(total, int(completed_steps)))
    progress = min(96, 5 + int(90 * completed / total))
    now_dt = datetime.now(timezone.utc)
    now = now_dt.isoformat()
    lease = (now_dt + timedelta(seconds=max(15, int(lease_seconds)))).isoformat()
    with connect() as conn:
        cursor = conn.execute(
            """UPDATE summary_jobs SET stage=?, progress=?, completed_steps=?, total_steps=?,
                   lease_until=?, updated_at=?
               WHERE id=? AND status='running' AND runner_id=?
                 AND EXISTS (SELECT 1 FROM users u WHERE u.id=summary_jobs.owner_id AND u.status='approved')""",
            (str(stage)[:160], progress, completed, total, lease, now, job_id, runner_id),
        )
    return cursor.rowcount == 1


def fail_summary_job(job_id: str, runner_id: str, error: str) -> bool:
    now = now_iso()
    safe_error = " ".join(str(error or "AI 笔记生成失败").split())[:600]
    with connect() as conn:
        cursor = conn.execute(
            """UPDATE summary_jobs SET status='failed', stage='生成未完成', progress=0,
                   error=?, runner_id=NULL, lease_until=NULL, finished_at=?, updated_at=?
               WHERE id=? AND status='running' AND runner_id=?""",
            (safe_error, now, now, job_id, runner_id),
        )
    return cursor.rowcount == 1


def complete_summary_job(job_id: str, runner_id: str, *, summary_md: str,
                         chapters: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Atomically publish a job only if its transcript and original note are unchanged."""
    now = now_iso()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            """SELECT j.*,t.summary_md,u.status AS owner_status
               FROM summary_jobs j JOIN tasks t ON t.id=j.task_id
               JOIN users u ON u.id=j.owner_id
               WHERE j.id=? AND j.status='running' AND j.runner_id=?
                 AND t.id=j.task_id AND t.owner_id=j.owner_id""",
            (job_id, runner_id),
        ).fetchone()
        if (
            row is None or row["owner_status"] != "approved"
            or _summary_signature(row["summary_md"] or "") != row["expected_summary_signature"]
        ):
            conn.rollback()
            return None
        cursor = conn.execute(
            """UPDATE tasks SET summary_md=?, chapters_json=?, mindmap_json='{}',
                   mindmap_revision=mindmap_revision+1, updated_at=?
               WHERE id=? AND owner_id=? AND status='success' AND content_revision=?
                 AND EXISTS (SELECT 1 FROM users u WHERE u.id=tasks.owner_id AND u.status='approved')""",
            (
                summary_md, json.dumps(chapters, ensure_ascii=False), now,
                row["task_id"], row["owner_id"], int(row["content_revision"] or 0),
            ),
        )
        if cursor.rowcount != 1:
            conn.rollback()
            return None
        conn.execute(
            """UPDATE summary_jobs SET status='success', stage='AI 笔记已完成', progress=100,
                   completed_steps=total_steps, error=NULL, runner_id=NULL, lease_until=NULL,
                   finished_at=?, updated_at=? WHERE id=?""",
            (now, now, job_id),
        )
        conn.commit()
    return get_task(row["task_id"], owner_id=row["owner_id"])


def get_summary_evidence(task_id: str, owner_id: str, *, content_revision: int,
                         template: str, chunk_index: int, chunk_total: int,
                         chunk_signature: str) -> str | None:
    with connect() as conn:
        row = conn.execute(
            """SELECT c.evidence FROM summary_evidence_cache c JOIN tasks t ON t.id=c.task_id
               JOIN users u ON u.id=c.owner_id
               WHERE c.task_id=? AND c.owner_id=? AND c.content_revision=? AND c.template=?
                 AND c.prompt_version=? AND c.chunk_index=? AND c.chunk_total=?
                 AND c.chunk_signature=? AND t.content_revision=c.content_revision
                 AND t.owner_id=c.owner_id AND u.status='approved'""",
            (
                task_id, owner_id, int(content_revision), template, _SUMMARY_PROMPT_VERSION,
                int(chunk_index), int(chunk_total), chunk_signature,
            ),
        ).fetchone()
    return str(row["evidence"]) if row else None


def save_summary_evidence(task_id: str, owner_id: str, *, content_revision: int,
                          template: str, chunk_index: int, chunk_total: int,
                          chunk_signature: str, evidence: str) -> bool:
    now = now_iso()
    with connect() as conn:
        valid = conn.execute(
            """SELECT 1 FROM tasks t JOIN users u ON u.id=t.owner_id
               WHERE t.id=? AND t.owner_id=? AND t.content_revision=? AND u.status='approved'""",
            (task_id, owner_id, int(content_revision)),
        ).fetchone()
        if not valid:
            return False
        conn.execute(
            """INSERT INTO summary_evidence_cache(
                   task_id,owner_id,content_revision,template,prompt_version,chunk_index,
                   chunk_total,chunk_signature,evidence,created_at,updated_at
               ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(task_id,content_revision,template,prompt_version,chunk_index)
               DO UPDATE SET chunk_total=excluded.chunk_total,
                   chunk_signature=excluded.chunk_signature,evidence=excluded.evidence,
                   updated_at=excluded.updated_at""",
            (
                task_id, owner_id, int(content_revision), template, _SUMMARY_PROMPT_VERSION,
                int(chunk_index), int(chunk_total), chunk_signature, str(evidence), now, now,
            ),
        )
    return True


def reserve_translation_generation(task_id: str, translation_lang: str, translation_generation: str, *,
                                   begin_translation: bool,
                                   expected_owner_id: str | None = None,
                                   expected_content_revision: int | None = None) -> bool:
    """Reserve one whole multi-batch translation run before any slow AI call."""
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            """SELECT t.translations_json, t.translation_lang, t.translation_generation,
                      t.content_revision, t.owner_id, u.status AS owner_status
               FROM tasks t JOIN users u ON u.id=t.owner_id WHERE t.id=?""",
            (task_id,),
        ).fetchone()
        if row is None or (expected_owner_id is not None and row["owner_id"] != expected_owner_id):
            conn.rollback()
            return False
        if expected_owner_id is not None and row["owner_status"] != "approved":
            conn.rollback()
            return False
        if expected_content_revision is not None and int(row["content_revision"] or 0) != expected_content_revision:
            conn.rollback()
            return False
        if not begin_translation:
            matches = (
                row["translation_lang"] == translation_lang
                and row["translation_generation"] == translation_generation
            )
            if not matches:
                conn.rollback()
                return False
            conn.commit()
            return True
        translations_json = row["translations_json"] if row["translation_lang"] == translation_lang else "[]"
        where = "id=?"
        values: list[Any] = [
            translations_json, translation_lang, translation_generation, now_iso(), task_id,
        ]
        if expected_content_revision is not None:
            where += " AND content_revision=?"
            values.append(expected_content_revision)
        cursor = conn.execute(
            f"""UPDATE tasks SET translations_json=?, translation_lang=?,
                   translation_generation=?, updated_at=? WHERE {where}""",
            values,
        )
        if cursor.rowcount != 1:
            conn.rollback()
            return False
        conn.commit()
    return True


def merge_translations(task_id: str, start: int, texts: list[str], translation_lang: str,
                       translation_generation: str,
                       expected_owner_id: str | None = None,
                       expected_content_revision: int | None = None) -> dict[str, Any] | None:
    """Merge one batch only while the task still reserves this target-language cache."""
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            """SELECT t.segments_json, t.translations_json, t.translation_lang, t.translation_generation,
                      t.content_revision, t.owner_id, u.status AS owner_status
               FROM tasks t JOIN users u ON u.id=t.owner_id WHERE t.id=?""",
            (task_id,),
        ).fetchone()
        if row is None or (expected_owner_id is not None and row["owner_id"] != expected_owner_id):
            conn.rollback()
            return None
        if expected_owner_id is not None and row["owner_status"] != "approved":
            conn.rollback()
            return None
        if expected_content_revision is not None and int(row["content_revision"] or 0) != expected_content_revision:
            conn.rollback()
            return None
        total = len(json.loads(row["segments_json"] or "[]"))
        # The endpoint reserves translation_lang before calling AI.  A mismatch means a newer
        # request selected another language while this batch was running; never switch it back.
        if row["translation_lang"] != translation_lang or row["translation_generation"] != translation_generation:
            conn.rollback()
            return None
        merged = json.loads(row["translations_json"] or "[]")
        if len(merged) < total:
            merged.extend([""] * (total - len(merged)))
        merged = merged[:total]
        for offset, text in enumerate(texts):
            if 0 <= start + offset < total:
                merged[start + offset] = text
        where = "id=? AND translation_lang=? AND translation_generation=?"
        values: list[Any] = [
            json.dumps(merged, ensure_ascii=False), translation_lang, now_iso(),
            task_id, translation_lang, translation_generation,
        ]
        if expected_content_revision is not None:
            where += " AND content_revision=?"
            values.append(expected_content_revision)
        cursor = conn.execute(f"UPDATE tasks SET translations_json=?, translation_lang=?, updated_at=? WHERE {where}", values)
        if cursor.rowcount != 1:
            conn.rollback()
            return None
        conn.commit()
    return get_task(task_id, owner_id=expected_owner_id)


def update_claim(task_id: str, worker_id: str, *, expected_content_revision: int | None = None,
                 **changes: Any) -> bool:
    """Update a processing task only while the caller still owns its lease.

    ``expected_content_revision`` is used for results calculated from transcript text.  Lease
    ownership alone prevents a preempted worker from writing, but it cannot prove that the
    transcript the worker read is still the transcript stored in its own active task.
    """
    allowed = {"title", "source", "media_path", "progress", "stage", "error", "duration", "language", "summary_md"}
    mapped: dict[str, Any] = {}
    for key, value in changes.items():
        if key == "segments": mapped["segments_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "chapters": mapped["chapters_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "paragraphs": mapped["paragraphs_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "terms": mapped["terms_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "subtitle_origin":
            if value not in ("", "ai", "manual"):
                raise ValueError("Invalid subtitle origin")
            mapped[key] = value
        elif key == "asr_model": mapped[key] = validate_model(value)
        elif key == "asr_engine": mapped[key] = validate_engine(value)
        elif key == "asr_fallbacks": mapped[key] = json.dumps(validate_fallbacks(value))
        elif key in allowed: mapped[key] = value
        else: raise ValueError(f"Unsupported claimed task field: {key}")
    if not mapped:
        return True
    mapped["updated_at"] = now_iso()
    assignment_parts: list[str] = []
    assignment_values: list[Any] = []
    for key, value in mapped.items():
        if key == "title":
            assignment_parts.append("title = CASE WHEN title_user_edited=0 THEN ? ELSE title END")
        else:
            assignment_parts.append(f"{key} = ?")
        assignment_values.append(value)
    assignments = ", ".join(assignment_parts)
    if "title" in mapped:
        assignments += ", title_revision = title_revision + CASE WHEN title_user_edited=0 THEN 1 ELSE 0 END"
    if "segments_json" in mapped:
        assignments += ", content_revision = content_revision + 1"
        # A fresh worker transcript replaces the source for every derivative.  This is normally
        # already true after requeueing, but keeping the invariant here protects direct worker
        # writes and future worker paths as well.
        assignments += ", translations_json = '[]', translation_lang = NULL, translation_generation = NULL, translation_visible = 0, paragraphs_json = '[]', terms_json = '[]'"
        assignments += ", summary_md = '', chapters_json = '[]', mindmap_json = '{}', mindmap_revision = mindmap_revision + 1"
    where = """id=? AND status='processing' AND worker_id=?
               AND EXISTS (SELECT 1 FROM users WHERE users.id=tasks.owner_id AND users.status='approved')"""
    where_values: tuple[Any, ...] = (task_id, worker_id)
    if expected_content_revision is not None:
        where += " AND content_revision=?"
        where_values += (expected_content_revision,)
    with connect() as conn:
        cursor = conn.execute(
            f"UPDATE tasks SET {assignments} WHERE {where}",
            (*assignment_values, *where_values),
        )
        if cursor.rowcount == 1 and "segments_json" in mapped:
            conn.execute("DELETE FROM summary_evidence_cache WHERE task_id=?", (task_id,))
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


def queue_task(task_id: str, *, expected_owner_id: str | None = None,
               expected_status: str | None = None,
               expected_content_revision: int | None = None) -> dict[str, Any] | None:
    """Put an existing task into the durable FIFO queue.

    重排队意味着将重新转录:一并清空所有依赖旧字幕的派生结果，避免新字幕和旧摘要、
    章节、思维导图或译文混在同一任务中。
    清 segments 还有一层作用:worker 用「认领时已带 segments」判定这是导入任务(粘贴/bookmarklet),
    不清的话重试普通任务会被误判成导入而跳过转录。
    """
    now = now_iso()
    where = "id=?"
    where_values: list[Any] = [task_id]
    if expected_owner_id is not None:
        where += " AND owner_id=?"
        where_values.append(expected_owner_id)
    if expected_status is not None:
        where += " AND status=?"
        where_values.append(expected_status)
    if expected_content_revision is not None:
        where += " AND content_revision=?"
        where_values.append(expected_content_revision)
    # A request may have passed middleware before an administrator disables the account.  Keep
    # that stale request from changing the queue after its authority has been revoked.
    where += " AND EXISTS (SELECT 1 FROM users WHERE users.id=tasks.owner_id AND users.status='approved')"
    with connect() as conn:
        cursor = conn.execute(
            f"""UPDATE tasks SET status='pending', progress=0, error=NULL, attempts=0, queued_at=?,
               stage='排队等待处理',
               started_at=NULL, worker_id=NULL, lease_until=NULL, heartbeat=NULL,
               finished_at=NULL, completed_at=NULL, asr_engine='', asr_model='', asr_fallbacks='[]', segments_json='[]', translations_json='[]', translation_lang=NULL,
               translation_generation=NULL,
               translation_visible=0, paragraphs_json='[]', terms_json='[]', summary_md='', chapters_json='[]', mindmap_json='{{}}',
               mindmap_revision=mindmap_revision+1,
               content_revision=content_revision+1, updated_at=?
               WHERE {where}""",
            (now, now, *where_values),
        )
        if cursor.rowcount != 1:
            return None
        conn.execute("DELETE FROM summary_evidence_cache WHERE task_id=?", (task_id,))
    return get_task(task_id, owner_id=expected_owner_id)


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
        # Disabling an account intentionally revokes its active worker lease.  That interruption
        # is not a media failure and must not consume the final retry.  Keep the task paused in
        # pending; claim_next_task will ignore it until the owner is approved again.
        paused = conn.execute(
            """UPDATE tasks SET status='pending', progress=0, worker_id=NULL, lease_until=NULL,
               heartbeat=NULL, stage='排队等待处理', queued_at=COALESCE(queued_at, ?),
               attempts=MAX(0, attempts-1), error=NULL,
               asr_engine='', asr_model='', asr_fallbacks='[]',
               segments_json=CASE WHEN imported_transcript=1 THEN segments_json ELSE '[]' END,
               translations_json='[]', translation_lang=NULL, translation_generation=NULL,
               translation_visible=0, paragraphs_json='[]', terms_json='[]', summary_md='', chapters_json='[]',
               mindmap_json='{}', mindmap_revision=mindmap_revision+1, completed_at=NULL,
               content_revision=content_revision+1, updated_at=?
               WHERE status='processing' AND lease_until IS NOT NULL AND lease_until < ?
                 AND NOT EXISTS (
                   SELECT 1 FROM users WHERE users.id=tasks.owner_id AND users.status='approved'
                 )""",
            (current, current, current),
        )
        conn.execute(
            """UPDATE tasks SET status='failed',
               error='转录多次失败(疑似媒体导致转录进程中断),已达重试上限并停止',
               stage='处理失败',
               worker_id=NULL, lease_until=NULL, heartbeat=NULL, finished_at=?,
               completed_at=NULL, progress=0, updated_at=?
               WHERE status='processing' AND lease_until IS NOT NULL AND lease_until < ?
                 AND attempts >= ?
                 AND EXISTS (
                   SELECT 1 FROM users WHERE users.id=tasks.owner_id AND users.status='approved'
                 )""",
            (current, current, current, max_attempts),
        )
        cursor = conn.execute(
            """UPDATE tasks SET status='pending', progress=0, error=NULL, worker_id=NULL, lease_until=NULL,
               heartbeat=NULL, stage='排队等待处理', queued_at=COALESCE(queued_at, ?),
               asr_engine='', asr_model='', asr_fallbacks='[]',
               segments_json=CASE WHEN imported_transcript=1 THEN segments_json ELSE '[]' END,
               translations_json='[]', translation_lang=NULL, translation_generation=NULL, translation_visible=0, paragraphs_json='[]', terms_json='[]',
               summary_md='', chapters_json='[]', mindmap_json='{}', mindmap_revision=mindmap_revision+1, completed_at=NULL,
               content_revision=content_revision+1, updated_at=?
               WHERE status='processing' AND lease_until IS NOT NULL AND lease_until < ?
                 AND attempts < ?
                 AND EXISTS (
                   SELECT 1 FROM users WHERE users.id=tasks.owner_id AND users.status='approved'
                 )""",
            (current, current, current, max_attempts),
        )
    return paused.rowcount + cursor.rowcount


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
            """SELECT t.id FROM tasks t JOIN users u ON u.id=t.owner_id
               WHERE t.status='pending' AND u.status='approved'
               ORDER BY COALESCE(t.queued_at, t.created_at), t.created_at, t.id LIMIT 1"""
        ).fetchone()
        if row is None:
            conn.commit()
            return None
        cursor = conn.execute(
            """UPDATE tasks SET status='processing', progress=MAX(progress, 1),
               stage='开始处理',
               started_at=COALESCE(started_at, ?), attempts=attempts+1,
               worker_id=?, lease_until=?, heartbeat=?, updated_at=?
               WHERE id=? AND status='pending'
                 AND EXISTS (SELECT 1 FROM users WHERE users.id=tasks.owner_id AND users.status='approved')""",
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
               WHERE id=? AND status='processing' AND worker_id=?
                 AND EXISTS (SELECT 1 FROM users WHERE users.id=tasks.owner_id AND users.status='approved')""",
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
               stage=CASE WHEN ?='success' THEN '完成' ELSE '处理失败' END,
               worker_id=NULL, lease_until=NULL, heartbeat=NULL, finished_at=?,
               completed_at=CASE WHEN ?='success' THEN ? ELSE NULL END, updated_at=?
               WHERE id=? AND status='processing' AND worker_id=?
                 AND EXISTS (SELECT 1 FROM users WHERE users.id=tasks.owner_id AND users.status='approved')""",
            (status, error, status, status, now, status, now, now, task_id, worker_id),
        )
    return cursor.rowcount == 1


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


def _artifact_bytes(item: dict[str, Any]) -> int:
    total = 0
    for path in _task_artifacts(item):
        try:
            if path.is_file():
                total += path.stat().st_size
        except OSError:
            continue
    return total


def _retention_anchor(item: dict[str, Any]) -> datetime | None:
    raw = item.get("completed_at") if item.get("status") == "success" else item.get("finished_at") or item.get("updated_at")
    raw = raw or item.get("created_at")
    try:
        return datetime.fromisoformat(str(raw)).astimezone(timezone.utc)
    except (TypeError, ValueError):
        return None


def delete_task(task_id: str, *, expected_owner_id: str | None = None) -> dict[str, Any] | None:
    item = get_task(task_id, owner_id=expected_owner_id)
    if not item: return None
    for path in _task_artifacts(item): path.unlink(missing_ok=True)
    with connect() as conn:
        sql, params = "DELETE FROM tasks WHERE id = ?", [task_id]
        if expected_owner_id is not None:
            sql += " AND owner_id = ?"
            params.append(expected_owner_id)
        conn.execute(sql, params)
    return item


def cleanup_expired_tasks(now: datetime, *, owner_id: str | None = None) -> dict[str, Any]:
    """Delete complete terminal tasks after each owner's selected 7/14-day window."""
    current = now.astimezone(timezone.utc)
    sql = """SELECT t.*,u.retention_days FROM tasks t JOIN users u ON u.id=t.owner_id
             WHERE t.status IN ('success','failed')"""
    params: list[Any] = []
    if owner_id is not None:
        sql += " AND t.owner_id=?"
        params.append(owner_id)
    sql += " ORDER BY COALESCE(t.completed_at,t.finished_at,t.updated_at,t.created_at),t.id"
    with connect() as conn:
        candidates = [dict(row) for row in conn.execute(sql, params).fetchall()]

    deleted: list[str] = []
    failed: dict[str, str] = {}
    freed_bytes = 0
    for item in candidates:
        anchor = _retention_anchor(item)
        retention_days = int(item.get("retention_days") or 7)
        if anchor is None or anchor > current - timedelta(days=retention_days):
            continue
        size = _artifact_bytes(item)
        try:
            if delete_task(item["id"], expected_owner_id=item["owner_id"]):
                deleted.append(item["id"])
                freed_bytes += size
        except OSError as exc:
            failed[item["id"]] = str(exc)
    if owner_id is None:
        heartbeat_cutoff = current - timedelta(days=14)
        with connect() as conn:
            conn.execute("DELETE FROM worker_heartbeats WHERE heartbeat < ?", (heartbeat_cutoff.isoformat(),))
    return {"deleted": deleted, "failed": failed, "freed_bytes": freed_bytes}


def delete_finished_tasks(owner_id: str) -> dict[str, Any]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM tasks WHERE owner_id=? AND status IN ('success','failed') ORDER BY created_at",
            (owner_id,),
        ).fetchall()
    deleted: list[str] = []
    failed: dict[str, str] = {}
    freed_bytes = 0
    for row in rows:
        item = row_to_task(row)
        size = _artifact_bytes(item)
        try:
            if delete_task(item["id"], expected_owner_id=owner_id):
                deleted.append(item["id"])
                freed_bytes += size
        except OSError as exc:
            failed[item["id"]] = str(exc)
    return {"deleted": deleted, "failed": failed, "freed_bytes": freed_bytes}


# Text columns counted as the logical footprint of a task.  Shared by the per-account summary
# and the owner console so both report the same number for the same account.
_LOGICAL_TEXT_FIELDS = (
    "title", "source", "stage", "error", "language", "segments_json", "chapters_json",
    "translations_json", "paragraphs_json", "terms_json", "mindmap_json", "summary_md",
)


def user_storage_summary(owner_id: str, *, now: datetime | None = None) -> dict[str, Any]:
    current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    user = get_user(owner_id)
    if not user:
        raise ValueError("用户不存在")
    retention_days = int(user.get("retention_days") or 7)
    with connect() as conn:
        rows = [dict(row) for row in conn.execute("SELECT * FROM tasks WHERE owner_id=?", (owner_id,)).fetchall()]
        chat_bytes = int(conn.execute(
            """SELECT COALESCE(SUM(
                   length(CAST(m.content AS BLOB)) + length(CAST(m.citations_json AS BLOB))
                   + length(CAST(m.followups_json AS BLOB)) + 160
               ),0) FROM chat_messages m JOIN chat_threads t ON t.id=m.thread_id WHERE t.owner_id=?""",
            (owner_id,),
        ).fetchone()[0])
        summary_cache_bytes = int(conn.execute(
            """SELECT COALESCE(SUM(length(CAST(evidence AS BLOB)) + 192),0)
               FROM summary_evidence_cache WHERE owner_id=?""",
            (owner_id,),
        ).fetchone()[0])

    logical_bytes = chat_bytes + summary_cache_bytes
    file_bytes = 0
    active_count = 0
    finished_count = 0
    expired_count = 0
    next_expiry: datetime | None = None
    for row in rows:
        logical_bytes += 512 + sum(len(str(row.get(field) or "").encode("utf-8")) for field in _LOGICAL_TEXT_FIELDS)
        file_bytes += _artifact_bytes(row)
        if row.get("status") in {"pending", "processing"}:
            active_count += 1
            continue
        if row.get("status") not in {"success", "failed"}:
            continue
        finished_count += 1
        anchor = _retention_anchor(row)
        if anchor is None:
            continue
        expires = anchor + timedelta(days=retention_days)
        if expires <= current:
            expired_count += 1
        elif next_expiry is None or expires < next_expiry:
            next_expiry = expires
    return {
        "retention_days": retention_days,
        "task_count": len(rows),
        "active_count": active_count,
        "finished_count": finished_count,
        "expired_count": expired_count,
        "file_bytes": file_bytes,
        "data_bytes": logical_bytes,
        "total_bytes": file_bytes + logical_bytes,
        "next_expiry_at": next_expiry.isoformat() if next_expiry else None,
    }


# ---------------------------------------------------------------------------
# Owner console.  Everything below returns metadata only: counts, bytes and
# timestamps.  Titles, sources, transcripts, notes and chat content must never
# leave these helpers, so the account isolation the product promises still holds
# when the site owner is looking at somebody else's account.
# ---------------------------------------------------------------------------

_REGISTRATION_KEY = "registration"
_DEFAULT_MAX_USERS = 20
_AUDIT_RETENTION_DAYS = 90


def registration_settings() -> dict[str, Any]:
    """Public sign-up switch and seat cap.  Defaults keep the pre-0.23 behaviour."""
    raw = get_setting(_REGISTRATION_KEY)
    if raw:
        try:
            data = json.loads(raw)
        except (ValueError, json.JSONDecodeError):
            data = {}
    else:
        data = {}
    try:
        max_users = int(data.get("max_users", _DEFAULT_MAX_USERS))
    except (TypeError, ValueError):
        max_users = _DEFAULT_MAX_USERS
    return {
        "open": bool(data.get("open", True)),
        "max_users": min(200, max(1, max_users)),
    }


def set_registration_settings(*, open_registration: bool, max_users: int) -> dict[str, Any]:
    try:
        seats = int(max_users)
    except (TypeError, ValueError) as exc:
        raise ValueError("名额必须是整数") from exc
    if seats < 1 or seats > 200:
        raise ValueError("名额只能设置为 1 到 200")
    with connect() as conn:
        existing = int(conn.execute("SELECT COUNT(*) FROM users").fetchone()[0])
    if seats < existing:
        raise ValueError(f"名额不能小于当前已有账号数（{existing}）")
    set_setting(_REGISTRATION_KEY, json.dumps(
        {"open": bool(open_registration), "max_users": seats}, ensure_ascii=False,
    ))
    return registration_settings()


def admin_user_metrics(now: datetime | None = None) -> dict[str, dict[str, Any]]:
    """Per-account usage keyed by user id, built from a single scan of the tasks table.

    Byte accounting reuses the exact formula of :func:`user_storage_summary` so the number a
    站长 sees for an account matches what that account sees in「数据与空间」.
    """
    current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    with connect() as conn:
        retention = {
            row["id"]: int(row["retention_days"] or 7)
            for row in conn.execute("SELECT id, retention_days FROM users").fetchall()
        }
        rows = [dict(row) for row in conn.execute("SELECT * FROM tasks").fetchall()]
        chat_rows = conn.execute(
            """SELECT t.owner_id AS owner_id, COALESCE(SUM(
                   length(CAST(m.content AS BLOB)) + length(CAST(m.citations_json AS BLOB))
                   + length(CAST(m.followups_json AS BLOB)) + 160
               ),0) AS bytes
               FROM chat_messages m JOIN chat_threads t ON t.id=m.thread_id
               GROUP BY t.owner_id""",
        ).fetchall()
        summary_cache_rows = conn.execute(
            """SELECT owner_id, COALESCE(SUM(length(CAST(evidence AS BLOB)) + 192),0) AS bytes
               FROM summary_evidence_cache GROUP BY owner_id""",
        ).fetchall()

    metrics: dict[str, dict[str, Any]] = {
        user_id: {
            "task_count": 0, "active_count": 0, "finished_count": 0, "expired_count": 0,
            "file_bytes": 0, "data_bytes": 0, "total_bytes": 0,
            "next_expiry_at": None, "last_active_at": None,
        }
        for user_id in retention
    }
    for row in chat_rows:
        entry = metrics.get(row["owner_id"])
        if entry:
            entry["data_bytes"] += int(row["bytes"] or 0)
    for row in summary_cache_rows:
        entry = metrics.get(row["owner_id"])
        if entry:
            entry["data_bytes"] += int(row["bytes"] or 0)

    next_expiry: dict[str, datetime] = {}
    for row in rows:
        entry = metrics.get(row.get("owner_id"))
        if entry is None:
            continue
        entry["task_count"] += 1
        entry["data_bytes"] += 512 + sum(
            len(str(row.get(field) or "").encode("utf-8")) for field in _LOGICAL_TEXT_FIELDS
        )
        entry["file_bytes"] += _artifact_bytes(row)
        stamp = row.get("updated_at") or row.get("created_at")
        if stamp and (entry["last_active_at"] is None or str(stamp) > str(entry["last_active_at"])):
            entry["last_active_at"] = stamp
        status = row.get("status")
        if status in {"pending", "processing"}:
            entry["active_count"] += 1
            continue
        if status not in {"success", "failed"}:
            continue
        entry["finished_count"] += 1
        anchor = _retention_anchor(row)
        if anchor is None:
            continue
        expires = anchor + timedelta(days=retention.get(row["owner_id"], 7))
        if expires <= current:
            entry["expired_count"] += 1
        else:
            owner = row["owner_id"]
            if owner not in next_expiry or expires < next_expiry[owner]:
                next_expiry[owner] = expires

    for user_id, entry in metrics.items():
        entry["total_bytes"] = entry["file_bytes"] + entry["data_bytes"]
        if user_id in next_expiry:
            entry["next_expiry_at"] = next_expiry[user_id].isoformat()
    return metrics


def platform_failure_counts() -> dict[str, int]:
    """Failed-task counts per source type.  Counts only — no titles, sources or errors."""
    with connect() as conn:
        return {
            str(row["source_type"]): int(row["failures"])
            for row in conn.execute(
                "SELECT source_type, COUNT(*) AS failures FROM tasks WHERE status='failed' GROUP BY source_type"
            ).fetchall()
        }


def account_totals() -> dict[str, int]:
    """User counts per status plus the queue picture, for the owner overview."""
    with connect() as conn:
        by_status = {
            str(row["status"]): int(row["total"])
            for row in conn.execute("SELECT status, COUNT(*) AS total FROM users GROUP BY status").fetchall()
        }
        by_task_status = {
            str(row["status"]): int(row["total"])
            for row in conn.execute("SELECT status, COUNT(*) AS total FROM tasks GROUP BY status").fetchall()
        }
    return {
        "users_total": sum(by_status.values()),
        "users_pending": by_status.get("pending", 0),
        "users_approved": by_status.get("approved", 0),
        "users_rejected": by_status.get("rejected", 0),
        "users_disabled": by_status.get("disabled", 0),
        "tasks_total": sum(by_task_status.values()),
        "tasks_pending": by_task_status.get("pending", 0),
        "tasks_processing": by_task_status.get("processing", 0),
        "tasks_success": by_task_status.get("success", 0),
        "tasks_failed": by_task_status.get("failed", 0),
    }


def append_audit(*, actor_id: str | None, actor_email: str, action: str,
                 target_id: str | None = None, target_email: str | None = None,
                 detail: str = "") -> None:
    """Record one owner action.

    ``detail`` is written verbatim, so callers must never pass a temporary password, an AI
    key or an import token.  Keep it to a short human-readable summary.
    """
    with connect() as conn:
        conn.execute(
            """INSERT INTO admin_audit_log(id,actor_id,actor_email,action,target_id,target_email,detail,created_at)
               VALUES(?,?,?,?,?,?,?,?)""",
            (uuid.uuid4().hex, actor_id, actor_email[:254], action[:64],
             target_id, (target_email or "")[:254] or None, str(detail)[:500], now_iso()),
        )


def list_audit(limit: int = 100) -> list[dict[str, Any]]:
    bounded = min(500, max(1, int(limit)))
    with connect() as conn:
        return [dict(row) for row in conn.execute(
            "SELECT * FROM admin_audit_log ORDER BY created_at DESC, id DESC LIMIT ?", (bounded,),
        ).fetchall()]


def cleanup_expired_audit(now: datetime | None = None) -> int:
    current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    cutoff = (current - timedelta(days=_AUDIT_RETENTION_DAYS)).isoformat()
    with connect() as conn:
        return int(conn.execute("DELETE FROM admin_audit_log WHERE created_at < ?", (cutoff,)).rowcount or 0)


def sweep_orphan_uploads(min_age_seconds: float = 600) -> list[str]:
    """清 UPLOAD_DIR 中因 worker 被强杀(SIGKILL/OOM)残留的孤儿文件。
    零存储任务(B站/YouTube/抖音)的临时音频/分片靠 process_task 的 finally 删除,进程被信号杀掉时
    可能删不掉；常规终态任务清理未必覆盖这些文件，因此还需要按任务状态扫孤儿。
    只清:任务已不存在,或(终态 success/failed 且无 media_path)的 {id}.* / {id}-*.part 条目;
    放过进行中(pending/processing)、正常上传(media_path 指向该文件)与太新(可能正在下载)的条目。"""
    import shutil
    import time
    removed: list[str] = []
    if not UPLOAD_DIR.exists():
        return removed
    now_ts = time.time()
    for entry in UPLOAD_DIR.iterdir():
        try:
            if now_ts - entry.stat().st_mtime < min_age_seconds:
                continue
        except OSError:
            continue
        task_id = entry.name.split(".", 1)[0].split("-", 1)[0]
        if not task_id:
            continue
        task = get_task(task_id)
        orphan = task is None or (task.get("status") in {"success", "failed"} and not task.get("media_path"))
        if not orphan:
            continue
        try:
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
            removed.append(entry.name)
        except OSError:
            continue
    return removed


# ---- 字幕导入令牌(0.9.1):bookmarklet 从 youtube.com 跨站 POST 时,SameSite=Lax 的登录
#      cookie 不会被带上,所以用一枚独立的、可吊销的令牌鉴权。库里只存 SHA-256,明文只在生成时回显一次。 ----

_IMPORT_TOKENS_KEY = "import_tokens"


def _import_tokens() -> dict[str, str]:
    try:
        data = json.loads(get_setting(_IMPORT_TOKENS_KEY) or "{}")
        return data if isinstance(data, dict) else {}
    except (TypeError, ValueError):
        return {}


def create_import_token(user_id: str) -> str:
    """为该用户签发新导入令牌(每人一枚,旧的自动失效),返回明文。"""
    if not user_id:
        raise ValueError("user_id is required")
    token = secrets.token_urlsafe(32)
    tokens = {h: uid for h, uid in _import_tokens().items() if uid != user_id}
    tokens[hashlib.sha256(token.encode()).hexdigest()] = user_id
    set_setting(_IMPORT_TOKENS_KEY, json.dumps(tokens, ensure_ascii=False))
    return token


def user_id_for_import_token(token: str) -> str | None:
    if not token:
        return None
    return _import_tokens().get(hashlib.sha256(token.encode()).hexdigest())


def has_import_token(user_id: str) -> bool:
    return any(uid == user_id for uid in _import_tokens().values())


def clear_import_token(user_id: str) -> None:
    tokens = {h: uid for h, uid in _import_tokens().items() if uid != user_id}
    set_setting(_IMPORT_TOKENS_KEY, json.dumps(tokens, ensure_ascii=False))


# ---- MCP 令牌(0.26.0):用户把自己的 VT 接进 AI 工具用。与导入令牌分开签发、分开吊销;
#      库里只存 SHA-256,明文只在创建时回显一次;删除账号时随外键级联删除。 ----

class McpTokenLimitError(Exception):
    """该用户的有效 MCP 令牌已达上限。"""


_MCP_PUBLIC_FIELDS = "id,name,prefix,created_at,last_used_at"
_MCP_TOUCH_SECONDS = 60


def _mcp_token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_mcp_token(user_id: str, name: str, *, limit: int, prefix: str) -> tuple[str, dict[str, Any]]:
    """签发一枚新令牌并返回 (明文, 公开字段)。数量检查与写入在同一个写事务里,并发也超不了上限。"""
    if not user_id:
        raise ValueError("user_id is required")
    token = prefix + secrets.token_urlsafe(32)
    item = {"id": uuid.uuid4().hex, "name": name, "prefix": token[:12],
            "created_at": now_iso(), "last_used_at": None}
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        count = conn.execute("SELECT COUNT(*) FROM mcp_tokens WHERE user_id=?", (user_id,)).fetchone()[0]
        if count >= limit:
            raise McpTokenLimitError(f"at most {limit} MCP tokens per user")
        conn.execute(
            "INSERT INTO mcp_tokens(id,user_id,name,token_hash,prefix,created_at) VALUES(?,?,?,?,?,?)",
            (item["id"], user_id, name, _mcp_token_hash(token), item["prefix"], item["created_at"]),
        )
    return token, item


def list_mcp_tokens(user_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            f"SELECT {_MCP_PUBLIC_FIELDS} FROM mcp_tokens WHERE user_id=? ORDER BY created_at, id", (user_id,)
        ).fetchall()
    return [dict(row) for row in rows]


def delete_mcp_token(user_id: str, token_id: str) -> dict[str, Any] | None:
    """只删自己的令牌;别人的 id 一律当作不存在。返回被删令牌的公开字段。"""
    with connect() as conn:
        row = conn.execute(
            f"SELECT {_MCP_PUBLIC_FIELDS} FROM mcp_tokens WHERE id=? AND user_id=?", (token_id, user_id)
        ).fetchone()
        if not row:
            return None
        conn.execute("DELETE FROM mcp_tokens WHERE id=? AND user_id=?", (token_id, user_id))
    return dict(row)


def resolve_mcp_token(token: str) -> tuple[str, str] | None:
    """明文令牌 → (user_id, token_id);查不到返回 None。"""
    if not token:
        return None
    with connect() as conn:
        row = conn.execute(
            "SELECT user_id,id FROM mcp_tokens WHERE token_hash=?", (_mcp_token_hash(token),)
        ).fetchone()
    return (row["user_id"], row["id"]) if row else None


def touch_mcp_token(token_id: str, now: datetime | None = None) -> None:
    """记录最近使用时间;60 秒内只写一次,AI 工具连续调用不会每次都写库。"""
    moment = now or datetime.now(timezone.utc)
    threshold = (moment - timedelta(seconds=_MCP_TOUCH_SECONDS)).isoformat()
    with connect() as conn:
        conn.execute(
            "UPDATE mcp_tokens SET last_used_at=? WHERE id=? AND (last_used_at IS NULL OR last_used_at < ?)",
            (moment.isoformat(), token_id, threshold),
        )


def list_task_digests(owner_id: str, limit: int) -> list[dict[str, Any]]:
    """最近任务的元数据(不含转录、笔记正文),给 MCP `list_videos` 用。"""
    with connect() as conn:
        rows = conn.execute(
            """SELECT id,title,source_type,status,progress,stage,duration,created_at,
                      (summary_md != '') AS has_notes
               FROM tasks WHERE owner_id=? ORDER BY created_at DESC LIMIT ?""",
            (owner_id, max(1, int(limit))),
        ).fetchall()
    items = [dict(row) for row in rows]
    for item in items:
        item["has_notes"] = bool(item["has_notes"])
    return items


# ---- 邀请码:站长发一条链接,朋友点开注册即可直接使用,不需要站长在场批准。
#      与导入令牌同样只存 SHA-256,明文只在创建那一次回显。
#      读写都走调用方传入的连接,因为核销必须和建号在同一个事务里(见 create_user)。 ----

_INVITES_KEY = "invites"
_INVITE_MAX_USES = 50
_INVITE_MAX_TTL_DAYS = 90
# 不存在、已过期、已用满一律用同一句话,不让调用方区分出「这个码曾经存在」。
_INVITE_REJECTED = "邀请码无效或已失效"


def _read_invites(conn: sqlite3.Connection) -> dict[str, Any]:
    row = conn.execute("SELECT value FROM settings WHERE key=?", (_INVITES_KEY,)).fetchone()
    if not row:
        return {}
    try:
        data = json.loads(row["value"])
        return data if isinstance(data, dict) else {}
    except (TypeError, ValueError):
        return {}


def _write_invites(conn: sqlite3.Connection, invites: dict[str, Any]) -> None:
    conn.execute(
        "INSERT INTO settings(key, value, updated_at) VALUES(?,?,?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
        (_INVITES_KEY, json.dumps(invites, ensure_ascii=False), now_iso()),
    )


def _invite_view(record: dict[str, Any], now: str) -> dict[str, Any]:
    """对外展示用的一条记录。绝不包含哈希或明文码。"""
    used = record.get("used") or []
    expires_at = record.get("expires_at")
    max_uses = int(record.get("max_uses", 1))
    if len(used) >= max_uses:
        state = "used_up"
    elif expires_at and expires_at <= now:
        state = "expired"
    else:
        state = "active"
    return {
        "id": record.get("id", ""),
        "label": record.get("label", ""),
        "created_at": record.get("created_at", ""),
        "expires_at": expires_at,
        "max_uses": max_uses,
        "used_count": len(used),
        "used": used,
        "state": state,
    }


def create_invite(label: str = "", max_uses: int = 1, ttl_days: int | None = 7,
                  created_by: str = "") -> tuple[str, dict[str, Any]]:
    """签发一枚邀请码,返回 (明文码, 展示记录)。明文只有这一次机会拿到。"""
    try:
        uses = int(max_uses)
    except (TypeError, ValueError) as exc:
        raise ValueError("使用次数必须是整数") from exc
    if not 1 <= uses <= _INVITE_MAX_USES:
        raise ValueError(f"使用次数只能是 1 到 {_INVITE_MAX_USES}")

    expires_at = None
    if ttl_days is not None:
        try:
            days = int(ttl_days)
        except (TypeError, ValueError) as exc:
            raise ValueError("有效期必须是整数天数") from exc
        if not 1 <= days <= _INVITE_MAX_TTL_DAYS:
            raise ValueError(f"有效期只能是 1 到 {_INVITE_MAX_TTL_DAYS} 天")
        expires_at = (datetime.now(timezone.utc) + timedelta(days=days)).isoformat()

    code = secrets.token_urlsafe(12)
    record = {
        "id": uuid.uuid4().hex[:12],
        "label": (label or "").strip()[:60],
        "created_at": now_iso(),
        "created_by": created_by,
        "expires_at": expires_at,
        "max_uses": uses,
        "used": [],
    }
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        invites = _read_invites(conn)
        invites[hashlib.sha256(code.encode()).hexdigest()] = record
        _write_invites(conn, invites)
    return code, _invite_view(record, now_iso())


def list_invites() -> list[dict[str, Any]]:
    now = now_iso()
    with connect() as conn:
        invites = _read_invites(conn)
    rows = [_invite_view(record, now) for record in invites.values()]
    rows.sort(key=lambda row: row["created_at"], reverse=True)
    return rows


def revoke_invite(invite_id: str) -> bool:
    """撤销后立即失效,包括已经发出去但还没被使用的链接。"""
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        invites = _read_invites(conn)
        digest = next((h for h, r in invites.items() if r.get("id") == invite_id), None)
        if digest is None:
            return False
        del invites[digest]
        _write_invites(conn, invites)
    return True


def peek_invite(code: str) -> dict[str, Any] | None:
    """只读校验,不核销。供落地页预览,无效一律返回 None。"""
    if not code or not code.strip():
        return None
    with connect() as conn:
        invites = _read_invites(conn)
    record = invites.get(hashlib.sha256(code.strip().encode()).hexdigest())
    if not record:
        return None
    view = _invite_view(record, now_iso())
    return view if view["state"] == "active" else None


def _consume_invite(conn: sqlite3.Connection, code: str, email: str) -> dict[str, Any]:
    """核销一次使用。**必须在调用方已开启的事务内执行**,否则与建号之间会有竞态。"""
    if not code or not code.strip():
        raise ValueError(_INVITE_REJECTED)
    invites = _read_invites(conn)
    digest = hashlib.sha256(code.strip().encode()).hexdigest()
    record = invites.get(digest)
    if not record:
        raise ValueError(_INVITE_REJECTED)
    used = list(record.get("used") or [])
    if len(used) >= int(record.get("max_uses", 1)):
        raise ValueError(_INVITE_REJECTED)
    expires_at = record.get("expires_at")
    if expires_at and expires_at <= now_iso():
        raise ValueError(_INVITE_REJECTED)
    used.append({"email": email, "at": now_iso()})
    record["used"] = used
    invites[digest] = record
    _write_invites(conn, invites)
    return record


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
    """Decrypt shared AI credentials; migrate legacy plaintext only after encryption succeeds."""
    from videotranscriber.infrastructure.secrets import decrypt, encrypt

    raw = get_setting(_SHARED_AI_KEY)
    if not raw:
        return None
    try:
        data = json.loads(raw)
        if not isinstance(data, dict):
            return None
        base_url = str(data.get("base_url") or "").strip()
        model = str(data.get("model") or "").strip()
        if "key_ciphertext" in data:
            key = decrypt(data["key_ciphertext"]) if isinstance(data["key_ciphertext"], str) else None
        else:
            key = data.get("key")
            key = key.strip() if isinstance(key, str) else None
            if key:
                encrypted = json.dumps({"key_ciphertext": encrypt(key), "base_url": base_url, "model": model}, ensure_ascii=False)
                # Another writer may save/delete while the legacy credential is encrypted.
                # Do not restore the old settings over that newer value.
                with connect() as conn:
                    conn.execute("UPDATE settings SET value=?, updated_at=? WHERE key=? AND value=?",
                                 (encrypted, now_iso(), _SHARED_AI_KEY, raw))
                    conn.commit()
        if not key:
            return None
        return {"key": key, "base_url": base_url, "model": model}
    except (ValueError, TypeError, OSError, sqlite3.Error):
        return None


def set_shared_ai_config(key: str, base_url: str, model: str) -> None:
    """New writes contain ciphertext only; blank input keeps the decrypted existing key."""
    from videotranscriber.infrastructure.secrets import encrypt

    key = (key or "").strip()
    if not key:
        existing = get_shared_ai_config()
        key = existing["key"] if existing else ""
    if not key:
        raise ValueError("首次设置共享 AI 必须提供 API Key")
    set_setting(_SHARED_AI_KEY, json.dumps(
        {"key_ciphertext": encrypt(key), "base_url": (base_url or "").strip(), "model": (model or "").strip()},
        ensure_ascii=False,
    ))


def clear_shared_ai_config() -> None:
    delete_setting(_SHARED_AI_KEY)


_EXTENSION_DOWNLOAD_KEY = "extension_download"
_EXTENSION_LABEL_MAX = 40
_EXTENSION_VERSION_MAX = 24
_EXTENSION_URL_MAX = 2000


def _clean_extension_url(raw: str) -> str:
    """校验站长填的扩展下载地址。

    这个值会原样变成工作台上的一个 href。填错了（或被填进 `javascript:`）不会
    有任何报错，只会静默变成一个注入点，所以**写入时就挡掉**，而不是指望每个
    读它的地方各自小心。只接受 http(s)，且必须带主机名。
    """
    url = (raw or "").strip()
    if not url:
        raise ValueError("请填写下载地址")
    if len(url) > _EXTENSION_URL_MAX:
        raise ValueError("下载地址太长了")
    parts = urlsplit(url)
    if parts.scheme not in {"http", "https"}:
        raise ValueError("下载地址必须以 http:// 或 https:// 开头")
    if not parts.netloc:
        raise ValueError("下载地址缺少域名")
    return url


def extension_download_settings() -> dict[str, str] | None:
    """站长配的扩展下载地址（网盘分享链接）。没配返回 None。

    读的时候再校验一次 URL：设置表是长期存在的，历史数据、手工改库、旧版本
    写进来的值都可能不合格，而这个值的去向是页面上的 href。
    """
    raw = get_setting(_EXTENSION_DOWNLOAD_KEY)
    if not raw:
        return None
    try:
        data = json.loads(raw)
    except (ValueError, json.JSONDecodeError):
        return None
    try:
        url = _clean_extension_url(data.get("url") or "")
    except ValueError:
        return None
    return {
        "url": url,
        "label": (data.get("label") or "").strip()[:_EXTENSION_LABEL_MAX] or "下载扩展包",
        "version": (data.get("version") or "").strip()[:_EXTENSION_VERSION_MAX],
        "note": (data.get("note") or "").strip()[:200],
    }


def set_extension_download_settings(*, url: str, label: str = "", version: str = "",
                                    note: str = "") -> dict[str, str]:
    set_setting(_EXTENSION_DOWNLOAD_KEY, json.dumps(
        {
            "url": _clean_extension_url(url),
            "label": (label or "").strip()[:_EXTENSION_LABEL_MAX],
            "version": (version or "").strip()[:_EXTENSION_VERSION_MAX],
            "note": (note or "").strip()[:200],
        },
        ensure_ascii=False,
    ))
    settings = extension_download_settings()
    assert settings is not None  # 刚写进去的值一定读得回来
    return settings


def clear_extension_download_settings() -> None:
    delete_setting(_EXTENSION_DOWNLOAD_KEY)


def asr_notice_events(owner_id: str, read_at: str) -> tuple[list[dict], int]:
    """Return bounded provenance history and an uncapped unread count."""
    condition = "owner_id = ? AND asr_fallbacks != '[]' AND finished_at IS NOT NULL"
    # Both values originate from UTC ISO timestamps. Normalize the optional fractional
    # component, then compare text: SQLite's date functions round away microseconds.
    read_at = datetime.fromisoformat(read_at).astimezone(timezone.utc).isoformat(timespec="microseconds")
    finished_timestamp = """CASE WHEN instr(finished_at, '.') = 0
        THEN replace(finished_at, '+00:00', '.000000+00:00') ELSE finished_at END"""
    with connect() as conn:
        rows = conn.execute(
            f"""SELECT id AS task_id, title,
                       finished_at, asr_engine AS engine, asr_model AS model, asr_fallbacks
                FROM tasks WHERE {condition} ORDER BY finished_at DESC, id DESC LIMIT 20""",
            (owner_id,),
        ).fetchall()
        unread = conn.execute(
            f"SELECT COUNT(*) FROM tasks WHERE {condition} AND ({finished_timestamp}) > ?",
            (owner_id, read_at),
        ).fetchone()[0]
    events = []
    for row in rows:
        item = dict(row)
        item['engine'] = validate_engine(item['engine'], legacy=True)
        item['fallbacks'] = validate_fallbacks(json.loads(item.pop('asr_fallbacks')), legacy=True)
        events.append(item)
    return events, unread


def list_user_model_configs(user_id: str) -> list[dict]:
    with connect() as conn:
        return [dict(row) for row in conn.execute('SELECT * FROM user_model_configs WHERE user_id=?', (user_id,))]


def save_user_model_config(user_id: str, slot: str, config: dict) -> None:
    with connect() as conn:
        conn.execute('''INSERT INTO user_model_configs
            (user_id, slot, provider, base_url, model, key_ciphertext, key_hint, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, slot) DO UPDATE SET provider=excluded.provider,
            base_url=excluded.base_url, model=excluded.model, key_ciphertext=excluded.key_ciphertext,
            key_hint=excluded.key_hint, updated_at=excluded.updated_at''',
            (user_id, slot, config['provider'], config['base_url'], config['model'],
             config['key_ciphertext'], config['key_hint'], now_iso()))


def delete_user_model_config(user_id: str, slot: str) -> None:
    with connect() as conn:
        conn.execute('DELETE FROM user_model_configs WHERE user_id=? AND slot=?', (user_id, slot))
