from __future__ import annotations

import os
import threading
import time
import urllib.parse
import uuid
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

import auth
from media_limits import MAX_MEDIA_BYTES, MediaLimitError, ensure_disk_capacity, validate_media_size
from media_pipeline import PipelineError, validate_media, validate_public_url
from platform_urls import PlatformURLError, classify_platform_url
from summary_exports import AIServiceError, ai_connectivity_test, answer_question, build_obsidian_note, export_content, generate_notes, local_notes, semantic_paragraphs, translate_segments
from storage import (
    DATA_DIR, DB_PATH, EXPORT_DIR, ROOT, UPLOAD_DIR, capabilities, cleanup_expired_tasks,
    clear_shared_ai_config, create_task, delete_task, ensure_admin, get_shared_ai_config, get_task,
    init_db, list_tasks, list_users, merge_translations, set_shared_ai_config, update_task,
    update_user_status, worker_activity,
)

VERSION = "0.8.2"
STATIC_DIR = ROOT / "static"
RETENTION_HOURS = max(0.0, float(os.getenv("VIDEO_TRANSCRIBER_RETENTION_HOURS", "168")))
CLEANUP_INTERVAL_SECONDS = max(1.0, float(os.getenv("VIDEO_TRANSCRIBER_CLEANUP_INTERVAL_SECONDS", "3600")))
QUEUE_LIMIT = max(1, int(os.getenv("VIDEO_TRANSCRIBER_QUEUE_LIMIT", "10")))
WORKER_HEALTH_MAX_AGE_SECONDS = max(1.0, float(os.getenv("TRANSCRIBE_WORKER_HEALTH_MAX_AGE_SECONDS", "90")))
AUTH_COOKIE = "vt_session"
_AUTH_EXEMPT = {"/api/health", "/api/login", "/api/register", "/login"}
_rate_lock = threading.Lock()
_rate_attempts: dict[str, deque[float]] = defaultdict(deque)
_cleanup_stop = threading.Event()
_cleanup_lock = threading.Lock()
_cleanup_thread: threading.Thread | None = None

app = FastAPI(title="Video Transcriber", version=VERSION)


class URLTaskInput(BaseModel):
    url: str
    language: str = "auto"


class LoginInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str
    password: str


class RegisterInput(LoginInput):
    pass


class PasswordChangeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: str
    new_password: str


class UserStatusInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str


def _limited(request: Request, action: str, limit: int = 8, window: int = 300) -> bool:
    key = f"{action}:{request.client.host if request.client else 'unknown'}"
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
    if len(parts) >= 3 and parts[:2] == ["api", "tasks"] and parts[2] not in {"upload", "url", "demo"}:
        return parts[2]
    return None


def _public_user(user: dict) -> dict:
    return {key: user.get(key) for key in ("id", "email", "role", "status", "must_change_password", "created_at", "approved_at")}


@app.middleware("http")
async def auth_middleware(request: Request, call_next):
    path = request.url.path
    if path in _AUTH_EXEMPT or path.startswith("/static/"):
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
def register(payload: RegisterInput, request: Request) -> dict:
    if _limited(request, "register", limit=5, window=3600):
        raise HTTPException(429, "尝试过于频繁，请稍后重试")
    try:
        auth.register(payload.email, payload.password)
    except ValueError as exc:
        # 邮箱已注册:匿名化为“已提交”防止枚举;其余(密码太短/邮箱格式/名额已满)一律如实报 400。
        if "无法完成注册" not in str(exc):
            raise HTTPException(400, str(exc)) from exc
    return {"ok": True, "detail": "注册申请已提交，请等待管理员审核"}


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


@app.get("/api/admin/users")
def admin_users() -> list[dict]:
    return [_public_user(user) for user in list_users()]


@app.patch("/api/admin/users/{user_id}/status")
def admin_user_status(user_id: str, payload: UserStatusInput, request: Request) -> dict:
    if payload.status not in {"approved", "rejected", "disabled"}:
        raise HTTPException(400, "状态无效")
    if user_id == request.state.user["id"] and payload.status != "approved":
        raise HTTPException(400, "不能禁用当前管理员账号")
    user = update_user_status(user_id, payload.status, approved_by=request.state.user["id"])
    if not user:
        raise HTTPException(404, "用户不存在")
    return _public_user(user)


@app.post("/api/admin/users/{user_id}/reset-password")
def admin_reset_password(user_id: str, request: Request) -> dict:
    user = next((item for item in list_users() if item["id"] == user_id), None)
    if not user:
        raise HTTPException(404, "用户不存在")
    if user["role"] == "admin" and user_id != request.state.user["id"]:
        raise HTTPException(403, "不能重置其他管理员密码")
    temporary = auth.reset_password(user_id)
    return {"temporary_password": temporary, "must_change_password": True}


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
def admin_set_shared_ai(payload: SharedAIInput) -> dict:
    """站长设/改全站共享 AI。key 留空=保留原 key(便于只改模型);首次设置必须带 key。"""
    base_url = payload.base_url.strip()
    if base_url and not base_url.lower().startswith(("http://", "https://")):
        raise HTTPException(400, "接口地址要以 http:// 或 https:// 开头")
    try:
        set_shared_ai_config(payload.key, base_url, payload.model.strip())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    cfg = get_shared_ai_config()
    return {"enabled": True, "base_url": cfg["base_url"], "model": cfg["model"], "has_key": True}


@app.delete("/api/admin/shared-ai")
def admin_clear_shared_ai() -> dict:
    """站长取消全站共享 AI(清除 DB 里的配置;.env.local 若有仍作 bootstrap 兜底)。"""
    clear_shared_ai_config()
    return {"enabled": False, "base_url": "", "model": "", "has_key": False}


@app.get("/login")
def login_page() -> FileResponse:
    return FileResponse(STATIC_DIR / "login.html")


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


def _client_ai_config(request: Request) -> dict[str, str] | None:
    """读取使用者自带的 AI 配置(BYOK)。key 只在本次请求内使用,不落库不记日志。"""
    key = (request.headers.get("x-ai-key") or "").strip()
    if not key:
        return None
    base_url = (request.headers.get("x-ai-base-url") or "").strip()
    if base_url:
        import ipaddress

        parsed = urllib.parse.urlsplit(base_url)
        host = (parsed.hostname or "").lower()
        if parsed.scheme not in {"http", "https"} or not host:
            raise HTTPException(400, "AI 接口地址无效")
        # 只校验 IP 字面量与 localhost/.local;【不做 DNS 解析】——用户常在 Clash 等 Fake-IP 代理下,
        # 域名会被解析成 198.18.x 假 IP,一解析就把所有正常中转站误杀。出站方向已在 _api_request
        # 用禁止重定向的 opener 兜底(防 302 跳内网),这里对个人可信部署的残留 SSRF 风险可接受。
        bad = False
        try:
            bad = not ipaddress.ip_address(host).is_global
        except ValueError:
            bad = host in {"localhost"} or host.endswith(".local")
        if bad:
            raise HTTPException(400, "AI 接口地址不允许指向本机或内网")
    return {
        "key": key,
        "base_url": base_url,
        "model": (request.headers.get("x-ai-model") or "").strip(),
    }


def _effective_ai_config(request: Request) -> dict[str, str] | None:
    """统一 AI 配置优先级：个人 BYOK > 数据库共享配置 > 环境变量兜底。"""
    return _client_ai_config(request) or _shared_ai_config()


def ensure_intake_capacity() -> None:
    from storage import count_active_tasks

    if count_active_tasks() >= QUEUE_LIMIT:
        raise HTTPException(429, f"转录队列已满（{QUEUE_LIMIT} 个进行中），请稍后再试")
    try:
        ensure_disk_capacity(DATA_DIR)
    except MediaLimitError as exc:
        raise HTTPException(507, str(exc)) from exc


class QuestionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=4000)


class SegmentUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str


class SummaryUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    summary_md: str


class TranslateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: int = Field(default=0, ge=0)
    count: int = Field(default=16, ge=1, le=50)


def run_cleanup_once(now: datetime | None = None) -> dict:
    current = now or datetime.now(timezone.utc)
    cutoff = current - timedelta(hours=RETENTION_HOURS)
    return cleanup_expired_tasks(cutoff)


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
    if not caps["yt_dlp"]:
        gates.append("安装 requirements.txt 中锁定的 yt-dlp 以启用 YouTube/抖音公开链接")
    if not caps["ffmpeg"]:
        gates.append("安装 ffmpeg 以启用媒体转换与平台音频处理")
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
    expected_workers = max(1, min(3, int(os.getenv("TRANSCRIBE_WORKERS", "1"))))
    activity = worker_activity(WORKER_HEALTH_MAX_AGE_SECONDS)
    activity["expected_workers"] = expected_workers
    activity["ok"] = activity["active_workers"] >= expected_workers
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
def tasks_index(request: Request) -> list[dict]:
    return list_tasks(owner_id=request.state.user["id"])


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
def task_detail(task_id: str) -> dict:
    item = get_task(task_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    return item


@app.patch("/api/tasks/{task_id}/segments/{segment_index}")
def task_segment_update(task_id: str, segment_index: int, payload: SegmentUpdateInput) -> dict:
    item = get_task(task_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success":
        raise HTTPException(409, "任务尚未成功，不能编辑片段")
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
    updated = update_task(task_id, segments=segments, translations=translations)
    if not updated:
        raise HTTPException(404, "任务不存在")
    return {"segment": updated["segments"][segment_index], "updated_at": updated["updated_at"]}


@app.get("/api/tasks/{task_id}/media")
def task_media(task_id: str) -> FileResponse:
    item = get_task(task_id)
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
    ensure_intake_capacity()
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
def url_task(payload: URLTaskInput, request: Request) -> dict:
    ensure_intake_capacity()
    from bilibili_source import BiliError, validate_bilibili_url

    task_id = uuid.uuid4().hex
    try:
        source_type, url = classify_platform_url(payload.url)
    except PlatformURLError as exc:
        raise HTTPException(400, str(exc)) from exc
    if source_type == "bilibili":
        try:
            url = validate_bilibili_url(url)
        except BiliError as exc:
            raise HTTPException(400, str(exc)) from exc
    else:
        try:
            url = validate_public_url(url)
        except PipelineError as exc:
            raise HTTPException(400, str(exc)) from exc
    title = {
        "youtube": "YouTube 视频（解析中…）",
        "bilibili": "B 站视频（解析中…）",
        "douyin": "抖音视频（解析中…）",
    }[source_type]
    item = create_task({
        "id": task_id, "owner_id": request.state.user["id"], "title": title[:180],
        "source_type": source_type, "source": url, "status": "pending", "language": payload.language,
    })
    return item


@app.post("/api/tasks/{task_id}/summary")
def task_summary(task_id: str, request: Request, template: str = "general", scope: str = "all") -> dict:
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success" or not item.get("segments"):
        raise HTTPException(409, "任务尚无成功转录，不能生成")
    title = item.get("title") or "转录总结"
    if scope == "chapters":
        # 只重算章节(确定性本地算法),绝不动用户可能手改过的笔记正文 summary_md
        try:
            notes = local_notes(title, item["segments"], template=template)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        update_task(task_id, expected_owner_id=owner_id, chapters=notes["chapters"])
        return notes
    notes = generate_notes(title, item["segments"], template=template, ai_config=_effective_ai_config(request))
    updated = update_task(
        task_id, expected_owner_id=owner_id,
        chapters=notes["chapters"], summary_md=notes["summary_md"],
    )
    if not updated:
        raise HTTPException(404, "任务不存在")
    return notes


@app.patch("/api/tasks/{task_id}/summary")
def task_summary_update(task_id: str, payload: SummaryUpdateInput, request: Request) -> dict:
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success":
        raise HTTPException(409, "任务尚未成功，不能编辑笔记")
    summary_md = payload.summary_md.strip()
    if not summary_md:
        raise HTTPException(400, "笔记内容不能为空")
    if len(summary_md) > 50000:
        raise HTTPException(400, "笔记内容不能超过 50000 字符")
    updated = update_task(task_id, expected_owner_id=owner_id, summary_md=summary_md)
    if not updated:
        raise HTTPException(404, "任务不存在")
    return {"summary_md": updated["summary_md"], "updated_at": updated["updated_at"]}


@app.post("/api/tasks/{task_id}/translate")
def task_translate(task_id: str, payload: TranslateInput, request: Request) -> dict:
    """把一段转录片段翻成中文并按原索引存回。前端分批驱动(start/count),便于实时显示进度。"""
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success" or not item.get("segments"):
        raise HTTPException(409, "任务尚无成功转录，不能翻译")
    ai_config = _effective_ai_config(request)
    if not ai_config and not _shared_ai_enabled():
        raise HTTPException(400, "翻译需要 AI：本站未配置共享 AI，请在「AI 设置」里填写你自己的 API key")
    segments = item["segments"]
    total = len(segments)
    start = max(0, min(payload.start, total))
    window = segments[start : start + payload.count]
    try:
        result = translate_segments(window, ai_config=ai_config, batch_size=payload.count)
    except AIServiceError as exc:
        raise HTTPException(502, f"翻译失败：{exc}；请检查「AI 设置」里的接口地址、模型名和 key") from exc
    window_translations = result["translations"]
    updated = merge_translations(task_id, start, window_translations, expected_owner_id=owner_id)
    if not updated:
        raise HTTPException(404, "任务不存在")
    end = start + len(window_translations)
    return {"start": start, "translations": window_translations, "total": total, "done": end >= total}


@app.post("/api/tasks/{task_id}/paragraphs")
def task_paragraphs(task_id: str, request: Request) -> dict:
    """AI 语义分段:LLM 只挑每段首句下标,结果存库,前端与导出共用;失败不影响现有分段。"""
    owner_id = request.state.user["id"]
    item = get_task(task_id, owner_id=owner_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success" or not item.get("segments"):
        raise HTTPException(409, "任务尚无成功转录，不能分段")
    ai_config = _effective_ai_config(request)
    if not ai_config and not _shared_ai_enabled():
        raise HTTPException(400, "智能分段需要 AI：本站未配置共享 AI，请在「AI 设置」里填写你自己的 API key")
    try:
        boundaries = semantic_paragraphs(item["segments"], ai_config=ai_config)
    except AIServiceError as exc:
        raise HTTPException(502, f"智能分段失败：{exc}；已保留现有分段") from exc
    updated = update_task(task_id, expected_owner_id=owner_id, paragraphs=boundaries)
    if not updated:
        raise HTTPException(404, "任务不存在")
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
    item = get_task(task_id, owner_id=request.state.user["id"])
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "success" or not item.get("segments"):
        raise HTTPException(409, "任务尚无成功转录，不能问答")
    try:
        return answer_question(payload.question, item["segments"], ai_config=_effective_ai_config(request))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/tasks/{task_id}/export/{export_format}")
def task_export(task_id: str, export_format: str) -> PlainTextResponse:
    item = get_task(task_id)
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
def task_to_obsidian(task_id: str) -> dict:
    target = _obsidian_target_dir()
    if target is None:
        raise HTTPException(409, "未配置 Obsidian 库（OBSIDIAN_VAULT_DIR），此功能仅本地可用")
    item = get_task(task_id)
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
def task_retry(task_id: str) -> dict:
    ensure_intake_capacity()
    item = get_task(task_id)
    if not item:
        raise HTTPException(404, "任务不存在")
    if item["status"] != "failed":
        raise HTTPException(409, "只有失败任务可以重试")
    if item["source_type"] == "demo":
        raise HTTPException(409, "演示任务没有真实媒体，不能重试")
    if item["source_type"] == "upload":
        media_path = item.get("media_path")
        if not media_path or not Path(media_path).is_file():
            raise HTTPException(409, "上传媒体已不存在，请重新上传")
    from storage import queue_task
    retried = queue_task(task_id)
    if not retried:
        raise HTTPException(404, "任务不存在")
    return retried


@app.delete("/api/tasks/{task_id}", status_code=204)
def task_delete(task_id: str) -> Response:
    if not delete_task(task_id):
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
def detail_page(task_id: str) -> FileResponse:
    return FileResponse(STATIC_DIR / "detail.html")


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
