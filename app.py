from __future__ import annotations

import hashlib
import os
import re
import shutil
import threading
import time
import urllib.parse
import uuid
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

import auth
from media_limits import (
    MAX_MEDIA_BYTES, MIN_FREE_BYTES, MediaLimitError, ensure_disk_capacity,
    validate_media_size,
)
from media_pipeline import PipelineError, validate_media, validate_public_url
from platform_urls import PlatformURLError, classify_platform_url, extract_platform_url, platform_source_key
from summary_exports import AIServiceError, ai_connectivity_test, answer_question, build_obsidian_note, classify_notes_summary, export_content, generate_notes, local_notes, normalize_target_lang, notes_workload, semantic_paragraphs, translate_segments
from storage import (
    DATA_DIR, DB_PATH, EXPORT_DIR, ROOT, UPLOAD_DIR, account_totals, admin_user_metrics, append_audit,
    append_chat_turn, capabilities, cleanup_expired_audit,
    cleanup_expired_chat_threads, cleanup_expired_tasks, clear_import_token, clear_shared_ai_config,
    create_chat_thread, create_import_token, create_invite, create_task, delete_chat_thread, delete_finished_tasks, delete_task,
    claim_summary_job, complete_summary_job, delete_task_chat_threads, delete_user, ensure_admin,
    fail_summary_job, find_task_by_source, get_chat_thread, get_shared_ai_config, get_summary_evidence,
    get_task, get_user, has_import_token, heartbeat_summary_job, init_db, latest_summary_job,
    list_audit, list_chat_messages, list_chat_threads, list_invites, list_task_summaries, list_tasks,
    list_users, merge_translations, peek_invite, platform_failure_counts, registration_settings,
    reserve_summary_job, reserve_translation_generation, revoke_invite, revoke_user_sessions, save_summary_evidence,
    set_registration_settings, set_shared_ai_config,
    set_user_retention_days, sweep_orphan_uploads, update_task, update_user_status,
    update_summary_job_progress, user_id_for_import_token, user_storage_summary, worker_activity,
)
from transcript_import import TranscriptImportError, normalize_segments, parse_transcript_text

VERSION = "0.25.5"
STATIC_DIR = ROOT / "static"
CLEANUP_INTERVAL_SECONDS = max(1.0, float(os.getenv("VIDEO_TRANSCRIBER_CLEANUP_INTERVAL_SECONDS", "3600")))
QUEUE_LIMIT = max(1, int(os.getenv("VIDEO_TRANSCRIBER_QUEUE_LIMIT", "10")))
# 全局上限管「服务器吃不吃得下」,每人上限管「一个人不能占满全场」。
# 2 核机器 TRANSCRIBE_WORKERS=1,同时只转 1 个;没有这道闸,一个人连传 10 个
# 就能让其他人全部排在他后面。
TRANSCRIBE_ACTIVE_LIMIT_PER_USER = max(1, min(QUEUE_LIMIT, int(
    os.getenv("TRANSCRIBE_ACTIVE_LIMIT_PER_USER", "3"))))
# 转录槽数。worker.py 是唯一真正消费它的地方,Web 侧只用来算排队位次和健康检查的期望值。
# 用函数而不是模块常量:健康检查要能反映运维改完 .env 后的真实期望,测试也要能 monkeypatch。
def _expected_workers() -> int:
    try:
        return max(1, min(3, int(os.getenv("TRANSCRIBE_WORKERS", "1"))))
    except (TypeError, ValueError):
        return 1
WORKER_HEALTH_MAX_AGE_SECONDS = max(1.0, float(os.getenv("TRANSCRIBE_WORKER_HEALTH_MAX_AGE_SECONDS", "90")))
SUMMARY_WORKERS = max(1, min(3, int(os.getenv("SUMMARY_WORKERS", "1"))))
SUMMARY_ACTIVE_LIMIT_PER_USER = max(1, min(3, int(os.getenv("SUMMARY_ACTIVE_LIMIT_PER_USER", "1"))))
SUMMARY_QUEUE_LIMIT = max(SUMMARY_WORKERS, min(50, int(os.getenv("SUMMARY_QUEUE_LIMIT", "10"))))
SUMMARY_TEMPLATES = {"general", "meeting", "study"}
AUTH_COOKIE = "vt_session"
_AUTH_EXEMPT = {
    "/api/health", "/api/login", "/api/register", "/login", "/favicon.ico",
    "/api/tasks/url", "/api/tasks/lookup", "/api/tasks/status", "/api/tasks/transcript-import",
    "/api/tasks/douyin-audio-import", "/api/tasks/xiaoe-audio-import",
}
_rate_lock = threading.Lock()
_rate_attempts: dict[str, deque[float]] = defaultdict(deque)
_cleanup_stop = threading.Event()
_cleanup_lock = threading.Lock()
_cleanup_thread: threading.Thread | None = None
_summary_executor = ThreadPoolExecutor(max_workers=SUMMARY_WORKERS, thread_name_prefix="summary")
_summary_runner_id = f"web-{os.getpid()}-{uuid.uuid4().hex[:8]}"

app = FastAPI(title="Video Transcriber", version=VERSION)


class URLTaskInput(BaseModel):
    url: str
    language: str = "auto"


class TranscriptImportInput(BaseModel):
    """外部字幕导入。二选一:segments(bookmarklet)优先,否则解析 text(粘贴)。"""
    model_config = ConfigDict(extra="forbid")
    url: str = ""
    title: str = ""
    text: str = ""
    segments: list = Field(default_factory=list)
    language: str = "auto"


class DouyinAudioImportInput(BaseModel):
    """Browser-captured Douyin metadata. The signed audio URL is never persisted."""
    model_config = ConfigDict(extra="forbid")
    source_url: str = Field(min_length=1, max_length=2048)
    video_id: str = Field(min_length=8, max_length=32)
    title: str = Field(default="", max_length=500)
    duration: float = Field(gt=0)
    # Length/domain validation happens in douyin_browser_source so validation responses never
    # echo a signed URL back as Pydantic's rejected input value.
    audio_url: str = Field(min_length=1)
    language: str = Field(default="auto", max_length=32)


class XiaoeAudioImportInput(BaseModel):
    """Browser-captured 小鹅通 metadata. The signed MP3 URL is never persisted."""
    model_config = ConfigDict(extra="forbid")
    source_url: str = Field(min_length=1, max_length=2048)
    video_id: str = Field(min_length=8, max_length=82)
    title: str = Field(default="", max_length=500)
    duration: float = Field(gt=0)
    audio_url: str = Field(min_length=1)
    language: str = Field(default="auto", max_length=32)


class StorageSettingsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    retention_days: int


class StorageCleanupInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: str


class TaskStatusInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class TaskTitleUpdateInput(BaseModel):
    """Rename one owned task without changing its transcript or derived content."""

    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=500)
    expected_title_revision: int = Field(ge=0)


class LoginInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str
    password: str


class RegisterInput(LoginInput):
    # 空串 = 走原来的「申请 → 站长批准」通道;非空则尝试邀请码快速通道。
    invite: str = Field(default="", max_length=128)


class PasswordChangeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: str
    new_password: str


class UserStatusInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str


def _trusts_proxy() -> bool:
    return os.getenv("VIDEO_TRANSCRIBER_TRUSTED_PROXY", "").strip().lower() in {"1", "true", "yes", "on"}


def _client_ip(request: Request) -> str:
    """The address rate limiting counts against.

    Behind a reverse proxy every request arrives from the proxy itself, so counting
    ``request.client.host`` would put the whole internet in one bucket.  ``X-Forwarded-For`` is
    only trusted when the deployment explicitly declares a proxy sits in front, because any
    client can forge that header when the app is reachable directly.  We take the last hop —
    the address the trusted proxy itself observed — rather than the client-controlled head.
    """
    if _trusts_proxy():
        forwarded = request.headers.get("x-forwarded-for", "")
        hops = [hop.strip() for hop in forwarded.split(",") if hop.strip()]
        if hops:
            return hops[-1]
    return request.client.host if request.client else "unknown"


def _limited(request: Request, action: str, limit: int = 8, window: int = 300) -> bool:
    key = f"{action}:{_client_ip(request)}"
    now = time.monotonic()
    with _rate_lock:
        bucket = _rate_attempts[key]
        while bucket and bucket[0] <= now - window:
            bucket.popleft()
        if len(bucket) >= limit:
            return True
        bucket.append(now)
    return False


def _cookie_secure(request: Request) -> bool:
    # 显式配了就听配置;没配则按请求协议自动判定——http(本机/未上 HTTPS 的部署)不加 Secure,
    # 否则浏览器会丢弃会话 cookie 导致登录后立刻掉线(Safari 本机、明文部署都会中招)。
    override = os.getenv("VIDEO_TRANSCRIBER_COOKIE_SECURE")
    if override is not None:
        return override.lower() not in {"0", "false", "no"}
    proto = (request.headers.get("x-forwarded-proto", "").split(",")[0].strip() or request.url.scheme)
    return proto == "https"


def _task_id_from_path(path: str) -> str | None:
    parts = [part for part in path.split("/") if part]
    if len(parts) >= 2 and parts[0] == "tasks":
        return parts[1]
    if len(parts) >= 3 and parts[:2] == ["api", "tasks"] and parts[2] not in {
        "upload", "url", "demo", "transcript-import", "douyin-audio-import", "xiaoe-audio-import",
    }:
        return parts[2]
    return None


def _public_user(user: dict) -> dict:
    return {key: user.get(key) for key in ("id", "email", "role", "status", "must_change_password", "retention_days", "created_at", "approved_at")}


@app.middleware("http")
async def auth_middleware(request: Request, call_next):
    path = request.url.path
    if (path in _AUTH_EXEMPT or path.startswith("/static/") or path.startswith("/api/panel/")
            or path.startswith("/api/invite/")
            or path == "/api/tasks/xiaoe-audio-import"):
        return await call_next(request)
    user = auth.user_for_token(request.cookies.get(AUTH_COOKIE, ""))
    if not user:
        if path.startswith("/api/"):
            return JSONResponse({"detail": "需要登录"}, status_code=401)
        return RedirectResponse(f"/login?next={urllib.parse.quote(path)}", status_code=302)
    request.state.user = user
    if user["status"] != "approved":
        return JSONResponse({"detail": "账号尚未获准使用"}, status_code=403)
    if user["must_change_password"] and path not in {"/api/me", "/api/logout", "/api/change-password"}:
        if path.startswith("/api/"):
            return JSONResponse({"detail": "必须先修改临时密码"}, status_code=403)
        next_path = urllib.parse.quote(path)
        return RedirectResponse(f"/login?mode=change&next={next_path}", status_code=302)
    if path.startswith("/api/admin/") and user["role"] != "admin":
        return JSONResponse({"detail": "需要管理员权限"}, status_code=403)
    # The console shell itself must be gated too.  Without this a非 admin could open /admin
    # and see an empty scaffold whose every request then fails with 403.
    if path == "/admin" and user["role"] != "admin":
        return RedirectResponse("/", status_code=302)
    task_id = _task_id_from_path(path)
    if task_id and not get_task(task_id, owner_id=user["id"]):
        if path.startswith("/api/"):
            return JSONResponse({"detail": "任务不存在"}, status_code=404)
        return RedirectResponse("/", status_code=302)
    return await call_next(request)


@app.post("/api/login")
def login(payload: LoginInput, request: Request, response: Response) -> dict:
    if _limited(request, "login"):
        raise HTTPException(429, "尝试过于频繁，请稍后重试")
    user = auth.verify_login(payload.email, payload.password)
    if not user:
        raise HTTPException(401, "邮箱或密码不正确，或账号尚未获准使用")
    token = auth.create_session(user["id"])
    response.set_cookie(AUTH_COOKIE, token, max_age=auth.SESSION_DAYS * 86400, httponly=True, secure=_cookie_secure(request), samesite="lax", path="/")
    return {"ok": True, "user": _public_user(user)}


@app.post("/api/register", status_code=201)
def register(payload: RegisterInput, request: Request, response: Response) -> dict:
    if _limited(request, "register", limit=5, window=3600):
        raise HTTPException(429, "尝试过于频繁，请稍后重试")
    invite = payload.invite.strip()
    try:
        user = auth.register(payload.email, payload.password, invite_code=invite or None)
    except ValueError as exc:
        # 邮箱已注册:匿名化为“已提交”防止枚举;其余(密码太短/邮箱格式/名额已满/邀请码无效)一律如实报 400。
        if "无法完成注册" not in str(exc):
            raise HTTPException(400, str(exc)) from exc
        return {"ok": True, "detail": "注册申请已提交，请等待管理员审核"}

    if user["status"] != "approved":
        return {"ok": True, "detail": "注册申请已提交，请等待管理员审核"}

    # 邀请码通道:密码刚刚由本人设定并校验过,直接建会话,省掉再登录一次。
    token = auth.create_session(user["id"])
    response.set_cookie(AUTH_COOKIE, token, max_age=auth.SESSION_DAYS * 86400, httponly=True,
                        secure=_cookie_secure(request), samesite="lax", path="/")
    return {"ok": True, "detail": "账号已开通，正在进入工作台", "redirect": "/", "user": user}


@app.get("/api/invite/{code}")
def invite_preview(code: str, request: Request) -> dict:
    """落地页预览。只回「能不能用」和站长写的备注,不泄露任何其它信息。

    这个接口无需登录,天然可被拿来枚举邀请码,所以必须限流;
    无效与不存在返回完全相同的结果。
    """
    if _limited(request, "invite", limit=10, window=300):
        raise HTTPException(429, "尝试过于频繁，请稍后重试")
    invite = peek_invite(code)
    if not invite:
        return {"valid": False}
    return {"valid": True, "label": invite["label"]}


@app.post("/api/logout", status_code=204)
def logout(request: Request, response: Response) -> Response:
    auth.logout(request.cookies.get(AUTH_COOKIE, ""))
    response.delete_cookie(AUTH_COOKIE, path="/")
    response.status_code = 204
    return response


@app.get("/api/me")
def me(request: Request) -> dict:
    return _public_user(request.state.user)


@app.post("/api/change-password")
def change_password(payload: PasswordChangeInput, request: Request, response: Response) -> dict:
    try:
        auth.change_password(request.state.user["id"], payload.current_password, payload.new_password)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    token = auth.create_session(request.state.user["id"])
    response.set_cookie(AUTH_COOKIE, token, max_age=auth.SESSION_DAYS * 86400, httponly=True, secure=_cookie_secure(request), samesite="lax", path="/")
    return {"ok": True}


def _worker_health() -> dict:
    """Worker heartbeat evidence plus the expectation it is judged against.

    ``/api/health`` and the owner console must agree on both the freshness window and the
    verdict, so the two of them read this one helper instead of each deriving their own.
    """
    expected_workers = _expected_workers()
    activity = worker_activity(WORKER_HEALTH_MAX_AGE_SECONDS)
    activity["expected_workers"] = expected_workers
    activity["ok"] = activity["active_workers"] >= expected_workers
    return activity


def _admin_actor(request: Request) -> dict:
    return request.state.user


def _audit(request: Request, action: str, *, target: dict | None = None, detail: str = "") -> None:
    """Record one owner action.  Never pass secrets in ``detail``."""
    actor = _admin_actor(request)
    append_audit(
        actor_id=actor["id"], actor_email=actor.get("email") or "", action=action,
        target_id=(target or {}).get("id"), target_email=(target or {}).get("email"), detail=detail,
    )


@app.get("/api/admin/users")
def admin_users() -> list[dict]:
    """Accounts plus per-account usage.  Metadata only: no task titles, sources or content."""
    metrics = admin_user_metrics()
    result = []
    for user in list_users():
        item = _public_user(user)
        item["usage"] = metrics.get(user["id"], {
            "task_count": 0, "active_count": 0, "finished_count": 0, "expired_count": 0,
            "file_bytes": 0, "data_bytes": 0, "total_bytes": 0,
            "next_expiry_at": None, "last_active_at": None,
        })
        result.append(item)
    return result


@app.get("/api/admin/overview")
def admin_overview() -> dict:
    """Server-wide capacity and queue picture for the owner console."""
    usage = shutil.disk_usage(DATA_DIR)
    totals = account_totals()
    registration = registration_settings()
    return {
        "version": VERSION,
        "queue": {
            "active": totals["tasks_pending"] + totals["tasks_processing"],
            "limit": QUEUE_LIMIT,
            "per_user_limit": TRANSCRIBE_ACTIVE_LIMIT_PER_USER,
            "pending": totals["tasks_pending"],
            "processing": totals["tasks_processing"],
        },
        "worker": _worker_health(),
        "disk": {
            "free_bytes": usage.free,
            "total_bytes": usage.total,
            "min_free_bytes": MIN_FREE_BYTES,
            "below_threshold": usage.free < MIN_FREE_BYTES,
        },
        "accounts": totals,
        "registration": registration,
        "seats_left": max(0, registration["max_users"] - totals["users_total"]),
        "failures": platform_failure_counts(),
    }


@app.patch("/api/admin/users/{user_id}/status")
def admin_user_status(user_id: str, payload: UserStatusInput, request: Request) -> dict:
    if payload.status not in {"approved", "rejected", "disabled"}:
        raise HTTPException(400, "状态无效")
    if user_id == request.state.user["id"] and payload.status != "approved":
        raise HTTPException(400, "不能禁用当前管理员账号")
    user = update_user_status(user_id, payload.status, approved_by=request.state.user["id"])
    if not user:
        raise HTTPException(404, "用户不存在")
    wording = {"approved": "批准账号，可以正常使用", "rejected": "拒绝账号申请", "disabled": "停用账号，已登出全部设备"}
    _audit(request, f"user.{payload.status}", target=user, detail=wording[payload.status])
    return _public_user(user)


@app.post("/api/admin/users/{user_id}/reset-password")
def admin_reset_password(user_id: str, request: Request) -> dict:
    user = next((item for item in list_users() if item["id"] == user_id), None)
    if not user:
        raise HTTPException(404, "用户不存在")
    if user["role"] == "admin" and user_id != request.state.user["id"]:
        raise HTTPException(403, "不能重置其他管理员密码")
    temporary = auth.reset_password(user_id)
    # The temporary password is returned to the caller once and must never reach the audit log.
    _audit(request, "user.reset_password", target=user, detail="已重置密码并要求下次登录修改")
    return {"temporary_password": temporary, "must_change_password": True}


@app.delete("/api/admin/users/{user_id}")
def admin_delete_user(user_id: str, request: Request) -> dict:
    """Remove an account and everything it owns, freeing its seat."""
    user = next((item for item in list_users() if item["id"] == user_id), None)
    if not user:
        raise HTTPException(404, "用户不存在")
    if user_id == request.state.user["id"]:
        raise HTTPException(400, "不能删除当前登录的管理员账号")
    if user["role"] == "admin":
        raise HTTPException(403, "不能删除其他管理员账号")
    removed = delete_user(user_id)
    if not removed:
        raise HTTPException(404, "用户不存在")
    _audit(request, "user.delete", target=user,
           detail=f"删除账号并清理 {removed['deleted_tasks']} 个任务")
    return {"ok": True, "deleted_tasks": removed["deleted_tasks"], "freed_bytes": removed["freed_bytes"]}


@app.post("/api/admin/users/{user_id}/revoke-sessions")
def admin_revoke_sessions(user_id: str, request: Request) -> dict:
    user = next((item for item in list_users() if item["id"] == user_id), None)
    if not user:
        raise HTTPException(404, "用户不存在")
    revoke_user_sessions(user_id)
    _audit(request, "user.revoke_sessions", target=user, detail="强制该账号全部设备下线")
    return {"ok": True}


@app.patch("/api/admin/users/{user_id}/retention")
def admin_user_retention(user_id: str, payload: StorageSettingsInput, request: Request) -> dict:
    try:
        user = set_user_retention_days(user_id, payload.retention_days)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if not user:
        raise HTTPException(404, "用户不存在")
    _audit(request, "user.retention", target=user, detail=f"保存期限改为 {payload.retention_days} 天")
    return _public_user(user)


@app.post("/api/admin/users/{user_id}/cleanup")
def admin_user_cleanup(user_id: str, request: Request) -> dict:
    user = next((item for item in list_users() if item["id"] == user_id), None)
    if not user:
        raise HTTPException(404, "用户不存在")
    result = cleanup_expired_tasks(datetime.now(timezone.utc), owner_id=user_id)
    deleted = len(result.get("deleted") or [])
    _audit(request, "user.cleanup", target=user, detail=f"代清理过期任务 {deleted} 个")
    return {
        "deleted_count": deleted,
        "failed_count": len(result.get("failed") or {}),
        "freed_bytes": result.get("freed_bytes", 0),
    }


class RegistrationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    open: bool
    max_users: int = Field(ge=1, le=200)


@app.get("/api/admin/registration")
def admin_get_registration() -> dict:
    settings = registration_settings()
    settings["users_total"] = account_totals()["users_total"]
    settings["seats_left"] = max(0, settings["max_users"] - settings["users_total"])
    return settings


@app.patch("/api/admin/registration")
def admin_set_registration(payload: RegistrationInput, request: Request) -> dict:
    try:
        set_registration_settings(open_registration=payload.open, max_users=payload.max_users)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    _audit(request, "registration.update",
           detail=f"注册{'开放' if payload.open else '暂停'}，名额 {payload.max_users}")
    return admin_get_registration()


@app.get("/api/admin/audit")
def admin_audit(limit: int = 100) -> list[dict]:
    return list_audit(limit)


class InviteInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str = Field(default="", max_length=60)
    max_uses: int = Field(default=1, ge=1, le=50)
    # None = 永不过期。默认 7 天:发出去的链接不该无限期躺在聊天记录里。
    ttl_days: Optional[int] = Field(default=7, ge=1, le=90)


@app.get("/api/admin/invites")
def admin_list_invites() -> list[dict]:
    """邀请码列表。只有展示字段,不含哈希,更不含明文码。"""
    return list_invites()


@app.post("/api/admin/invites", status_code=201)
def admin_create_invite(payload: InviteInput, request: Request) -> dict:
    """签发邀请码。明文只在这一次响应里出现,之后任何接口都拿不到。"""
    try:
        code, record = create_invite(
            label=payload.label, max_uses=payload.max_uses, ttl_days=payload.ttl_days,
            created_by=request.state.user["id"],
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    # 明文码绝不写进审计日志。
    _audit(request, "invite.create",
           detail=f"创建邀请码「{record['label'] or '无备注'}」，可用 {record['max_uses']} 次")
    return {"code": code, "invite": record}


@app.delete("/api/admin/invites/{invite_id}")
def admin_revoke_invite(invite_id: str, request: Request) -> dict:
    """撤销后立即失效,已发出但未使用的链接同时作废。"""
    if not revoke_invite(invite_id):
        raise HTTPException(404, "邀请码不存在")
    _audit(request, "invite.revoke", detail="撤销邀请码")
    return {"ok": True}


class SharedAIInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = ""
    base_url: str = ""
    model: str = ""


@app.get("/api/admin/shared-ai")
def admin_get_shared_ai() -> dict:
    """站长读当前全站共享 AI 配置。只回显 model/地址与是否已配 key——【绝不返回明文 key】。"""
    cfg = get_shared_ai_config()
    return {
        "enabled": cfg is not None,
        "base_url": cfg["base_url"] if cfg else "",
        "model": cfg["model"] if cfg else "",
        "has_key": cfg is not None,
    }


@app.put("/api/admin/shared-ai")
def admin_set_shared_ai(payload: SharedAIInput, request: Request) -> dict:
    """站长设/改全站共享 AI。key 留空=保留原 key(便于只改模型);首次设置必须带 key。"""
    base_url = payload.base_url.strip()
    if base_url:
        if not base_url.lower().startswith(("http://", "https://")):
            raise HTTPException(400, "接口地址要以 http:// 或 https:// 开头")
        if _host_points_internal((urllib.parse.urlsplit(base_url).hostname or "").lower()):
            raise HTTPException(400, "接口地址不允许指向本机或内网")
    try:
        set_shared_ai_config(payload.key, base_url, payload.model.strip())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    cfg = get_shared_ai_config()
    # Model name only.  The API key never reaches the audit log.
    _audit(request, "shared_ai.update", detail=f"共享 AI 模型设为 {cfg['model'] or '默认'}")
    return {"enabled": True, "base_url": cfg["base_url"], "model": cfg["model"], "has_key": True}


@app.delete("/api/admin/shared-ai")
def admin_clear_shared_ai(request: Request) -> dict:
    """站长取消全站共享 AI(清除 DB 里的配置;.env.local 若有仍作 bootstrap 兜底)。"""
    clear_shared_ai_config()
    _audit(request, "shared_ai.clear", detail="已取消全站共享 AI 配置")
    return {"enabled": False, "base_url": "", "model": "", "has_key": False}


# ── 静态资源指纹 ────────────────────────────────────────────────────────
# HTML 里不再手写 `?v=0.25.1` 这类版本号,改由服务端按文件内容注入指纹。
# 改了 CSS/JS 就自动换 URL,浏览器立刻取到新文件;没改的文件指纹不变,仍命中缓存。
# 【为什么必须自动化】此前四个 HTML 各自散着 5~8 种互不相同的手工版本号
# (0.25.1 / 0.26.0 / 0.19.0.2 / 甚至光秃秃的 2)。漏改一处,用户浏览器就继续
# 用缓存里的旧文件——你以为 bug 修好了,朋友那边没变,而且几乎无从察觉。
_ASSET_REF = re.compile(r'(?P<attr>href|src)="(?P<path>/static/[A-Za-z0-9_\-./]+?)(?:\?v=[^"]*)?"')


@lru_cache(maxsize=512)
def _asset_fingerprint(rel_path: str, mtime_ns: int) -> str:
    """内容指纹。mtime_ns 只参与缓存键:文件一改就重算,但内容没变时指纹不变,
    所以 git pull 之后未改动的资源依旧命中浏览器缓存。"""
    return hashlib.md5((STATIC_DIR / rel_path).read_bytes()).hexdigest()[:10]


def asset_url(rel_path: str) -> str:
    """/static/<rel_path> 加上内容指纹。文件缺失时原样返回,不制造 404 之外的新故障。"""
    try:
        target = STATIC_DIR / rel_path
        fingerprint = _asset_fingerprint(rel_path, target.stat().st_mtime_ns)
    except OSError:
        return f"/static/{rel_path}"
    return f"/static/{rel_path}?v={fingerprint}"


def _stamp_asset(match: re.Match[str]) -> str:
    path = match.group("path")
    return f'{match.group("attr")}="{asset_url(path[len("/static/"):])}"'


def render_page(name: str) -> HTMLResponse:
    """返回注入了资源指纹的页面。HTML 自身必须 no-cache,
    否则浏览器拿着旧 HTML 也就拿着旧指纹,整套机制失效。"""
    html = _ASSET_REF.sub(_stamp_asset, (STATIC_DIR / name).read_text("utf-8"))
    return HTMLResponse(html, headers={"Cache-Control": "no-cache"})


class _FingerprintedStatic(StaticFiles):
    """带 ?v= 的请求可以长缓存:URL 里已含内容指纹,内容一变 URL 必变。
    不带指纹的请求(手输地址、旧书签)保持 Starlette 默认的协商缓存。"""

    def file_response(self, full_path, stat_result, scope, status_code: int = 200) -> Response:
        response = super().file_response(full_path, stat_result, scope, status_code)
        if b"v=" in scope.get("query_string", b""):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


@app.get("/login")
def login_page() -> HTMLResponse:
    return render_page("login.html")


@app.get("/favicon.ico", include_in_schema=False)
def legacy_favicon() -> RedirectResponse:
    """Keep older browsers and crawlers on the same versioned brand icon."""
    return RedirectResponse(asset_url("favicon.svg"), status_code=307)


@app.get("/admin")
def admin_page() -> HTMLResponse:
    """Owner console shell.  The auth middleware already redirects非 admin away from this path."""
    return render_page("admin.html")


def _shared_ai_config() -> dict[str, str] | None:
    """全站共享 AI 配置。0.8.2 起统一解析顺序:站长在网页设的(DB)优先,
    回落到环境变量 .env.local(bootstrap 兜底),都无则 None。个人 BYOK 仍比这更优先。"""
    stored = get_shared_ai_config()
    if stored:
        return stored
    key = os.getenv("AI_API_KEY", "").strip()
    if not key:
        return None
    return {"key": key, "base_url": os.getenv("AI_BASE_URL", "").strip(), "model": os.getenv("AI_MODEL", "").strip()}


def _shared_ai_enabled() -> bool:
    return _shared_ai_config() is not None


def _host_points_internal(host: str) -> bool:
    """host 是否指向本机/内网/元数据。纯解析、不做 DNS(尊重 Clash Fake-IP 定案:域名一律放行,
    出站方向再用禁重定向 opener 兜底)。除规范 IP 字面量外,还用 inet_aton 规范化整数/十六进制/
    八进制/短式 IPv4(如 2130706433、127.1、0x7f.1),堵住绕过内网白名单打到 127/169.254 元数据。"""
    import socket
    import ipaddress
    host = host.strip().strip("[]").lower()
    if not host:
        return False
    try:
        return not ipaddress.ip_address(host).is_global
    except ValueError:
        pass
    try:
        return not ipaddress.ip_address(socket.inet_aton(host)).is_global
    except (OSError, ValueError):
        pass
    return host == "localhost" or host.endswith(".local")


def _client_ai_config(request: Request) -> dict[str, str] | None:
    """读取使用者自带的 AI 配置(BYOK)。key 只在本次请求内使用,不落库不记日志。"""
    key = (request.headers.get("x-ai-key") or "").strip()
    if not key:
        return None
    base_url = (request.headers.get("x-ai-base-url") or "").strip()
    if base_url:
        parsed = urllib.parse.urlsplit(base_url)
        host = (parsed.hostname or "").lower()
        if parsed.scheme not in {"http", "https"} or not host:
            raise HTTPException(400, "AI 接口地址无效")
        # 【不做 DNS 解析】用户常在 Clash 等 Fake-IP 代理下,域名会被解析成 198.18.x 假 IP,一解析就误杀所有中转站;
        # 这里只对 IP 字面量与数字/短式 IPv4 做纯解析校验,域名一律放行,出站再用禁重定向 opener 兜底。
        if _host_points_internal(host):
            raise HTTPException(400, "AI 接口地址不允许指向本机或内网")
    return {
        "key": key,
        "base_url": base_url,
        "model": (request.headers.get("x-ai-model") or "").strip(),
    }


def ensure_intake_capacity(owner_id: str | None = None) -> None:
    """收任务前的三道闸:全局队列、每人配额、磁盘水位。

    每人配额放在全局之后:先确认服务器还吃得下,再确认这个人没有占过头。
    """
    from storage import count_active_tasks

    if count_active_tasks() >= QUEUE_LIMIT:
        raise HTTPException(429, f"转录队列已满（{QUEUE_LIMIT} 个进行中），请稍后再试")
    if owner_id is not None:
        mine = count_active_tasks(owner_id)
        if mine >= TRANSCRIBE_ACTIVE_LIMIT_PER_USER:
            raise HTTPException(429, (
                f"你已有 {mine} 个任务在排队或转录中（每人最多 {TRANSCRIBE_ACTIVE_LIMIT_PER_USER} 个），"
                "等一个完成后再提交"
            ))
    try:
        ensure_disk_capacity(DATA_DIR)
    except MediaLimitError as exc:
        raise HTTPException(507, str(exc)) from exc


class QuestionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=4000)
    thread_id: Optional[str] = Field(default=None, max_length=64)
    focus_time: Optional[float] = Field(default=None, ge=0)
    focus_label: Optional[str] = Field(default=None, max_length=240)


class ConversationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(default="新对话", max_length=80)


class SegmentUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    expected_content_revision: int = Field(ge=0)


class SummaryUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    summary_md: str
    expected_content_revision: int = Field(ge=0)
    expected_summary_signature: str = Field(pattern=r"^[0-9a-f]{24}$")


class MindmapNodeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str = Field(min_length=1, max_length=80)
    text: str = Field(default="", max_length=4000)


class MindmapPositionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dx: float = Field(ge=-50000, le=50000)
    dy: float = Field(ge=-50000, le=50000)


class MindmapUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nodes: dict[str, MindmapNodeInput] = Field(default_factory=dict, max_length=200)
    positions: dict[str, MindmapPositionInput] = Field(default_factory=dict, max_length=200)
    source_signature: str = Field(pattern=r"^[0-9a-f]{24}$")
    expected_mindmap_revision: int = Field(ge=0)


class TranslateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: int = Field(default=0, ge=0)
    count: int = Field(default=16, ge=1, le=50)
    # 目标语言:白名单代码(zh/zh-Hant/en/ja/ko)或用户自填的语言名。长度受限,防止自由文本灌进 system prompt。
    target_lang: str = Field(default="zh", max_length=24)
    translation_generation: str = Field(
        default_factory=lambda: uuid.uuid4().hex,
        min_length=16,
        max_length=64,
        pattern=r"^[A-Za-z0-9_-]+$",
    )
    begin_translation: bool = True


class TranslationVisibilityInput(BaseModel):
    """详情页译文展示偏好；译文内容缓存不应决定该偏好。"""

    model_config = ConfigDict(extra="forbid")

    translation_visible: bool


def _raise_write_conflict(owner_id: str, detail: str) -> None:
    owner = get_user(owner_id)
    if not owner or owner.get("status") != "approved":
        raise HTTPException(403, "账号已不可用，本次操作未保存")
    raise HTTPException(409, detail)


# 翻译前的本地短路只在「几乎不可能误判」时生效。它不是语言识别服务：
# 宁可偶尔多翻一次，也不能把混合语言或繁简中文误当作已翻译。
_SOURCE_LANGUAGE_ALIASES = {
    "en": "en", "en-us": "en", "en-gb": "en",
    "zh": "zh", "zh-cn": "zh", "zh-sg": "zh", "zh-hans": "zh",
    "zh-hant": "zh-Hant", "zh-tw": "zh-Hant", "zh-hk": "zh-Hant", "zh-mo": "zh-Hant",
    "ja": "ja", "ja-jp": "ja",
    "ko": "ko", "ko-kr": "ko",
}

# Characters whose simplified/traditional forms differ and which occur often in
# ordinary speech transcripts.  This is intentionally a marker list rather than
# a general conversion table: the endpoint only needs a high-confidence local
# answer to "is this already the requested script?" before spending model tokens.
_SIMPLIFIED_CHINESE_MARKERS = set(
    "这来为国后发里说时过个会对还没让从与并进开关点见学问题总结应该务实现机体级线动长门两几种样东风书话视频转录译简网数据设计划验听读写给间将选层经达边场内外处产运组术论认识处则仅项"
)
_TRADITIONAL_CHINESE_MARKERS = set(
    "這來為國後發裡說時過個會對還沒讓從與並進開關點見學問題總結應該務實現機體級線動長門兩幾種樣東風書話視頻轉錄譯簡網數據設計劃驗聽讀寫給間將選層經達邊場內外處產運組術論認識處則僅項"
)


def _canonical_source_language(value: object) -> str | None:
    """Return a supported canonical source-language code, never guessing custom labels."""
    raw = str(value or "").strip().replace("_", "-").lower()
    return _SOURCE_LANGUAGE_ALIASES.get(raw)


def _locally_detect_same_language(segments: list[dict], target: str) -> str | None:
    """Conservative fallback for tasks whose source language is ``auto``.

    We only recognise long, overwhelmingly single-script English/Japanese/Korean
    transcripts. Chinese is intentionally excluded here: local text alone cannot
    safely decide simplified versus traditional Chinese.
    """
    if target not in {"zh", "zh-Hant", "en", "ja", "ko"}:
        return None
    text = " ".join(str(segment.get("text") or "") for segment in segments).strip()[:6000]
    if len(text) < 80:
        return None
    latin = len(re.findall(r"[A-Za-z]", text))
    cjk = len(re.findall(r"[\u4e00-\u9fff]", text))
    kana = len(re.findall(r"[\u3040-\u30ff]", text))
    hangul = len(re.findall(r"[\uac00-\ud7af]", text))
    scripts = latin + cjk + kana + hangul
    if scripts < 70:
        return None
    # Numeric, code-like, or heavily mixed fragments have too little evidence.
    digits = len(re.findall(r"\d", text))
    if digits > scripts * 0.25:
        return None
    if re.search(r"(?:=>|\{\s*\}|</?[a-z][^>]*>|\b(?:const|function|class|import)\s+\w+)", text, re.I):
        return None
    if target in {"zh", "zh-Hant"}:
        # Kana/Hangul make the CJK block ambiguous; a small amount of English in
        # a Chinese talk is fine, but the Chinese script must still dominate.
        if cjk < 70 or kana or hangul or cjk / scripts < 0.82:
            return None
        simplified = sum(char in _SIMPLIFIED_CHINESE_MARKERS for char in text)
        traditional = sum(char in _TRADITIONAL_CHINESE_MARKERS for char in text)
        if target == "zh":
            return "zh" if simplified >= 12 and simplified >= traditional * 6 + 6 else None
        return "zh-Hant" if traditional >= 12 and traditional >= simplified * 6 + 6 else None
    if target == "en":
        if latin / scripts < 0.92:
            return None
        words = re.findall(r"[A-Za-z]{2,}", text.lower())
        common = {"the", "and", "that", "this", "with", "for", "from", "have", "you", "are", "was", "not", "your", "they", "what", "about", "into"}
        return "en" if len(words) >= 18 and sum(word in common for word in words) >= 3 else None
    if target == "ja":
        return "ja" if kana >= 24 and (kana + cjk) / scripts >= 0.88 and hangul == 0 else None
    return "ko" if hangul >= 24 and hangul / scripts >= 0.88 and kana == 0 else None


def _translation_source_matches_target(item: dict, target: str) -> str | None:
    """Return the confirmed source language when translation may be skipped."""
    source = _canonical_source_language(item.get("language"))
    # Platform captions and Whisper persist one of these normalized codes. Do not
    # collapse zh and zh-Hant: users explicitly chose different output scripts.
    if source and source == target:
        return source
    # "auto"/unknown source may use only a deliberately conservative local fallback.
    if not source:
        return _locally_detect_same_language(item.get("segments") or [], target)
    return None


def run_cleanup_once(now: datetime | None = None) -> dict:
    current = now or datetime.now(timezone.utc)
    result = cleanup_expired_tasks(current)
    result["expired_conversations_removed"] = cleanup_expired_chat_threads(current)
    result["orphan_uploads_removed"] = sweep_orphan_uploads()
    result["expired_audit_removed"] = cleanup_expired_audit(current)
    return result


def _user_retention_hours(user: dict) -> int:
    return (14 if int(user.get("retention_days") or 7) == 14 else 7) * 24


def _cleanup_loop() -> None:
    while not _cleanup_stop.wait(CLEANUP_INTERVAL_SECONDS):
        try:
            run_cleanup_once()
        except Exception:
            continue


def start_cleanup_worker() -> None:
    global _cleanup_thread
    with _cleanup_lock:
        if _cleanup_thread is not None and _cleanup_thread.is_alive():
            return
        _cleanup_stop.clear()
        _cleanup_thread = threading.Thread(target=_cleanup_loop, name="task-retention-cleanup", daemon=True)
        _cleanup_thread.start()


def stop_cleanup_worker() -> None:
    global _cleanup_thread
    _cleanup_stop.set()
    thread = _cleanup_thread
    if thread is not None and thread.is_alive():
        thread.join(timeout=min(CLEANUP_INTERVAL_SECONDS + 1.0, 5.0))
    _cleanup_thread = None


@app.on_event("startup")
def startup() -> None:
    init_db()
    admin_email = os.getenv("VIDEO_TRANSCRIBER_ADMIN_EMAIL", "admin@localhost").strip()
    admin_password = os.getenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", "").strip() or os.getenv("VIDEO_TRANSCRIBER_PASSWORD", "").strip()
    if admin_password:
        ensure_admin(admin_email, auth.hash_password(admin_password))
    run_cleanup_once()
    start_cleanup_worker()


@app.on_event("shutdown")
def shutdown() -> None:
    stop_cleanup_worker()


@app.get("/api/health")
def health() -> JSONResponse:
    caps = capabilities()
    gates = []
    if not caps["ffmpeg"]:
        gates.append("安装 ffmpeg 以启用媒体转换与音频处理")
    if not caps["ffprobe"]:
        gates.append("安装 ffprobe 以启用媒体探测")
    if not caps["whisper"]:
        gates.append("安装 faster-whisper 或 openai-whisper（Whisper 引擎）以启用真实转录")
    storage_health = {
        "database": DB_PATH.exists(),
        "data_writable": os.access(DATA_DIR, os.W_OK),
        "uploads_writable": os.access(UPLOAD_DIR, os.W_OK),
        "exports_writable": os.access(EXPORT_DIR, os.W_OK),
    }
    expected_workers = _expected_workers()
    activity = _worker_health()
    dependencies_ok = all(caps.values())
    if not activity["ok"]:
        gates.append(f"启动独立转录 worker（活跃 {activity['active_workers']}/{expected_workers}）")
    return JSONResponse({
        "ok": dependencies_ok and all(storage_health.values()) and activity["ok"],
        "version": VERSION,
        "shared_ai": {"enabled": bool(_shared := _shared_ai_config()), "model": (_shared["model"] if _shared else "")},
        "capabilities": caps,
        "transcription_dependencies_ready": dependencies_ok,
        "worker": activity,
        "gates": gates,
        "storage": storage_health,
    })


@app.get("/api/tasks")
def tasks_index(request: Request, view: Optional[str] = None) -> list[dict]:
    owner_id = request.state.user["id"]
    return list_task_summaries(owner_id=owner_id) if view == "list" else list_tasks(owner_id=owner_id)


@app.get("/api/storage")
def storage_status(request: Request) -> dict:
    return user_storage_summary(request.state.user["id"])


@app.patch("/api/storage")
def storage_settings(payload: StorageSettingsInput, request: Request) -> dict:
    try:
        user = set_user_retention_days(request.state.user["id"], payload.retention_days)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if not user:
        raise HTTPException(404, "用户不存在")
    return user_storage_summary(user["id"])


@app.post("/api/storage/cleanup")
def storage_cleanup(payload: StorageCleanupInput, request: Request) -> dict:
    owner_id = request.state.user["id"]
    if payload.mode == "expired":
        result = cleanup_expired_tasks(datetime.now(timezone.utc), owner_id=owner_id)
    elif payload.mode == "finished":
        result = delete_finished_tasks(owner_id)
    else:
        raise HTTPException(400, "清理方式无效")
    public_result = {
        "deleted": result.get("deleted") or [],
        "failed_count": len(result.get("failed") or {}),
        "freed_bytes": int(result.get("freed_bytes") or 0),
    }
    return {"result": public_result, "storage": user_storage_summary(owner_id)}


@app.get("/api/search")
def search_transcripts(request: Request, q: str = "") -> dict:
    """在当前用户的成功转录里做大小写不敏感的子串检索(标题 + 片段文本)。
    命中片段带 start,前端据此深链跳到对应时间点。个人规模下直接复用
    list_tasks 在内存里扫,无需额外索引;每任务≤5 命中、≤30 任务封顶。"""
    query = q.strip()
    if len(query) < 2:
        return {"query": query, "results": []}
    needle = query.lower()
    results: list[dict] = []
    for task in list_tasks(owner_id=request.state.user["id"]):
        if task.get("status") != "success":
            continue
        title = task.get("title") or ""
        title_match = needle in title.lower()
        hits: list[dict] = []
        for segment in task.get("segments") or []:
            text = (segment.get("text") or "").strip()
            if text and needle in text.lower():
                hits.append({"start": float(segment.get("start") or 0), "text": text[:200]})
                if len(hits) >= 5:
                    break
        if title_match or hits:
            results.append({
                "task_id": task["id"],
                "title": title,
                "source_type": task.get("source_type"),
                "title_match": title_match,
                "hits": hits,
            })
            if len(results) >= 30:
                break
    return {"query": query, "results": results}


@app.get("/api/tasks/{task_id}")
def task_detail(task_id: str, request: Request) -> dict:
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    item.update(_derivative_meta(item))
    return item


def _normalize_task_title(value: str) -> str:
    """Keep titles single-line and readable while preserving normal punctuation."""
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", value):
        raise HTTPException(400, "名称包含不支持的控制字符")
    title = " ".join(value.split()).strip()
    if not title:
        raise HTTPException(400, "名称不能为空")
    if len(title) > 180:
        raise HTTPException(400, "名称不能超过 180 个字符")
    return title


@app.patch("/api/tasks/{task_id}")
def task_title_update(task_id: str, payload: TaskTitleUpdateInput, request: Request) -> dict:
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    title = _normalize_task_title(payload.title)
    if payload.expected_title_revision != int(item.get("title_revision") or 0):
        raise HTTPException(409, "名称已在其他页面修改，本次没有覆盖；请刷新后重试")
    if title == (item.get("title") or ""):
        return {"id": item["id"], "title": title, "title_revision": item["title_revision"], "updated_at": item["updated_at"]}
    updated = update_task(
        task_id,
        expected_owner_id=owner_id,
        expected_title_revision=payload.expected_title_revision,
        title=title,
        title_user_edited=True,
    )
    if not updated:
        _raise_write_conflict(owner_id, "名称已在其他页面修改，本次没有覆盖；请刷新后重试")
    return {"id": updated["id"], "title": updated["title"], "title_revision": updated["title_revision"], "updated_at": updated["updated_at"]}


def _mindmap_source_signature(summary_md: str) -> str:
    return hashlib.sha256(summary_md.encode("utf-8")).hexdigest()[:24]


def _derivative_meta(item: dict) -> dict:
    return {
        "content_revision": int(item.get("content_revision") or 0),
        "mindmap_revision": int(item.get("mindmap_revision") or 0),
        "mindmap_source_signature": _mindmap_source_signature(item.get("summary_md") or ""),
        "summary_mode": classify_notes_summary(
            item.get("title") or "转录总结",
            item.get("segments") or [],
            item.get("summary_md") or "",
        ),
    }


@app.patch("/api/tasks/{task_id}/mindmap")
def task_mindmap_update(task_id: str, payload: MindmapUpdateInput, request: Request) -> dict:
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success":
        raise HTTPException(409, "任务尚未成功，不能编辑思维导图")
    current_source_signature = _mindmap_source_signature(item.get("summary_md") or "")
    if payload.source_signature != current_source_signature:
        raise HTTPException(409, "笔记已变化，知识图修改基于旧内容，未保存；请刷新后重试")
    if payload.expected_mindmap_revision != int(item.get("mindmap_revision") or 0):
        raise HTTPException(409, "知识图已在其他页面修改，未覆盖对方的新版本；请刷新后重试")
    node_ids = {*payload.nodes, *payload.positions}
    if any(not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", node_id) for node_id in node_ids):
        raise HTTPException(422, "节点 ID 格式不正确")
    mindmap = {
        "source_signature": current_source_signature,
        "nodes": {node_id: node.model_dump() for node_id, node in payload.nodes.items()},
        "positions": {node_id: position.model_dump() for node_id, position in payload.positions.items()},
    }
    updated = update_task(
        task_id,
        expected_owner_id=owner_id,
        expected_summary_md=item.get("summary_md") or "",
        expected_mindmap_revision=payload.expected_mindmap_revision,
        mindmap=mindmap,
    )
    if not updated:
        _raise_write_conflict(owner_id, "笔记或知识图已变化，本次修改未保存；请刷新后重试")
    return {"mindmap": updated["mindmap"], "updated_at": updated["updated_at"], **_derivative_meta(updated)}


@app.patch("/api/tasks/{task_id}/segments/{segment_index}")
def task_segment_update(task_id: str, segment_index: int, payload: SegmentUpdateInput, request: Request) -> dict:
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success":
        raise HTTPException(409, "任务尚未成功，不能编辑片段")
    if payload.expected_content_revision != int(item.get("content_revision") or 0):
        raise HTTPException(409, "字幕已在其他页面修改，本次编辑未覆盖新版本；请刷新后重试")
    segments = list(item.get("segments") or [])
    if segment_index < 0 or segment_index >= len(segments):
        raise HTTPException(404, "片段不存在")
    text = "\n".join(" ".join(line.split()) for line in payload.text.splitlines()).strip()
    if not text:
        raise HTTPException(400, "片段文本不能为空")
    if len(text) > 5000:
        raise HTTPException(400, "片段文本不能超过 5000 字符")
    segments[segment_index] = {**segments[segment_index], "text": text}
    # 原文被改,对应译文作废,避免双语对照出现旧译文错配
    translations = list(item.get("translations") or [])
    if segment_index < len(translations):
        translations[segment_index] = ""
    # 一个句子变动会让所有基于整份字幕生成的内容失去依据；宁可提示重新生成，
    # 也不能在刷新后把旧摘要/章节/思维导图伪装成当前字幕的结果。
    updated = update_task(
        task_id, expected_owner_id=owner_id, expected_content_revision=payload.expected_content_revision,
        segments=segments, translations=translations, translation_generation=None,
        paragraphs=[], summary_md="", chapters=[], mindmap={},
    )
    if not updated:
        _raise_write_conflict(owner_id, "字幕已在其他页面修改，本次编辑未覆盖新版本；请刷新后重试")
    return {
        "segment": updated["segments"][segment_index],
        "translations": updated.get("translations") or [],
        "translation_lang": updated.get("translation_lang"),
        "translation_generation": updated.get("translation_generation"),
        "translation_visible": bool(updated.get("translation_visible")),
        "paragraphs": updated.get("paragraphs") or [],
        "summary_md": updated.get("summary_md") or "",
        "chapters": updated.get("chapters") or [],
        "mindmap": updated.get("mindmap") or {},
        "updated_at": updated["updated_at"],
        **_derivative_meta(updated),
    }


@app.get("/api/tasks/{task_id}/media")
def task_media(task_id: str, request: Request) -> FileResponse:
    item = get_task(task_id, owner_id=request.state.user["id"])
    if not item:
        raise HTTPException(404, "任务不存在")
    media_path = item.get("media_path")
    if not media_path or not Path(media_path).is_file():
        raise HTTPException(404, "此任务没有可播放的本地媒体")
    resolved = Path(media_path).resolve()
    try:
        resolved.relative_to(UPLOAD_DIR.resolve())
    except ValueError as exc:
        raise HTTPException(403, "媒体路径不受信任") from exc
    return FileResponse(resolved, filename=None)


@app.post("/api/tasks/upload", status_code=202)
async def upload_task(request: Request) -> dict:
    ensure_intake_capacity(request.state.user["id"])
    filename = urllib.parse.unquote(request.headers.get("x-filename", ""))
    content_type = request.headers.get("content-type")
    try:
        clean, ext = validate_media(filename, content_type)
    except PipelineError as exc:
        raise HTTPException(400, str(exc)) from exc
    declared = request.headers.get("content-length")
    if declared:
        try:
            if int(declared) > MAX_MEDIA_BYTES:
                raise HTTPException(413, "媒体超过大小限制")
        except ValueError as exc:
            raise HTTPException(400, "Content-Length 无效") from exc
    task_id = uuid.uuid4().hex
    destination = UPLOAD_DIR / f"{task_id}{ext}"
    partial = destination.with_name(destination.name + ".part")
    total = 0
    published = False
    try:
        ensure_disk_capacity(UPLOAD_DIR)
        with partial.open("xb") as output:
            async for chunk in request.stream():
                total += len(chunk)
                try:
                    validate_media_size(total)
                    ensure_disk_capacity(UPLOAD_DIR, len(chunk))
                except MediaLimitError as exc:
                    status = 413 if "大小" in str(exc) else 507
                    raise HTTPException(status, str(exc)) from exc
                output.write(chunk)
        if total == 0:
            raise HTTPException(400, "媒体内容为空")
        partial.replace(destination)
        item = create_task({
            "id": task_id, "owner_id": request.state.user["id"], "title": clean,
            "source_type": "upload", "source": clean, "media_path": str(destination),
            "status": "pending", "language": request.headers.get("x-language", "auto"),
        })
        published = True
        return item
    except MediaLimitError as exc:
        raise HTTPException(507, str(exc)) from exc
    except Exception:
        raise
    finally:
        partial.unlink(missing_ok=True)
        if not published:
            destination.unlink(missing_ok=True)


@app.post("/api/tasks/url", status_code=202)
def url_task(payload: URLTaskInput, request: Request, response: Response) -> dict:
    _import_cors(request, response)
    user = _import_user(request)
    from bilibili_source import BiliError, canonical_bilibili_url

    task_id = uuid.uuid4().hex
    try:
        source_type, url = classify_platform_url(extract_platform_url(payload.url))
    except PlatformURLError as exc:
        raise HTTPException(400, str(exc)) from exc
    if source_type == "youtube":
        raise HTTPException(400, "YouTube 请连接 Chrome 扩展后从工作台发起；当前不提供服务器端抓取")
    if source_type == "douyin":
        raise HTTPException(400, "抖音请连接 Chrome 扩展后从工作台发起；服务端不解析或下载抖音视频")
    if source_type == "xiaoe":
        raise HTTPException(400, "小鹅通请打开具体视频播放页，再通过 Chrome 扩展读取独立音频轨并转录")
    if source_type == "bilibili":
        try:
            url = canonical_bilibili_url(url)
        except BiliError as exc:
            raise HTTPException(400, str(exc)) from exc
    else:
        try:
            url = validate_public_url(url)
        except PipelineError as exc:
            raise HTTPException(400, str(exc)) from exc
    existing = find_task_by_source(user["id"], url)
    if existing:
        response.status_code = 200
        return {
            "id": existing["id"],
            "title": existing.get("title") or "B 站视频",
            "status": existing.get("status") or "pending",
            "stage": existing.get("stage") or "",
            "duplicate": True,
            "message": "这个 B 站视频已有任务，已直接复用",
        }
    ensure_intake_capacity(user["id"])
    title = "B 站视频（解析中…）"
    item = create_task({
        "id": task_id, "owner_id": user["id"], "title": title[:180],
        "source_type": source_type, "source": url, "status": "pending",
        "stage": "排队等待处理", "language": payload.language,
    })
    return item


@app.post("/api/tasks/lookup")
def task_lookup(payload: URLTaskInput, request: Request, response: Response) -> dict:
    """Look up an existing current-video task without fetching any platform page."""
    _import_cors(request, response)
    user = _import_user(request)
    try:
        source_type, url = classify_platform_url(extract_platform_url(payload.url))
    except PlatformURLError as exc:
        raise HTTPException(400, str(exc)) from exc
    existing = find_task_by_source(user["id"], url)
    if not existing:
        return {"found": False, "source_type": source_type}
    return {
        "found": True,
        "task": {
            "id": existing["id"],
            "title": existing.get("title") or "已有视频任务",
            "source_type": existing.get("source_type") or source_type,
            "status": existing.get("status") or "pending",
            "stage": existing.get("stage") or "",
            "progress": int(existing.get("progress") or 0),
            "updated_at": existing.get("updated_at"),
        },
    }


@app.post("/api/tasks/status")
def imported_task_status(payload: TaskStatusInput, request: Request, response: Response) -> dict:
    """Return only completion state for an extension-owned task."""
    _import_cors(request, response)
    user = _import_user(request)
    task = get_task(payload.task_id, owner_id=user["id"])
    if not task:
        raise HTTPException(404, "任务不存在")
    return {
        "task": {
            "id": task["id"],
            "title": task.get("title") or "视频任务",
            "source_type": task.get("source_type") or "",
            "status": task.get("status") or "pending",
            "stage": task.get("stage") or "",
            "progress": int(task.get("progress") or 0),
            "queue_position": task.get("queue_position"),
            "queue_eta_seconds": task.get("queue_eta_seconds"),
            "updated_at": task.get("updated_at"),
        },
    }


@app.post("/api/tasks/url/probe")
def probe_url_task(payload: URLTaskInput) -> dict:
    """公开链接预检。YouTube 固定走浏览器扩展，不再触发服务端探测。"""
    try:
        source_type, url = classify_platform_url(extract_platform_url(payload.url))
    except PlatformURLError as exc:
        raise HTTPException(400, str(exc)) from exc
    if source_type == "youtube":
        raise HTTPException(400, "YouTube 请连接 Chrome 扩展后从工作台发起；当前不提供服务器端探测")
    if source_type == "douyin":
        raise HTTPException(400, "抖音由 Chrome 扩展读取页面自己的独立音频轨；当前不提供服务器端探测")
    if source_type == "xiaoe":
        raise HTTPException(400, "小鹅通由 Chrome 扩展读取页面自己的独立音频轨；当前不提供服务器端探测")
    return {
        "source_type": source_type,
        "url": url,
        "requires_confirmation": False,
    }


_IMPORT_ORIGINS = {
    "https://www.youtube.com", "https://m.youtube.com", "https://youtube.com",
    "https://www.bilibili.com", "https://m.bilibili.com", "https://bilibili.com",
    "https://www.douyin.com", "https://m.douyin.com", "https://douyin.com",
}


def _import_cors(request: Request, response: Response) -> None:
    """Allow only supported video pages to call browser-import endpoints cross-origin."""
    origin = request.headers.get("origin", "")
    allowed = origin in _IMPORT_ORIGINS
    if origin and not allowed:
        try:
            allowed = classify_platform_url(origin)[0] == "xiaoe"
        except PlatformURLError:
            allowed = False
    if allowed:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Vary"] = "Origin"
        response.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Import-Token"
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        response.headers["Access-Control-Max-Age"] = "600"
        # Chrome 的 Private Network Access:https 页面请求 127.0.0.1 会带
        # Access-Control-Request-Private-Network,响应必须显式放行,否则预检直接失败。
        if request.headers.get("access-control-request-private-network") == "true":
            response.headers["Access-Control-Allow-Private-Network"] = "true"


@app.options("/api/tasks/transcript-import")
def transcript_import_preflight(request: Request, response: Response) -> Response:
    _import_cors(request, response)
    response.status_code = 204
    return response


@app.options("/api/tasks/url")
def url_import_preflight(request: Request, response: Response) -> Response:
    _import_cors(request, response)
    response.status_code = 204
    return response


@app.options("/api/tasks/lookup")
def task_lookup_preflight(request: Request, response: Response) -> Response:
    _import_cors(request, response)
    response.status_code = 204
    return response


@app.options("/api/tasks/status")
def task_status_preflight(request: Request, response: Response) -> Response:
    _import_cors(request, response)
    response.status_code = 204
    return response


@app.options("/api/tasks/douyin-audio-import")
def douyin_audio_import_preflight(request: Request, response: Response) -> Response:
    _import_cors(request, response)
    response.status_code = 204
    return response


@app.options("/api/tasks/xiaoe-audio-import")
def xiaoe_audio_import_preflight(request: Request, response: Response) -> Response:
    _import_cors(request, response)
    response.status_code = 204
    return response


@app.post("/api/import-token")
def issue_import_token(request: Request) -> dict:
    """签发本人的字幕导入令牌(每人一枚,重签使旧的立即失效)。明文只在这里回显一次。"""
    return {"token": create_import_token(request.state.user["id"])}


@app.delete("/api/import-token", status_code=204)
def revoke_import_token(request: Request) -> Response:
    clear_import_token(request.state.user["id"])
    return Response(status_code=204)


@app.get("/api/import-token")
def import_token_status(request: Request) -> dict:
    return {"configured": has_import_token(request.state.user["id"])}


def _import_user(request: Request) -> dict:
    """Authenticate a same-origin user or a browser extension import token."""
    token = (request.headers.get("x-import-token") or "").strip()
    if token:
        owner_id = user_id_for_import_token(token)
        user = get_user(owner_id) if owner_id else None
        if not user:
            raise HTTPException(401, "导入令牌无效或已被吊销，请到网站重新生成")
    else:
        user = auth.user_for_token(request.cookies.get(AUTH_COOKIE, ""))
        if not user:
            raise HTTPException(401, "需要登录")
    if user["status"] != "approved":
        raise HTTPException(403, "账号尚未获准使用")
    if user["must_change_password"]:
        raise HTTPException(403, "必须先修改临时密码")
    return user


@app.post("/api/tasks/transcript-import", status_code=202)
def transcript_import(payload: TranscriptImportInput, request: Request, response: Response) -> dict:
    """把外部取到的字幕导入成任务(粘贴文本 或 bookmarklet 的 segments)。

    走这条路的原因见 transcript_import 模块说明:出口 IP 被 YouTube 拦,
    字幕改由用户自己的浏览器取得,服务端不出网。落库后交给 worker 跑正常 AI 加工。
    鉴权:同源用登录 cookie;跨站(bookmarklet)用 X-Import-Token——SameSite=Lax 的
    会话 cookie 不会被跨站请求带上,所以必须有独立令牌。
    """
    _import_cors(request, response)
    user = _import_user(request)

    try:
        segments = normalize_segments(payload.segments) if payload.segments else parse_transcript_text(payload.text)
    except TranscriptImportError as exc:
        raise HTTPException(400, str(exc)) from exc

    source_url, source_type = (payload.url or "").strip(), "upload"
    if source_url:
        try:
            source_type, source_url = classify_platform_url(extract_platform_url(source_url))
        except PlatformURLError as exc:
            raise HTTPException(400, str(exc)) from exc
    title = (payload.title or "").strip() or ("导入的字幕" if not source_url else "导入的字幕（原站链接已保存）")
    duration = max((float(segment["end"]) for segment in segments), default=0.0)
    # 同一原视频已有成功/进行中的任务就直接返回旧的,不再建重复条目。
    # 这条规则没有前端或 API 绕过开关；任务按用户的 7/14 天期限删除后才允许重新建立。
    if source_url:
        existing = find_task_by_source(user["id"], source_url)
        if existing:
            response.status_code = 200
            return {
                "id": existing["id"], "title": existing["title"],
                "segments": len(existing.get("segments") or []),
                "stage": existing.get("stage") or "", "status": existing.get("status") or "pending", "duplicate": True,
                "message": "这个视频已经导入过，已为你打开原任务",
            }
    ensure_intake_capacity(user["id"])
    item = create_task({
        "id": uuid.uuid4().hex, "owner_id": user["id"], "title": title[:180],
        "source_type": source_type, "source": source_url or "(导入的字幕)", "status": "pending",
        "stage": "字幕已导入，等待整理", "language": payload.language,
        "segments": segments, "duration": duration, "imported_transcript": True,
    })
    return {"id": item["id"], "title": item["title"], "segments": len(segments), "stage": item.get("stage"), "status": item.get("status")}


@app.post("/api/tasks/douyin-audio-import", status_code=202)
def douyin_audio_import(payload: DouyinAudioImportInput, request: Request, response: Response) -> dict:
    """Create a Douyin task from the page's independent audio track.

    The browser extension observes Douyin's own detail response and sends only a small, validated
    metadata envelope.  This endpoint never resolves a Douyin page, receives cookies, or stores the
    signed CDN URL.  Only the audio-only object is held temporarily for Whisper.
    """
    from douyin_browser_source import (
        DouyinBrowserSourceError,
        canonical_douyin_source,
        download_audio_track,
    )

    _import_cors(request, response)
    user = _import_user(request)
    try:
        source_url = canonical_douyin_source(payload.source_url, payload.video_id)
    except DouyinBrowserSourceError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc

    existing = find_task_by_source(user["id"], source_url)
    if existing:
        response.status_code = 200
        return {
            "id": existing["id"], "title": existing["title"],
            "stage": existing.get("stage") or "", "status": existing.get("status") or "pending", "duplicate": True,
            "message": "这个抖音视频已经导入过，已为你打开原任务",
        }

    ensure_intake_capacity(user["id"])

    task_id = uuid.uuid4().hex
    destination = UPLOAD_DIR / f"{task_id}.m4a"
    published = False
    try:
        download_audio_track(
            payload.audio_url,
            destination,
            expected_duration=payload.duration,
        )
        title = " ".join((payload.title or "抖音视频").split())[:180] or "抖音视频"
        item = create_task({
            "id": task_id, "owner_id": user["id"], "title": title,
            "source_type": "douyin", "source": source_url,
            "media_path": str(destination), "status": "pending",
            "stage": "独立音频轨已接收，等待转录", "language": payload.language,
            "duration": payload.duration,
        })
        published = True
        return {"id": item["id"], "title": item["title"], "stage": item.get("stage"), "status": item.get("status")}
    except DouyinBrowserSourceError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc
    finally:
        if not published:
            destination.unlink(missing_ok=True)


_xiaoe_import_locks_guard = threading.Lock()
_xiaoe_import_locks: dict[str, list] = {}


@contextmanager
def _serialise_xiaoe_import(owner_id: str, source_url: str):
    """Prevent concurrent clicks from downloading and publishing the same lesson twice."""
    key = f"{owner_id}:{platform_source_key(source_url) or source_url}"
    with _xiaoe_import_locks_guard:
        entry = _xiaoe_import_locks.get(key)
        if entry is None:
            entry = [threading.Lock(), 0]
            _xiaoe_import_locks[key] = entry
        entry[1] += 1
    lock = entry[0]
    lock.acquire()
    try:
        yield
    finally:
        lock.release()
        with _xiaoe_import_locks_guard:
            entry[1] -= 1
            if entry[1] == 0 and _xiaoe_import_locks.get(key) is entry:
                _xiaoe_import_locks.pop(key, None)


@app.post("/api/tasks/xiaoe-audio-import", status_code=202)
def xiaoe_audio_import(payload: XiaoeAudioImportInput, request: Request, response: Response) -> dict:
    """Create a 小鹅通 task from the page's independent, short-lived MP3 URL."""
    from xiaoe_browser_source import (
        XiaoeBrowserSourceError,
        canonical_xiaoe_source,
        download_audio_track,
    )

    _import_cors(request, response)
    user = _import_user(request)
    try:
        source_url = canonical_xiaoe_source(payload.source_url, payload.video_id)
    except XiaoeBrowserSourceError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc

    with _serialise_xiaoe_import(user["id"], source_url):
        existing = find_task_by_source(user["id"], source_url)
        if existing:
            response.status_code = 200
            return {
                "id": existing["id"], "title": existing["title"],
                "stage": existing.get("stage") or "", "status": existing.get("status") or "pending",
                "duplicate": True, "message": "这个小鹅通视频已经导入过，已为你打开原任务",
            }

        ensure_intake_capacity(user["id"])
        task_id = uuid.uuid4().hex
        destination = UPLOAD_DIR / f"{task_id}.mp3"
        published = False
        try:
            download_audio_track(
                payload.audio_url,
                destination,
                expected_duration=payload.duration,
                source_url=source_url,
            )
            title = " ".join((payload.title or "小鹅通课程").split())[:180] or "小鹅通课程"
            item = create_task({
                "id": task_id, "owner_id": user["id"], "title": title,
                "source_type": "xiaoe", "source": source_url,
                "media_path": str(destination), "status": "pending",
                "stage": "独立音频轨已接收，等待转录", "language": payload.language,
                "duration": payload.duration,
            })
            published = True
            return {"id": item["id"], "title": item["title"], "stage": item.get("stage"), "status": item.get("status")}
        except XiaoeBrowserSourceError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        finally:
            if not published:
                destination.unlink(missing_ok=True)


@app.options("/api/panel/{task_id}")
def panel_preflight(request: Request, response: Response) -> Response:
    _import_cors(request, response)
    response.status_code = 204
    return response


@app.get("/api/panel/{task_id}")
def panel_task(task_id: str, request: Request, response: Response) -> dict:
    """给 YouTube / 抖音页面内的扩展面板读回加工进度与结果。

    用 X-Import-Token 鉴权(跨站没有 cookie),只允许读该令牌主人自己的任务。
    面板靠它把「转录 / AI 笔记 / 章节」显示在原视频页里,用户不必切回工作台。
    """
    _import_cors(request, response)
    owner_id = user_id_for_import_token((request.headers.get("x-import-token") or "").strip())
    # token 映射可被吊销；其所属账号也可能在令牌签发后被停用或删除。
    # 面板必须与导入接口一致，不能让旧 token 绕过当前账号审批状态。
    owner = get_user(owner_id) if owner_id else None
    if not owner or owner["status"] != "approved":
        raise HTTPException(401, "导入令牌无效、已被吊销或账号不可用")
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    return {
        "id": item["id"],
        "status": item["status"],
        "stage": item.get("stage") or "",
        "progress": item.get("progress") or 0,
        "title": item.get("title") or "",
        "error": item.get("error") or "",
        "summary_md": item.get("summary_md") or "",
        "chapters": item.get("chapters") or [],
        "paragraphs": item.get("paragraphs") or [],
        "segments": item.get("segments") or [],
        "detail_url": f"/tasks/{item['id']}",
    }


def _summary_heartbeat_loop(job_id: str, done: threading.Event) -> None:
    while not done.wait(20):
        if not heartbeat_summary_job(job_id, _summary_runner_id):
            return


def _run_summary_job(job_id: str, ai_config: dict[str, str]) -> None:
    """Run one long-video note job without ever persisting provider credentials."""
    job = claim_summary_job(job_id, _summary_runner_id)
    if not job:
        return
    done = threading.Event()
    heartbeat = threading.Thread(
        target=_summary_heartbeat_loop, args=(job_id, done),
        name=f"summary-heartbeat-{job_id[:8]}", daemon=True,
    )
    heartbeat.start()
    try:
        task_id, owner_id = job["task_id"], job["owner_id"]
        item = get_task(task_id, owner_id=owner_id)
        if (
            not item or item.get("status") != "success" or not item.get("segments")
            or int(item.get("content_revision") or 0) != int(job.get("content_revision") or 0)
        ):
            fail_summary_job(job_id, _summary_runner_id, "任务内容已变化；请刷新后重新生成")
            return

        def progress(stage: str, completed: int, total: int) -> None:
            if not update_summary_job_progress(
                job_id, _summary_runner_id, stage=stage,
                completed_steps=completed, total_steps=total,
            ):
                raise AIServiceError("后台任务已停止或账号状态已变化")

        def evidence_get(index: int, total: int, signature: str) -> str | None:
            return get_summary_evidence(
                task_id, owner_id, content_revision=int(job["content_revision"]),
                template=job["template"], chunk_index=index, chunk_total=total,
                chunk_signature=signature,
            )

        def evidence_save(index: int, total: int, signature: str, evidence: str) -> None:
            if not save_summary_evidence(
                task_id, owner_id, content_revision=int(job["content_revision"]),
                template=job["template"], chunk_index=index, chunk_total=total,
                chunk_signature=signature, evidence=evidence,
            ):
                raise AIServiceError("任务内容已变化，分段分析未保存")

        notes = generate_notes(
            item.get("title") or "转录总结", item["segments"],
            template=job["template"], ai_config=ai_config,
            on_progress=progress, evidence_get=evidence_get, evidence_save=evidence_save,
        )
        chapters = notes.get("chapters") or item.get("chapters") or []
        updated = complete_summary_job(
            job_id, _summary_runner_id,
            summary_md=notes.get("summary_md") or "", chapters=chapters,
        )
        if not updated:
            fail_summary_job(
                job_id, _summary_runner_id,
                "生成期间字幕、笔记或账号状态发生变化；原有内容未被覆盖",
            )
    except AIServiceError as exc:
        fail_summary_job(
            job_id, _summary_runner_id,
            f"{exc}。已完成的分段分析仍会保留，点击重新生成可继续",
        )
    except Exception:
        # Never echo arbitrary exception objects here: provider/client exceptions may carry
        # request metadata.  The job status must remain useful without becoming a secret sink.
        fail_summary_job(
            job_id, _summary_runner_id,
            "后台生成遇到意外错误；原有笔记未被覆盖，已完成的分段分析仍会保留",
        )
    finally:
        done.set()
        heartbeat.join(timeout=2)


@app.get("/api/tasks/{task_id}/summary-job")
def task_summary_job(task_id: str, request: Request) -> dict:
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    return {"job": latest_summary_job(task_id, owner_id)}


@app.post("/api/tasks/{task_id}/summary")
def task_summary(task_id: str, request: Request, template: str = "general", scope: str = "all") -> dict:
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success" or not item.get("segments"):
        raise HTTPException(409, "任务尚无成功转录，不能生成")
    if template not in SUMMARY_TEMPLATES:
        raise HTTPException(400, "总结模板无效")
    content_revision = int(item.get("content_revision") or 0)
    title = item.get("title") or "转录总结"
    if scope == "chapters":
        # 只重算章节(确定性本地算法),绝不动用户可能手改过的笔记正文 summary_md
        try:
            notes = local_notes(title, item["segments"], template=template)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        updated = update_task(
            task_id, expected_owner_id=owner_id, expected_content_revision=content_revision,
            chapters=notes["chapters"],
        )
        if not updated:
            _raise_write_conflict(owner_id, "字幕已被修改，本次生成基于旧内容，未保存；请重新生成")
        return {**notes, **_derivative_meta(updated)}
    ai_config = _client_ai_config(request) or _shared_ai_config()
    try:
        workload = notes_workload(item["segments"])
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if workload["background"] and ai_config:
        try:
            job, created = reserve_summary_job(
                task_id, owner_id, template=template, content_revision=content_revision,
                expected_summary_md=item.get("summary_md") or "",
                total_steps=int(workload["total_steps"]),
                active_limit=SUMMARY_ACTIVE_LIMIT_PER_USER,
                global_limit=SUMMARY_QUEUE_LIMIT,
            )
        except ValueError as exc:
            status = 429 if "已有一个长视频" in str(exc) or "队列已满" in str(exc) else 409
            raise HTTPException(status, str(exc)) from exc
        if created:
            # ai_config is captured only by this in-memory closure.  The job and evidence tables
            # contain no key, authorization header or provider response metadata.
            _summary_executor.submit(_run_summary_job, job["id"], dict(ai_config))
        return JSONResponse({"job": job, "background": True, "created": created}, status_code=202)
    try:
        notes = generate_notes(
            title,
            item["segments"],
            template=template,
            ai_config=ai_config,
        )
    except AIServiceError as exc:
        raise HTTPException(502, f"AI 笔记生成失败：{exc}；原有笔记未被覆盖，请检查 AI 设置后重试") from exc
    # AI 降级可能产出空章节:此时保留任务已有章节,别让「生成摘要」把已生成的好章节清成空
    if not notes.get("chapters"):
        notes["chapters"] = item.get("chapters") or []
    updated = update_task(
        task_id, expected_owner_id=owner_id, expected_content_revision=content_revision,
        expected_summary_md=item.get("summary_md") or "",
        chapters=notes["chapters"], summary_md=notes["summary_md"], mindmap={},
    )
    if not updated:
        _raise_write_conflict(owner_id, "字幕或笔记已被修改，本次生成基于旧内容，未保存；请重新生成")
    return {**notes, **_derivative_meta(updated)}


@app.patch("/api/tasks/{task_id}/summary")
def task_summary_update(task_id: str, payload: SummaryUpdateInput, request: Request) -> dict:
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success":
        raise HTTPException(409, "任务尚未成功，不能编辑笔记")
    if payload.expected_content_revision != int(item.get("content_revision") or 0):
        raise HTTPException(409, "字幕已变化，这份笔记编辑基于旧字幕，未保存；请刷新后重试")
    if payload.expected_summary_signature != _mindmap_source_signature(item.get("summary_md") or ""):
        raise HTTPException(409, "笔记已在其他页面修改，本次编辑未覆盖新版本；请刷新后重试")
    summary_md = payload.summary_md.strip()
    if not summary_md:
        raise HTTPException(400, "笔记内容不能为空")
    if len(summary_md) > 50000:
        raise HTTPException(400, "笔记内容不能超过 50000 字符")
    updated = update_task(
        task_id,
        expected_owner_id=owner_id,
        expected_content_revision=payload.expected_content_revision,
        expected_summary_md=item.get("summary_md") or "",
        summary_md=summary_md,
        mindmap={},
    )
    if not updated:
        _raise_write_conflict(owner_id, "字幕或笔记已变化，本次编辑未保存；请刷新后重试")
    return {"summary_md": updated["summary_md"], "updated_at": updated["updated_at"], **_derivative_meta(updated)}


@app.post("/api/tasks/{task_id}/translate")
def task_translate(task_id: str, payload: TranslateInput, request: Request) -> dict:
    """把一段转录片段翻成目标语言并按原索引存回。前端分批驱动(start/count),便于实时显示进度。"""
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success" or not item.get("segments"):
        raise HTTPException(409, "任务尚无成功转录，不能翻译")
    segments = item["segments"]
    content_revision = int(item.get("content_revision") or 0)
    translation_lang, _ = normalize_target_lang(payload.target_lang)
    source_language = _translation_source_matches_target(item, translation_lang)
    if source_language:
        # Do not reserve a generation, touch the cache, or require an AI key for
        # a transcript that is already in the requested language. This keeps an
        # existing user's show/hide preference entirely untouched as well.
        return {
            "skipped": True,
            "reason": "same_language",
            "source_language": source_language,
            "target": translation_lang,
            "translations": [],
            "done": True,
        }
    ai_config = _client_ai_config(request) or _shared_ai_config()
    if not ai_config:
        raise HTTPException(400, "翻译需要 AI：本站未配置共享 AI，请返回首页，在侧栏「AI 设置」中填写个人 API Key")
    # One generation owns every batch of a translate-all run.  A newer tab replaces it once;
    # older responses and older follow-up batches then both fail without reclaiming the cache.
    if not reserve_translation_generation(
        task_id,
        translation_lang,
        payload.translation_generation,
        begin_translation=payload.begin_translation,
        expected_owner_id=owner_id,
        expected_content_revision=content_revision,
    ):
        _raise_write_conflict(owner_id, "字幕或翻译操作已变化，本批次未执行；请按当前语言重新翻译")
    total = len(segments)
    start = max(0, min(payload.start, total))
    window = segments[start : start + payload.count]
    try:
        result = translate_segments(
            window, ai_config=ai_config, batch_size=payload.count, target_lang=payload.target_lang
        )
    except AIServiceError as exc:
        raise HTTPException(502, f"翻译失败：{exc}；请返回首页检查「AI 设置」中的接口地址、模型名和 Key") from exc
    window_translations = result["translations"]
    # translate_segments normalizes aliases/custom names; persist that exact result so both the
    # response and the cache identity have one canonical target-language value.
    result_lang = str(result.get("target") or translation_lang)
    if result_lang != translation_lang:
        raise HTTPException(502, "翻译服务返回了与请求不一致的目标语言")
    updated = merge_translations(
        task_id, start, window_translations, translation_lang, payload.translation_generation,
        expected_owner_id=owner_id,
        expected_content_revision=content_revision,
    )
    if not updated:
        _raise_write_conflict(owner_id, "字幕或翻译操作已变化，本次结果未保存；请按当前语言重新翻译")
    end = start + len(window_translations)
    return {
        "start": start,
        "translations": window_translations,
        "total": total,
        "done": end >= total,
        "target": translation_lang,
        "translation_generation": payload.translation_generation,
    }


@app.patch("/api/tasks/{task_id}/translation-visibility")
def task_translation_visibility_update(task_id: str, payload: TranslationVisibilityInput, request: Request) -> dict:
    """保存当前用户对该任务译文的显示/隐藏选择，不修改译文缓存。"""
    owner_id = request.state.user["id"]
    updated = update_task(
        task_id,
        expected_owner_id=owner_id,
        translation_visible=payload.translation_visible,
    )
    if not updated:
        _raise_write_conflict(owner_id, "任务状态已变化，本次显示偏好未保存；请刷新后重试")
    return {"translation_visible": updated["translation_visible"], "updated_at": updated["updated_at"]}


@app.post("/api/tasks/{task_id}/paragraphs")
def task_paragraphs(task_id: str, request: Request) -> dict:
    """AI 语义分段:LLM 只挑每段首句下标,结果存库,前端与导出共用;失败不影响现有分段。"""
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success" or not item.get("segments"):
        raise HTTPException(409, "任务尚无成功转录，不能分段")
    content_revision = int(item.get("content_revision") or 0)
    ai_config = _client_ai_config(request) or _shared_ai_config()
    if not ai_config:
        raise HTTPException(400, "智能分段需要 AI：本站未配置共享 AI，请返回首页，在侧栏「AI 设置」中填写个人 API Key")
    try:
        boundaries = semantic_paragraphs(item["segments"], ai_config=ai_config)
    except AIServiceError as exc:
        raise HTTPException(502, f"智能分段失败：{exc}；已保留现有分段") from exc
    updated = update_task(
        task_id, expected_owner_id=owner_id, expected_content_revision=content_revision,
        paragraphs=boundaries,
    )
    if not updated:
        _raise_write_conflict(owner_id, "字幕已被修改，本次分段基于旧内容，未保存；请重新分段")
    return {"paragraphs": boundaries, "count": len(boundaries)}


@app.post("/api/ai/test")
def ai_settings_test(request: Request) -> dict:
    """「AI 设置」的测试连接:用请求头里的 BYOK 配置发一次最小对话,当场验证 key/地址/模型。"""
    ai_config = _client_ai_config(request)
    shared = False
    if not ai_config:
        ai_config = _shared_ai_config()
        if not ai_config:
            raise HTTPException(400, "请先填写 API Key 再测试（本站未配置共享 AI）")
        shared = True
    started = time.monotonic()
    try:
        result = ai_connectivity_test(ai_config)
    except AIServiceError as exc:
        raise HTTPException(502, str(exc)) from exc
    result["ok"] = True
    result["shared"] = shared
    result["latency_ms"] = int((time.monotonic() - started) * 1000)
    return result


@app.post("/api/tasks/{task_id}/questions")
def task_question(task_id: str, payload: QuestionInput, request: Request) -> dict:
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success" or not item.get("segments"):
        raise HTTPException(409, "任务尚无成功转录，不能问答")
    content_revision = int(item.get("content_revision") or 0)
    thread = None
    if payload.thread_id:
        thread = get_chat_thread(payload.thread_id, task_id=task_id, owner_id=owner_id)
        if not thread:
            raise HTTPException(404, "对话不存在或已过期")
        if int(thread.get("content_revision") or 0) != content_revision:
            raise HTTPException(409, "这段对话基于旧字幕，已转为只读；请新建对话后继续提问")
    history = list_chat_messages(thread["id"], task_id=task_id, owner_id=owner_id, limit=10) if thread else []
    focus = None
    if payload.focus_time is not None or payload.focus_label:
        focus = {"time": payload.focus_time or 0, "label": payload.focus_label or "当前视频片段"}
    try:
        ai_config = _client_ai_config(request) or _shared_ai_config()
        # 保留旧扩展/测试对首次单问答函数签名的兼容；有上下文时才传新增参数。
        if history or focus:
            result = answer_question(payload.question, item["segments"], ai_config=ai_config, history=history, focus=focus)
        else:
            result = answer_question(payload.question, item["segments"], ai_config=ai_config)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    followups = [str(value)[:240] for value in result.get("followups", []) if str(value).strip()][:2]
    citations = result.get("citations", []) if isinstance(result.get("citations", []), list) else []
    turn = append_chat_turn(
        thread_id=thread["id"] if thread else None,
        task_id=task_id,
        owner_id=owner_id,
        title=payload.question[:36],
        user_content=payload.question,
        assistant_content=result["answer"],
        user_citations=[payload.focus_time] if payload.focus_time is not None else [],
        citations=citations,
        followups=followups,
        expected_content_revision=content_revision,
        retention_hours=_user_retention_hours(request.state.user),
    )
    if turn["status"] == "owner_inactive":
        raise HTTPException(403, "账号已不可用，本次问答未保存")
    if turn["status"] in {"task_missing", "task_stale"}:
        raise HTTPException(409, "字幕已被修改，本次回答基于旧内容，未保存；请重新提问")
    if turn["status"] == "thread_missing":
        raise HTTPException(409, "对话已在其他页面删除，本次问答未保存；请新建对话后重试")
    if turn["status"] == "thread_stale":
        raise HTTPException(409, "这段对话基于旧字幕，已转为只读；请新建对话后继续提问")
    thread = turn["thread"]
    return {
        **result, "followups": followups, "citations": citations,
        "thread": _public_chat_thread(thread, content_revision),
        "user_message": turn["user_message"],
        "assistant_message": turn["assistant_message"],
    }


def _public_chat_thread(thread: dict, current_content_revision: int | None = None) -> dict:
    expires = datetime.fromisoformat(thread["expires_at"]).astimezone(timezone.utc)
    remaining = max(0, int((expires - datetime.now(timezone.utc)).total_seconds()))
    source_revision = int(thread.get("content_revision") or 0)
    return {
        **thread,
        "content_revision": source_revision,
        "stale": current_content_revision is not None and source_revision != current_content_revision,
        "remaining_seconds": remaining,
        "expires_soon": remaining <= 86400,
    }


@app.get("/api/tasks/{task_id}/conversations")
def task_conversations(task_id: str, request: Request) -> dict:
    owner_id = request.state.user["id"]
    task = get_task(task_id, owner_id=owner_id)
    if not task:
        raise HTTPException(404, "任务不存在")
    cleanup_expired_chat_threads()
    revision = int(task.get("content_revision") or 0)
    return {"items": [_public_chat_thread(item, revision) for item in list_chat_threads(task_id, owner_id)],
            "retention_hours": _user_retention_hours(request.state.user)}


@app.post("/api/tasks/{task_id}/conversations")
def task_conversation_create(task_id: str, payload: ConversationInput, request: Request) -> dict:
    owner_id = request.state.user["id"]
    task = get_task(task_id, owner_id=owner_id)
    if not task:
        raise HTTPException(404, "任务不存在")
    try:
        thread = create_chat_thread(task_id, owner_id, payload.title,
                                    retention_hours=_user_retention_hours(request.state.user))
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return _public_chat_thread(thread, int(task.get("content_revision") or 0))


@app.get("/api/tasks/{task_id}/conversations/{thread_id}")
def task_conversation(task_id: str, thread_id: str, request: Request) -> dict:
    owner_id = request.state.user["id"]
    task = get_task(task_id, owner_id=owner_id)
    thread = get_chat_thread(thread_id, task_id=task_id, owner_id=owner_id)
    if not task or not thread:
        raise HTTPException(404, "对话不存在或已过期")
    return {"thread": _public_chat_thread(thread, int(task.get("content_revision") or 0)),
            "messages": list_chat_messages(thread_id, task_id=task_id, owner_id=owner_id)}


@app.delete("/api/tasks/{task_id}/conversations/{thread_id}")
def task_conversation_delete(task_id: str, thread_id: str, request: Request) -> dict:
    deleted = delete_chat_thread(thread_id, task_id=task_id, owner_id=request.state.user["id"])
    if not deleted:
        raise HTTPException(404, "对话不存在")
    return {"deleted": True}


@app.delete("/api/tasks/{task_id}/conversations")
def task_conversations_delete(task_id: str, request: Request) -> dict:
    owner_id = request.state.user["id"]
    if not get_task(task_id, owner_id=owner_id):
        raise HTTPException(404, "任务不存在")
    return {"deleted": delete_task_chat_threads(task_id, owner_id=owner_id)}


@app.get("/api/tasks/{task_id}/conversations/{thread_id}/export")
def task_conversation_export(task_id: str, thread_id: str, request: Request) -> PlainTextResponse:
    owner_id = request.state.user["id"]
    task = get_task(task_id, owner_id=owner_id)
    thread = get_chat_thread(thread_id, task_id=task_id, owner_id=owner_id)
    if not task or not thread:
        raise HTTPException(404, "对话不存在")
    messages = list_chat_messages(thread_id, task_id=task_id, owner_id=owner_id)
    lines = [f"# {thread['title']}", "", f"> 视频：{task['title']}", f"> 对话更新：{thread['updated_at']}", ""]
    if int(thread.get("content_revision") or 0) != int(task.get("content_revision") or 0):
        lines.extend(["> ⚠️ 此对话基于旧字幕版本，仅作为历史记录保留。", ""])
    for message in messages:
        lines.extend(["## 我" if message["role"] == "user" else "## AI 老师", "", message["content"], ""])
        if message.get("followups"):
            lines.extend(["**继续思考**", *[f"- {value}" for value in message["followups"]], ""])
    safe_id = "".join(char for char in thread_id if char.isalnum())[:32] or "conversation"
    return PlainTextResponse("\n".join(lines), media_type="text/markdown; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="conversation-{safe_id}.md"'})


@app.get("/api/tasks/{task_id}/export/{export_format}")
def task_export(task_id: str, export_format: str, request: Request) -> PlainTextResponse:
    item = get_task(task_id, owner_id=request.state.user["id"])
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success":
        raise HTTPException(409, "任务尚未成功，不能导出")
    try:
        content, media_type = export_content(item, export_format)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    extension = "md" if export_format.lower() == "markdown" else export_format.lower()
    safe_id = "".join(char for char in task_id if char.isalnum() or char in "-_")[:80] or "transcript"
    headers = {"Content-Disposition": f'attachment; filename="{safe_id}.{extension}"'}
    return PlainTextResponse(content, media_type=media_type, headers=headers)


def _obsidian_target_dir() -> Path | None:
    vault = os.getenv("OBSIDIAN_VAULT_DIR", "").strip()
    if not vault:
        return None
    vault_path = Path(vault).expanduser()
    if not vault_path.is_dir():
        return None
    subdir = os.getenv("OBSIDIAN_NOTES_SUBDIR", "03  资源-Resource/B站or油管视频笔记").strip().strip("/")
    target = (vault_path / subdir).resolve()
    try:
        target.relative_to(vault_path.resolve())
    except ValueError:
        return None
    return target


@app.post("/api/tasks/{task_id}/obsidian", status_code=201)
def task_to_obsidian(task_id: str, request: Request) -> dict:
    target = _obsidian_target_dir()
    if target is None:
        raise HTTPException(409, "未配置 Obsidian 库（OBSIDIAN_VAULT_DIR），此功能仅本地可用")
    item = get_task(task_id, owner_id=request.state.user["id"])
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success":
        raise HTTPException(409, "任务尚未成功，不能存入 Obsidian")
    try:
        name, content = build_obsidian_note(item)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    target.mkdir(parents=True, exist_ok=True)
    destination = target / f"{name}.md"
    counter = 2
    while destination.exists():
        destination = target / f"{name} {counter}.md"
        counter += 1
    destination.write_text(content, encoding="utf-8")
    vault_root = Path(os.getenv("OBSIDIAN_VAULT_DIR", "")).expanduser().resolve()
    return {"saved": True, "note_path": str(destination.relative_to(vault_root))}


@app.post("/api/tasks/{task_id}/retry", status_code=202)
def task_retry(task_id: str, request: Request) -> dict:
    ensure_intake_capacity(request.state.user["id"])
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "failed":
        raise HTTPException(409, "只有失败任务可以重试")
    if item["source_type"] == "demo":
        raise HTTPException(409, "演示任务没有真实媒体，不能重试")
    if item.get("imported_transcript"):
        raise HTTPException(409, "浏览器导入的字幕不能重新转录；请回到原视频页再次导入")
    if item["source_type"] == "douyin":
        raise HTTPException(409, "抖音临时音频不会保留；请从原视频页面重新导入")
    if item["source_type"] in {"upload", "xiaoe"}:
        media_path = item.get("media_path")
        if not media_path or not Path(media_path).is_file():
            message = "小鹅通临时音频已不存在，请回到原视频页重新导入" if item["source_type"] == "xiaoe" else "上传媒体已不存在，请重新上传"
            raise HTTPException(409, message)
    from storage import queue_task
    retried = queue_task(
        task_id,
        expected_owner_id=owner_id,
        expected_status="failed",
        expected_content_revision=int(item.get("content_revision") or 0),
    )
    if not retried:
        _raise_write_conflict(owner_id, "任务状态或版本已变化，本次重试未提交；请刷新后重试")
    return retried


@app.delete("/api/tasks/{task_id}", status_code=204)
def task_delete(task_id: str, request: Request) -> Response:
    owner_id = request.state.user["id"]
    if not delete_task(task_id, expected_owner_id=owner_id):
        raise HTTPException(404, "任务不存在")
    return Response(status_code=204)


@app.post("/api/tasks/demo", status_code=201)
def demo_task(request: Request) -> dict:
    """Create an honest UI seed without claiming a transcription happened."""
    task_id = uuid.uuid4().hex
    return create_task({
        "id": task_id, "owner_id": request.state.user["id"],
        "title": "演示任务（未转录）", "source_type": "demo", "source": None,
        "status": "failed", "progress": 0,
        "error": "演示种子不包含伪造转录；请上传真实媒体以生成内容。",
    })


@app.get("/tasks/{task_id}")
def detail_page(task_id: str) -> HTMLResponse:
    return render_page("detail.html")


@app.get("/")
def index() -> HTMLResponse:
    return render_page("index.html")


app.mount("/static", _FingerprintedStatic(directory=STATIC_DIR), name="static")
