"""FastAPI application assembly, middleware, lifecycle, and dependency wiring."""

from __future__ import annotations

import hashlib
import logging
import os
import re
import threading
import urllib.parse
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from starlette.routing import Route

from videotranscriber.domain.media_limits import (
    MAX_MEDIA_BYTES, MAX_MEDIA_DURATION_SECONDS, MIN_FREE_BYTES, MediaLimitError, ensure_disk_capacity,
    validate_media_size,
)
from videotranscriber.services.transcription import validate_media, validate_public_url
from videotranscriber.api.routes.admin import AdminRouteDependencies, build_admin_router
from videotranscriber.api.routes.auth import AuthRouteDependencies, build_auth_router
from videotranscriber.api.routes.intake import (
    IntakeRouteDependencies, build_intake_router, url_intake_dependencies,
)
from videotranscriber.api.mcp import MCP_PATH, McpDependencies, McpEndpoint
from videotranscriber.api.routes.mcp_tokens import build_mcp_tokens_router
from videotranscriber.api.routes.core import CoreRouteDependencies, build_core_router
from videotranscriber.api.routes.content import (
    ContentRouteDependencies,
    build_content_router,
    locally_detect_same_language,
    run_summary_job,
)
from videotranscriber.api.routes.conversations import ConversationRouteDependencies, build_conversation_router
from videotranscriber.api.routes.system import SystemRouteDependencies, build_system_router
from videotranscriber.api.routes.extension import ExtensionRouteDependencies, build_extension_router
from videotranscriber.infrastructure.runtime import (
    DATA_DIR, DB_PATH, EXPORT_DIR, UPLOAD_DIR, capabilities, init_db, worker_activity,
)
from videotranscriber.infrastructure import storage as storage_repository
from videotranscriber.integrations.platform_urls import classify_platform_url, extract_platform_url, platform_source_key
from videotranscriber.repositories.accounts import (
    adopt_orphan_tasks, cleanup_expired_audit, ensure_admin, find_usable_admin, get_user,
    peek_invite, purge_expired_sessions, set_user_retention_days,
)
from videotranscriber.repositories import accounts as accounts_repository
from videotranscriber.repositories import settings as settings_repository
from videotranscriber.repositories import tasks as tasks_repository
from videotranscriber.repositories.content_jobs import (
    claim_summary_job, complete_summary_job, fail_summary_job, get_summary_evidence,
    heartbeat_summary_job, latest_summary_job, merge_translations, reserve_summary_job,
    reserve_translation_generation, save_summary_evidence, update_summary_job_progress,
)
from videotranscriber.repositories.conversations import (
    append_chat_turn, cleanup_expired_chat_threads, create_chat_thread, delete_chat_thread,
    delete_task_chat_threads, get_chat_thread, list_chat_messages, list_chat_threads,
)
from videotranscriber.repositories.settings import get_shared_ai_config
from videotranscriber.services import model_access, user_models, model_urls
from videotranscriber.api.routes.model_settings import build_model_settings_router
from videotranscriber.api.routes.notifications import build_notifications_router
from videotranscriber.repositories.tasks import (
    cleanup_expired_tasks, clear_import_token, create_import_token, create_task,
    delete_finished_tasks, delete_task, find_task_by_source, get_task, has_import_token,
    list_task_digests, list_task_summaries, list_tasks, sweep_orphan_uploads, update_task,
    user_id_for_import_token, user_storage_summary,
)
from videotranscriber.services import abuse
from videotranscriber.services import mcp_tokens
from videotranscriber.services import authentication as auth
from videotranscriber.services.ai import AIServiceError, ai_connectivity_test
from videotranscriber.services.exports import build_obsidian_note, export_content
from videotranscriber.services.notes import (
    classify_notes_summary, generate_notes, local_notes, notes_workload, semantic_paragraphs,
)
from videotranscriber.services.questions import answer_question
from videotranscriber.services.transcript_import import normalize_segments, parse_transcript_text
from videotranscriber.services.translations import normalize_target_lang, translate_segments
from videotranscriber.web.static_site import STATIC_DIR, asset_url, mount_static, router as static_site_router

LOGGER = logging.getLogger("videotranscriber.web")

VERSION = "0.26.0"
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
    # /next/* 现在只是通往正式地址的 302 兼容跳转,但这条豁免必须留着:
    # 中间件跑在路由之前,不豁免的话匿名访问 /next/login 会先被弹到
    # /login?next=/next/login,登录后再跳一次,凭空多一跳。其余 /next/* 一律
    # 走下面的登录判定,和同名正式路由保持完全一致的鉴权语义。
    "/next/login",
    "/api/tasks/url", "/api/tasks/lookup", "/api/tasks/status", "/api/tasks/transcript-import",
    "/api/tasks/douyin-audio-import", "/api/tasks/xiaoe-audio-import",
    # MCP 端点自己做令牌鉴权与限流(见 api/mcp.py),而且刻意不认登录 cookie。
    MCP_PATH,
}


class _LimiterResetHandle:
    """测试与本地调试复位限流状态的入口。

    这个名字是历史包袱:限流器本体已经搬进 `services/abuse.py`(有键数上限、
    分维度、会算 Retry-After),但几十个测试文件里写的都是
    `app_module._rate_attempts.clear()`。保留同一个名字、同一句调用,
    让「清空限流」在每一个调用点仍然是它字面上的意思。
    """

    def clear(self) -> None:
        abuse.reset()

    def __len__(self) -> int:
        return abuse.snapshot()["tracked_keys"]


_rate_lock = threading.Lock()  # 真正的互斥在 abuse 模块内部;这里只为兼容旧测试的 with 语句。
_rate_attempts = _LimiterResetHandle()
_cleanup_stop = threading.Event()
_cleanup_lock = threading.Lock()
_cleanup_thread: threading.Thread | None = None
_summary_executor = ThreadPoolExecutor(max_workers=SUMMARY_WORKERS, thread_name_prefix="summary")
_summary_runner_id = f"web-{os.getpid()}-{uuid.uuid4().hex[:8]}"

app = FastAPI(title="Video Transcriber", version=VERSION)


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


def _guard(
    request: Request,
    action: str,
    *,
    identity: str = "",
    ip_rule: abuse.Rule | None = None,
    identity_rule: abuse.Rule | None = None,
    global_rule: abuse.Rule | None = None,
    kind: str = "",
) -> None:
    """过一次滥用闸门,不通过就抛 429。

    维度和阈值都定义在 `services/abuse.py`。这里只做一件事:把「还要等多久」
    翻译成 `Retry-After`。前端的限流状态机会照着这个值倒数(见
    frontend/src/auth/authState.ts),没有它就只能编一个秒数,编短了用户点下去
    又是一个 429,编长了白等——两种都是在骗人。
    """
    decision = abuse.check(
        action,
        ip=_client_ip(request),
        identity=identity,
        ip_rule=ip_rule,
        identity_rule=identity_rule,
        global_rule=global_rule,
        kind=kind,
    )
    if decision.allowed:
        return
    raise HTTPException(
        429,
        "尝试过于频繁，请稍后重试",
        headers={"Retry-After": str(max(1, int(decision.retry_after + 0.999)))},
    )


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
    # /next/tasks/<id> 与 /tasks/<id> 指向同一个任务,归属校验不能因为多了一层前缀就漏掉。
    # 即便 /next/tasks/<id> 已经只是一条 302,这里也不能删:中间件在重定向之前
    # 执行,剥掉这段就等于给了一个绕过归属校验的 /next/ 前缀。
    if parts[:1] == ["next"]:
        parts = parts[1:]
    if len(parts) >= 2 and parts[0] == "tasks":
        return parts[1]
    if len(parts) >= 3 and parts[:2] == ["api", "tasks"] and parts[2] not in {
        "upload", "url", "demo", "transcript-import", "douyin-audio-import", "xiaoe-audio-import",
    }:
        return parts[2]
    return None


def _canonical_next(path: str) -> str:
    """匿名重定向里 `next=` 的落点：把 /next 前缀映射成它对应的正式地址。

    /next/* 已经退成 302 兼容跳转（旧邮件、旧书签还指着它）。原样把
    `/next/tasks/<id>` 塞进 `next=`，用户登录后会先落到 /next/tasks/<id>，
    再被 302 送去 /tasks/<id> —— 白白多一跳，而且中途那一次跳转在地址栏里
    一闪而过，看起来像是页面自己弹了一下。

    这里只改**重定向的落点**。/next/* 本身不进 _AUTH_EXEMPT：它必须继续
    走完整的鉴权与归属校验（见 _task_id_from_path 与 /next/admin 那道站长门），
    否则 /next/ 就成了一个绕过校验的前缀。
    """
    if path == "/next":
        return "/"
    if path.startswith("/next/"):
        return path[len("/next") :]
    return path


def _public_user(user: dict) -> dict:
    return {key: user.get(key) for key in ("id", "email", "role", "status", "must_change_password", "retention_days", "created_at", "approved_at")}


_WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _account_budget(request: Request, user: dict) -> JSONResponse | None:
    """登录之后的那道闸:这个**账号**这一分钟是不是敲得太狠了。

    边缘按 IP 挡,挡不到已经登录进来的账号——它换一条家宽就是新 IP,拿的却是
    同一张会话票。站内唯一还认得出它的维度就是 user id,所以这道闸放在这里,
    在鉴权之后、任何业务查询之前:被挡下来的请求一次数据库都不碰。

    阈值刻意放得很松(见 abuse.ACCOUNT_REQUESTS 的推算):正常人开四个标签页
    满打满算 ~200 次/分钟,而脚本要跑出效果必须比这高一个数量级。
    """
    identity = str(user.get("id") or "")
    if not identity:
        return None
    action = "account-write" if request.method in _WRITE_METHODS else "account-request"
    rule = abuse.ACCOUNT_WRITES if request.method in _WRITE_METHODS else abuse.ACCOUNT_REQUESTS
    decision = abuse.check(action, identity=identity, identity_rule=rule, kind="account-budget")
    if decision.allowed:
        return None
    retry_after = str(max(1, int(decision.retry_after + 0.999)))
    return JSONResponse(
        {"detail": "操作过于频繁，请稍后再试"},
        status_code=429,
        headers={"Retry-After": retry_after},
    )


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
        return RedirectResponse(
            f"/login?next={urllib.parse.quote(_canonical_next(path))}", status_code=302
        )
    request.state.user = user
    if user["status"] != "approved":
        return JSONResponse({"detail": "账号尚未获准使用"}, status_code=403)
    over_budget = _account_budget(request, user)
    if over_budget is not None:
        return over_budget
    if user["must_change_password"] and path not in {"/api/me", "/api/logout", "/api/change-password"}:
        if path.startswith("/api/"):
            return JSONResponse({"detail": "必须先修改临时密码"}, status_code=403)
        next_path = urllib.parse.quote(path)
        return RedirectResponse(f"/login?mode=change&next={next_path}", status_code=302)
    if path.startswith("/api/admin/") and user["role"] != "admin":
        return JSONResponse({"detail": "需要管理员权限"}, status_code=403)
    # The console shell itself must be gated too.  Without this a非 admin could open /admin
    # and see an empty scaffold whose every request then fails with 403.
    # /next/admin 同样列在这里:它虽然只是一条 302,但中间件先于路由执行,
    # 少了它就等于开了一个绕过站长门的前缀。
    if path in {"/admin", "/next/admin"} and user["role"] != "admin":
        return RedirectResponse("/", status_code=302)
    task_id = _task_id_from_path(path)
    if task_id and not get_task(task_id, owner_id=user["id"]):
        if path.startswith("/api/"):
            return JSONResponse({"detail": "任务不存在"}, status_code=404)
        return RedirectResponse("/", status_code=302)
    return await call_next(request)


# ── 浏览器侧的防护头 ─────────────────────────────────────────────────
# 生产的 nginx 站点配置里**一条 add_header 都没有**(2026-09-16 实测),所以这些
# 头必须由应用自己发:跟着代码走的防护才不会因为哪天换了反代就静默消失。
#
# CSP 的白名单不是抄来的通用模板,每一项都对应代码里一处真实加载:
#   · cdn.jsdelivr.net —— 小鹅通画面要的 hls.js(按需加载,带 SRI,见 player/hls.ts);
#   · www.youtube.com  —— 官方 iframe_api 脚本 + 播放器 iframe(本站不抓 YouTube 媒体);
#   · player.bilibili.com / open.douyin.com —— 两个官方播放器 iframe;
#   · encrypt-k-vod.xet.tech —— 小鹅通签名画面地址,hls.js 直接从浏览器取(见 sources.ts);
#   · 'unsafe-inline' 只给 style —— React 的 style={{…}} 会落成行内属性;
#     script 这一侧没有任何 inline,产物 HTML 里只有 <script src>(已核对四个页面)。
# 加一个新的外部地址之前,先确认它真的在代码里被加载,否则这份白名单会慢慢
# 退化成「什么都允许」。
_CSP = "; ".join((
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self' https://cdn.jsdelivr.net https://www.youtube.com https://s.ytimg.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' blob: https://encrypt-k-vod.xet.tech",
    "connect-src 'self' https://encrypt-k-vod.xet.tech",
    "worker-src 'self' blob:",
    "frame-src https://player.bilibili.com https://open.douyin.com "
    "https://www.youtube.com https://www.youtube-nocookie.com",
))
# 只关掉本站根本不用的能力。**不要**往里加 fullscreen 或 autoplay:
# 三个平台的播放器 iframe 都要用,写进去就是自己把播放器按坏。
_PERMISSIONS_POLICY = ", ".join((
    "camera=()", "microphone=()", "geolocation=()", "payment=()",
    "usb=()", "midi=()", "serial=()", "bluetooth=()",
))


def _csp_header_name() -> str:
    """出问题时的逃生口:置 1 即只上报不拦截,改一个环境变量重启就行,不必等发版。"""
    if os.getenv("VIDEO_TRANSCRIBER_CSP_REPORT_ONLY", "").strip().lower() in {"1", "true", "yes", "on"}:
        return "content-security-policy-report-only"
    return "content-security-policy"


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    """给每一个响应盖上防护头——包括鉴权中间件自己短路掉的 401/403/429。

    注册在 auth_middleware **之后**,所以它包在外层;否则被鉴权挡下的响应
    (登录页重定向、429)会一条头都没有,而那恰恰是被攻击时最常见的响应。
    """
    response = await call_next(request)
    response.headers.setdefault("x-content-type-options", "nosniff")
    response.headers.setdefault("x-frame-options", "DENY")
    response.headers.setdefault("referrer-policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("permissions-policy", _PERMISSIONS_POLICY)
    response.headers.setdefault(_csp_header_name(), _CSP)
    # HSTS 只在确实走 HTTPS 时发。明文部署(本机 8765)发了等于把自己锁死:
    # 浏览器会记住「这个主机只许 https」,而本机根本没有证书。
    # 不加 includeSubDomains —— 本站没有子域,加了只是把风险扩到别人的站点上。
    proto = (request.headers.get("x-forwarded-proto", "").split(",")[0].strip() or request.url.scheme)
    if proto == "https":
        response.headers.setdefault("strict-transport-security", "max-age=31536000")
    return response


# ── gzip:文本产物压,媒体流不压 ────────────────────────────────────────
# 首屏是 Vite 产物(HTML + 一堆 JS/CSS),压不压差一个数量级:实测首屏传输
# 551KB → 172KB。minimum_size=1024 是因为本站几乎所有 JSON 响应都在 1KB 以下,
# 压它们只换来一个 gzip 头和一次 CPU。
#
# ⚠ 必须自己排除媒体,不能指望中间件替你判断:starlette 0.49 的 GZipMiddleware
# 只按 Accept-Encoding 决定压不压,Content-Type 那一侧只排除 text/event-stream
# (DEFAULT_EXCLUDED_CONTENT_TYPES),video/* 与 audio/* 一样会被压。落到
# /api/tasks/{id}/media 这条 FileResponse 上有两个后果:
#   1. 已经是压缩容器的 mp4/m4a 再压一遍,只烧 CPU,体积几乎不变;
#   2. 更要命的是 Range —— FileResponse 分块发,走的是中间件的流式分支,
#      Content-Length 会被删掉、补上 Content-Encoding: gzip。播放器拿 206 +
#      Content-Range 去拼字节区间,再叠一层内容编码,拖动进度条就会错位。
# 所以这里按「路径是媒体」或「请求带 Range」两条件直接绕过压缩。
_MEDIA_PATH_RE = re.compile(r"^/api/tasks/[^/]+/media/?$")


class SelectiveGZipMiddleware(GZipMiddleware):
    """GZipMiddleware,但媒体流与任何 Range 请求原样放行(理由见上方注释)。"""

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http":
            has_range = any(name == b"range" for name, _ in scope.get("headers") or ())
            if has_range or _MEDIA_PATH_RE.match(scope.get("path", "")):
                await self.app(scope, receive, send)
                return
        await super().__call__(scope, receive, send)


# 放在 auth_middleware **之后**注册,于是 gzip 是最外层:鉴权照常在里面跑,
# 压缩只是对最终响应体再包一层,两者互不影响顺序。
app.add_middleware(SelectiveGZipMiddleware, minimum_size=1024)


app.include_router(build_auth_router(AuthRouteDependencies(
    auth_service=auth,
    guard=_guard,
    cookie_secure=_cookie_secure,
    public_user=_public_user,
    peek_invite=peek_invite,
    cookie_name=AUTH_COOKIE,
)))
app.include_router(static_site_router)
app.include_router(build_extension_router(ExtensionRouteDependencies(settings=settings_repository)))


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
    return model_urls.host_points_internal(host)


app.include_router(build_admin_router(AdminRouteDependencies(
    accounts=accounts_repository,
    tasks=tasks_repository,
    settings=settings_repository,
    shared_ai_config=lambda: _shared_ai_config(),
    ai_connectivity_test=lambda *args, **kwargs: ai_connectivity_test(*args, **kwargs),
    auth_service=auth,
    public_user=_public_user,
    worker_health=_worker_health,
    host_points_internal=_host_points_internal,
    version=VERSION,
    queue_limit=QUEUE_LIMIT,
    per_user_limit=TRANSCRIBE_ACTIVE_LIMIT_PER_USER,
    data_dir=DATA_DIR,
    min_free_bytes=MIN_FREE_BYTES,
    abuse_snapshot=abuse.snapshot,
)))


def _client_ai_config(request: Request) -> dict[str, str] | None:
    """读取使用者自带的 AI 配置(BYOK)。key 只在本次请求内使用,不落库不记日志。"""
    key = (request.headers.get("x-ai-key") or "").strip()
    if not key:
        return user_models.get_user_ai_config(str(request.state.user["id"]))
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


def _request_shared_ai_config(request: Request):
    return _shared_ai_config() if model_access.shared_allowed(request.state.user["id"]) else None


app.include_router(build_model_settings_router(
    shared_ai_available=model_access.shared_ai_available,
    ai_connectivity_test=lambda config: ai_connectivity_test(config),
    guard=_guard,
))
app.include_router(build_notifications_router())


def ensure_intake_capacity(owner_id: str | None = None) -> None:
    """收任务前的三道闸:全局队列、每人配额、磁盘水位。

    每人配额放在全局之后:先确认服务器还吃得下,再确认这个人没有占过头。
    """
    from videotranscriber.infrastructure.storage import count_active_tasks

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


def _disk_has_headroom() -> bool:
    """磁盘水位这一道闸现在还放不放行。

    `ensure_intake_capacity` 里磁盘和队列是同一道闸的三个条件,但队列满会在提交前
    就把按钮禁用,磁盘满却只能等提交后回 507——同样是「提交不了」,两种表现不一致。
    这里把同一个判定以布尔形式暴露给 `/api/capacity`,让前端能用同一道闸挡住。

    ⚠ 只回布尔值。剩余字节数、分区名、DATA_DIR 的绝对路径都不跨出这个函数。
    """
    try:
        ensure_disk_capacity(DATA_DIR)
    except MediaLimitError:
        return False
    return True


def _raise_write_conflict(owner_id: str, detail: str) -> None:
    owner = get_user(owner_id)
    if not owner or owner.get("status") != "approved":
        raise HTTPException(403, "账号已不可用，本次操作未保存")
    raise HTTPException(409, detail)


def run_cleanup_once(now: datetime | None = None) -> dict:
    current = now or datetime.now(timezone.utc)
    result = cleanup_expired_tasks(current)
    result["expired_conversations_removed"] = cleanup_expired_chat_threads(current)
    result["orphan_uploads_removed"] = sweep_orphan_uploads()
    result["expired_audit_removed"] = cleanup_expired_audit(current)
    # 过期/已吊销的会话行原来只增不减:每次登录、每次改密码都留一行,一条也不删。
    # 鉴权要在这张表里查,让它无限长大等于给自己加一道越来越慢的门。
    result["expired_sessions_removed"] = purge_expired_sessions(now=current)
    return result


def _user_retention_hours(user: dict) -> int:
    return max(1, int(user.get("retention_days") or 7)) * 24


def _cleanup_loop() -> None:
    while not _cleanup_stop.wait(CLEANUP_INTERVAL_SECONDS):
        run_cleanup_once()


def start_cleanup_worker() -> None:
    global _cleanup_thread
    with _cleanup_lock:
        if _cleanup_thread is not None and _cleanup_thread.is_alive():
            return
        _cleanup_stop.clear()
        _cleanup_thread = threading.Thread(target=_cleanup_loop, name="cleanup", daemon=True)
        _cleanup_thread.start()


def stop_cleanup_worker() -> None:
    global _cleanup_thread
    _cleanup_stop.set()
    thread = _cleanup_thread
    if thread is not None and thread.is_alive():
        thread.join(timeout=min(CLEANUP_INTERVAL_SECONDS + 1.0, 5.0))
    _cleanup_thread = None


ADMIN_EMAIL_FALLBACK = "admin@localhost"


def _admin_email_source(admin_email: str, *, from_env: bool) -> str:
    """把「这个邮箱是哪来的」说清楚:是环境变量写错了,还是压根没配走了默认回退。"""
    if from_env:
        return f"环境变量 VIDEO_TRANSCRIBER_ADMIN_EMAIL={admin_email!r} 不是一个能用来登录的邮箱"
    return (
        f"没有设置 VIDEO_TRANSCRIBER_ADMIN_EMAIL,回退到了默认值 {ADMIN_EMAIL_FALLBACK!r},"
        "而这个默认值本身就不是一个能用来登录的邮箱"
    )


def _bootstrap_admin(admin_email: str, admin_password: str, *, from_env: bool) -> None:
    """按环境变量确保站长账号存在。

    邮箱不合法(或压根没配、回退到了 `admin@localhost`)时分两种情况,**判据是库里
    有没有一个真的能登进去的站长账号**:

    * 库里没有 —— 这是全新部署。放行只会建出一个「建得成、永远登不进」的废账号
      (登录路径的 `normalize_email` 要求域名带点号,`admin@localhost` 永远匹配不
      上),用户在页面上只看得到「邮箱或密码不正确」。这里**拒绝启动**,一行都不建。
    * 库里已经有 —— 这是一个已经在正常服务、站长也登得进去的老实例。它从来没用到
      过这个环境变量,不该因为它重启不起来。降级成一条**足够醒目**的警告,照常启动。

    降级只是「不建新号」,不是「少做事」:``ensure_admin`` 的另一项职责——把
    ``owner_id IS NULL`` 的历史任务认领到站长名下——在降级分支里照常执行。
    """
    try:
        auth.normalize_email(admin_email)
    except ValueError as exc:
        existing = find_usable_admin()
        source = _admin_email_source(admin_email, from_env=from_env)
        if existing is None:
            raise RuntimeError(
                f"站长账号无法创建,已拒绝启动。{source}。{exc} "
                "请把 VIDEO_TRANSCRIBER_ADMIN_EMAIL 改成一个真实可用的邮箱后重启。"
            ) from exc
        LOGGER.warning(
            "【站长账号配置需要修复,服务已照常启动】%s。"
            "本次启动沿用数据库里已有的站长账号 %s:没有创建新账号,也没有改动任何账号的密码。"
            "请尽快把 .env 里的 VIDEO_TRANSCRIBER_ADMIN_EMAIL 改成你本人正在使用的真实邮箱"
            "(域名必须带点号;admin@localhost、admin@server 这类地址建得出账号却永远登不进去,"
            "配置模板里留的占位邮箱同样进不去,不要照抄),"
            "改完重启服务。提醒:换到一台还没有这个数据库的新机器时,同样的配置会直接启动失败。",
            source,
            existing["email"],
        )
        # 降级的是「建号」,不是 ensure_admin 的全部职责:无主任务照样要认领。
        adopt_orphan_tasks(existing["id"])
        return

    try:
        ensure_admin(admin_email, auth.hash_password(admin_password))
    except ValueError as exc:
        # 邮箱本身已经过校验,走到这里说明是别的冲突(例如该邮箱已被普通用户占用)。
        # 这类冲突不在降级范围内:它是操作者**明确写了**一个用不了的邮箱,继续保持 fail-closed。
        raise RuntimeError(
            f"站长账号无法创建,已拒绝启动。环境变量 VIDEO_TRANSCRIBER_ADMIN_EMAIL={admin_email!r}。{exc} "
            "请把 VIDEO_TRANSCRIBER_ADMIN_EMAIL 改成一个真实可用的邮箱后重启。"
        ) from exc


def _warn_unreachable_accounts() -> None:
    """只读体检:数据库里若还留着登不进去的历史账号,启动时说清楚,但**不动它们**。

    这些账号是在修复之前建出来的(建号不校验、登录校验)。删号会连带删掉名下的任务、
    媒体和导出文件,那是用户的数据,处置方式必须由用户决定;这里只负责让他知道。
    """
    try:
        stale = auth.unreachable_accounts()
    except Exception:  # noqa: BLE001 - 体检失败绝不能拖垮启动
        return
    if not stale:
        return
    LOGGER.warning(
        "检测到 %d 个永远登不进去的历史账号(邮箱未经规范化就入库):%s。"
        "现已不会再产生这类账号。存量数据未做任何改动,请自行决定是删除还是保留;"
        "需要新的可登录账号时,用一个合法邮箱重新创建。",
        len(stale),
        "、".join(stale),
    )


@app.on_event("startup")
def startup() -> None:
    init_db()
    # 设成空串等于没设:再往下报「环境变量写错了」会指着回退值 admin@localhost 说是用户填的。
    configured_email = (os.getenv("VIDEO_TRANSCRIBER_ADMIN_EMAIL") or "").strip()
    admin_email = configured_email or ADMIN_EMAIL_FALLBACK
    admin_password = os.getenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", "").strip() or os.getenv("VIDEO_TRANSCRIBER_PASSWORD", "").strip()
    if admin_password:
        _bootstrap_admin(admin_email, admin_password, from_env=bool(configured_email))
    _warn_unreachable_accounts()
    run_cleanup_once()
    start_cleanup_worker()


@app.on_event("shutdown")
def shutdown() -> None:
    stop_cleanup_worker()


_intake_dependencies = IntakeRouteDependencies(
    # Lambdas intentionally resolve this module at request time: existing tests and operators can
    # monkeypatch application-level boundaries without knowing the new route module.
    upload_dir=lambda: UPLOAD_DIR,
    max_media_bytes=lambda: MAX_MEDIA_BYTES,
    ensure_intake_capacity=lambda owner_id: ensure_intake_capacity(owner_id),
    ensure_disk_capacity=lambda *args: ensure_disk_capacity(*args),
    validate_media_size=lambda total: validate_media_size(total),
    validate_media=lambda filename, content_type: validate_media(filename, content_type),
    validate_public_url=lambda url: validate_public_url(url),
    classify_platform_url=lambda url: classify_platform_url(url),
    extract_platform_url=lambda text: extract_platform_url(text),
    platform_source_key=lambda url: platform_source_key(url),
    create_task=lambda data: create_task(data),
    find_task_by_source=lambda owner_id, source: find_task_by_source(owner_id, source),
    get_task=lambda task_id, **kwargs: get_task(task_id, **kwargs),
    create_import_token=lambda owner_id: create_import_token(owner_id),
    clear_import_token=lambda owner_id: clear_import_token(owner_id),
    has_import_token=lambda owner_id: has_import_token(owner_id),
    user_id_for_import_token=lambda token: user_id_for_import_token(token),
    get_user=lambda user_id: get_user(user_id),
    user_for_session=lambda token: auth.user_for_token(token),
    auth_cookie=lambda: AUTH_COOKIE,
    normalize_segments=lambda segments: normalize_segments(segments),
    parse_transcript_text=lambda text: parse_transcript_text(text),
)
app.include_router(build_intake_router(_intake_dependencies))


# ── MCP:把 VT 开放给 AI 工具(见 api/mcp.py) ─────────────────────────
# 令牌管理走登录 cookie;`/mcp` 本身只认令牌,由端点自己鉴权、限流后交给 MCP SDK。
app.include_router(build_mcp_tokens_router(guard=_guard))
_mcp_endpoint = McpEndpoint(McpDependencies(
    authenticate=lambda token: mcp_tokens.authenticate(token),
    mark_used=lambda token_id: mcp_tokens.mark_used(token_id),
    account_budget=lambda request, user: _account_budget(request, user),
    guard=lambda *args, **kwargs: _guard(*args, **kwargs),
    list_task_digests=lambda owner_id, limit: list_task_digests(owner_id, limit),
    list_tasks=lambda *args, **kwargs: list_tasks(*args, **kwargs),
    get_task=lambda *args, **kwargs: get_task(*args, **kwargs),
    url_intake=url_intake_dependencies(_intake_dependencies),
))
# 精确匹配 `/mcp`(不挂成 Mount),客户端 POST 到无尾斜杠的地址时不会被 307 重定向。
app.router.routes.append(Route(MCP_PATH, endpoint=_mcp_endpoint, methods=["POST"]))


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


app.include_router(
    build_core_router(
        CoreRouteDependencies(
            # Late-bound adapters deliberately retain application-level monkeypatch seams.
            list_task_summaries=lambda *args, **kwargs: list_task_summaries(*args, **kwargs),
            list_tasks=lambda *args, **kwargs: list_tasks(*args, **kwargs),
            get_task=lambda *args, **kwargs: get_task(*args, **kwargs),
            update_task=lambda *args, **kwargs: update_task(*args, **kwargs),
            create_task=lambda *args, **kwargs: create_task(*args, **kwargs),
            delete_task=lambda *args, **kwargs: delete_task(*args, **kwargs),
            user_storage_summary=lambda *args, **kwargs: user_storage_summary(*args, **kwargs),
            set_user_retention_days=lambda *args, **kwargs: set_user_retention_days(*args, **kwargs),
            cleanup_expired_tasks=lambda *args, **kwargs: cleanup_expired_tasks(*args, **kwargs),
            max_media_seconds=lambda: MAX_MEDIA_DURATION_SECONDS,
            max_media_bytes=lambda: MAX_MEDIA_BYTES,
            delete_finished_tasks=lambda *args, **kwargs: delete_finished_tasks(*args, **kwargs),
            ensure_intake_capacity=lambda *args, **kwargs: ensure_intake_capacity(*args, **kwargs),
            raise_write_conflict=lambda *args, **kwargs: _raise_write_conflict(*args, **kwargs),
            classify_notes_summary=lambda *args, **kwargs: classify_notes_summary(*args, **kwargs),
            # Resolve through the module when invoked so existing reliability tests and
            # operations monkeypatches remain effective after controller extraction.
            queue_task=lambda *args, **kwargs: storage_repository.queue_task(*args, **kwargs),
            upload_dir=UPLOAD_DIR,
            count_active_tasks=lambda *args, **kwargs: storage_repository.count_active_tasks(*args, **kwargs),
            queue_limit=QUEUE_LIMIT,
            per_user_active_limit=TRANSCRIBE_ACTIVE_LIMIT_PER_USER,
            disk_has_headroom=lambda: _disk_has_headroom(),
        )
    )
)

app.include_router(
    build_system_router(
        SystemRouteDependencies(
            capabilities=lambda: capabilities(),
            data_dir=DATA_DIR,
            db_path=DB_PATH,
            upload_dir=UPLOAD_DIR,
            export_dir=EXPORT_DIR,
            expected_workers=_expected_workers,
            worker_health=_worker_health,
            shared_ai_config=lambda user_id: model_access.resolve_ai_config(user_id, _shared_ai_config),
            current_user=lambda request: auth.user_for_token(request.cookies.get(AUTH_COOKIE, "")),
            # 折算成布尔后再交出去：健康检查只需要「能不能存」，不需要知道存到哪里。
            obsidian_configured=lambda: _obsidian_target_dir() is not None,
            version=VERSION,
        )
    )
)
_content_dependencies = ContentRouteDependencies(
    # Every adapter resolves this module at invocation time so existing test and operations
    # monkeypatch seams survive the controller extraction.
    get_task=lambda *args, **kwargs: get_task(*args, **kwargs),
    update_task=lambda *args, **kwargs: update_task(*args, **kwargs),
    raise_write_conflict=lambda *args, **kwargs: _raise_write_conflict(*args, **kwargs),
    client_ai_config=lambda request: _client_ai_config(request),
    shared_ai_config=lambda request: _request_shared_ai_config(request),
    summary_templates=lambda: SUMMARY_TEMPLATES,
    local_notes=lambda *args, **kwargs: local_notes(*args, **kwargs),
    notes_workload=lambda *args, **kwargs: notes_workload(*args, **kwargs),
    generate_notes=lambda *args, **kwargs: generate_notes(*args, **kwargs),
    classify_notes_summary=lambda *args, **kwargs: classify_notes_summary(*args, **kwargs),
    latest_summary_job=lambda *args, **kwargs: latest_summary_job(*args, **kwargs),
    reserve_summary_job=lambda *args, **kwargs: reserve_summary_job(*args, **kwargs),
    summary_active_limit=lambda: SUMMARY_ACTIVE_LIMIT_PER_USER,
    summary_queue_limit=lambda: SUMMARY_QUEUE_LIMIT,
    summary_executor=lambda: _summary_executor,
    run_summary_job=lambda *args, **kwargs: _run_summary_job(*args, **kwargs),
    summary_runner_id=lambda: _summary_runner_id,
    claim_summary_job=lambda *args, **kwargs: claim_summary_job(*args, **kwargs),
    heartbeat_summary_job=lambda *args, **kwargs: heartbeat_summary_job(*args, **kwargs),
    fail_summary_job=lambda *args, **kwargs: fail_summary_job(*args, **kwargs),
    update_summary_job_progress=lambda *args, **kwargs: update_summary_job_progress(*args, **kwargs),
    get_summary_evidence=lambda *args, **kwargs: get_summary_evidence(*args, **kwargs),
    save_summary_evidence=lambda *args, **kwargs: save_summary_evidence(*args, **kwargs),
    complete_summary_job=lambda *args, **kwargs: complete_summary_job(*args, **kwargs),
    normalize_target_lang=lambda *args, **kwargs: normalize_target_lang(*args, **kwargs),
    reserve_translation_generation=lambda *args, **kwargs: reserve_translation_generation(*args, **kwargs),
    translate_segments=lambda *args, **kwargs: translate_segments(*args, **kwargs),
    merge_translations=lambda *args, **kwargs: merge_translations(*args, **kwargs),
    semantic_paragraphs=lambda *args, **kwargs: semantic_paragraphs(*args, **kwargs),
    ai_connectivity_test=lambda *args, **kwargs: ai_connectivity_test(*args, **kwargs),
    answer_question=lambda *args, **kwargs: answer_question(*args, **kwargs),
    get_chat_thread=lambda *args, **kwargs: get_chat_thread(*args, **kwargs),
    list_chat_messages=lambda *args, **kwargs: list_chat_messages(*args, **kwargs),
    append_chat_turn=lambda *args, **kwargs: append_chat_turn(*args, **kwargs),
    user_retention_hours=lambda user: _user_retention_hours(user),
    guard=_guard,
)

# Compatibility alias for callers that historically invoked the background worker directly.
def _run_summary_job(job_id: str, ai_config: dict[str, str]) -> None:
    """Compatibility adapter for callers of the former application helper."""
    run_summary_job(job_id, ai_config, _content_dependencies)


_content_router = build_content_router(_content_dependencies)


def _mindmap_source_signature(summary_md: str) -> str:
    """Compatibility adapter for summary-edit and mindmap callers."""
    return hashlib.sha256(summary_md.encode("utf-8")).hexdigest()[:24]


def _locally_detect_same_language(segments: list[dict], target: str) -> str | None:
    """Compatibility adapter for the conservative translation short-circuit."""
    return locally_detect_same_language(segments, target)


app.include_router(_content_router)
app.include_router(
    build_conversation_router(
        ConversationRouteDependencies(
            get_task=get_task,
            cleanup_expired_chat_threads=cleanup_expired_chat_threads,
            list_chat_threads=list_chat_threads,
            create_chat_thread=create_chat_thread,
            get_chat_thread=get_chat_thread,
            list_chat_messages=list_chat_messages,
            delete_chat_thread=delete_chat_thread,
            delete_task_chat_threads=delete_task_chat_threads,
            export_content=export_content,
            obsidian_target_dir=_obsidian_target_dir,
            build_obsidian_note=build_obsidian_note,
            vault_root=lambda: Path(os.getenv("OBSIDIAN_VAULT_DIR", "")).expanduser().resolve(),
            user_retention_hours=_user_retention_hours,
        )
    )
)

mount_static(app)
