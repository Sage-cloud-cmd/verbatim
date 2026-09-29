"""MCP 端点:把 VT 的能力开放给 AI 工具(DeepTutor、Claude、Cherry Studio 等)。

- 传输:Streamable HTTP,无状态、JSON 响应。每个 POST 自成一次请求,不保持会话、
  不开 SSE 长连接,放在 nginx 后面不需要额外配置。
- 鉴权:只认 ``Authorization: Bearer vtm_…``。不接受登录 cookie,也不发 CORS 头,
  浏览器里的页面没法借用户的登录态来调用它。
- 限流:MCP 自己一条闸(`abuse.MCP_REQUESTS`),同时照样计入账号预算,不另开后门。
- 数据:工具只能看到令牌主人的任务;业务逻辑与网页共用 `services/` 里的实现。

本模块刻意不写 ``from __future__ import annotations``:FastMCP 靠真实的类型注解
识别 ``Context`` 参数和生成工具的参数说明。
"""

import logging
from dataclasses import dataclass
from typing import Annotated, Any, Callable

import anyio
from anyio.abc import TaskStatus
from fastapi import HTTPException
from mcp.server.fastmcp import Context, FastMCP
from mcp.server.fastmcp.exceptions import ToolError
from mcp.server.streamable_http import StreamableHTTPServerTransport
from pydantic import Field
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send

from videotranscriber.services import abuse, mcp_tokens, mcp_tools
from videotranscriber.services.intake import (
    SERVER_FETCH_BLOCKED,
    URLIntakeDependencies,
    URLIntakeError,
    submit_url,
)
from videotranscriber.services.search import MIN_QUERY_LENGTH, search_transcripts

LOGGER = logging.getLogger("videotranscriber.mcp")
MCP_PATH = "/mcp"
_TASK_ID_MAX = 64
_URL_MAX = 4096
_LANGUAGE_MAX = 32
_QUERY_MAX = 200

INSTRUCTIONS = """VT 是用户自己的视频转录库，能把视频变成带时间戳的原文、AI 笔记和章节。

常用流程：
1. 用户给出 B 站链接或公开的音视频链接时，用 transcribe_video 提交。转录通常要几分钟：
   用 get_video_status 查进度，完成后用 get_video_notes 看 AI 笔记和章节，用 get_transcript 分页读原文。
2. 用户提到以前看过的视频时，用 search_videos 按关键词搜，或用 list_videos 列出最近的视频。

YouTube、抖音、小鹅通不能在服务端抓取，需要用户先在浏览器里用 VT 扩展转写，之后就能搜到。
引用原文时保留 [mm:ss] 时间戳链接，用户点击就能跳回原视频的对应时刻。"""


@dataclass(frozen=True)
class McpDependencies:
    authenticate: Callable[[str], mcp_tokens.McpIdentity]
    mark_used: Callable[[str], None]
    account_budget: Callable[[Request, dict], JSONResponse | None]
    guard: Callable[..., None]
    list_task_digests: Callable[[str, int], list[dict]]
    list_tasks: Callable[..., list[dict]]
    get_task: Callable[..., dict | None]
    url_intake: URLIntakeDependencies


def _caller(ctx: Context) -> tuple[dict[str, Any], str]:
    request = ctx.request_context.request
    user = getattr(getattr(request, "state", None), "mcp_user", None)
    if not user:
        raise ToolError("未通过鉴权")
    return user, str(request.base_url)


def _task_id(value: str) -> str:
    task_id = str(value or "").strip()
    if not task_id or len(task_id) > _TASK_ID_MAX:
        raise ToolError("任务不存在")
    return task_id


def build_mcp_server(deps: McpDependencies) -> FastMCP:
    server = FastMCP(name="VT 视频转录", instructions=INSTRUCTIONS)

    async def owned_task(ctx: Context, task_id: str) -> tuple[dict[str, Any], str]:
        user, base_url = _caller(ctx)
        item = await anyio.to_thread.run_sync(
            lambda: deps.get_task(_task_id(task_id), owner_id=user["id"])
        )
        if not item:
            raise ToolError("任务不存在")
        return item, base_url

    @server.tool(description="列出我最近的视频（新的在前）：标题、平台、状态、时长、有没有 AI 笔记和 task_id。")
    async def list_videos(
        ctx: Context,
        limit: Annotated[int, Field(description="最多返回几个，1–50")] = 20,
    ) -> str:
        user, base_url = _caller(ctx)
        items = await anyio.to_thread.run_sync(
            deps.list_task_digests, user["id"], mcp_tools.clamp(limit, 1, 50)
        )
        return mcp_tools.format_video_list(items, base_url)

    @server.tool(description="在我所有已转录的视频里按关键词搜索标题和原文，返回命中的句子和时间戳链接。")
    async def search_videos(
        ctx: Context,
        query: Annotated[str, Field(description="关键词，至少 2 个字")],
        limit: Annotated[int, Field(description="最多返回几个视频，1–20")] = 10,
    ) -> str:
        user, base_url = _caller(ctx)
        text = str(query or "").strip()
        if len(text) < MIN_QUERY_LENGTH:
            raise ToolError(f"关键词至少 {MIN_QUERY_LENGTH} 个字")
        if len(text) > _QUERY_MAX:
            raise ToolError(f"关键词最多 {_QUERY_MAX} 个字")
        tasks = await anyio.to_thread.run_sync(lambda: deps.list_tasks(owner_id=user["id"]))
        results = search_transcripts(tasks, text, max_results=mcp_tools.clamp(limit, 1, 20))
        return mcp_tools.format_search(text, results, mcp_tools.index_tasks(tasks), base_url)

    @server.tool(description=(
        "提交一个视频链接去转录（支持 B 站和公开的音视频文件链接）。同一个视频已经有任务时直接复用。"
        "转录需要几分钟，之后用 get_video_status 查进度。"
    ))
    async def transcribe_video(
        ctx: Context,
        url: Annotated[str, Field(description="视频链接，例如 https://www.bilibili.com/video/BV…")],
        language: Annotated[str, Field(description="语言，默认 auto 自动识别")] = "auto",
    ) -> str:
        user, base_url = _caller(ctx)
        raw_url = str(url or "").strip()
        if not raw_url or len(raw_url) > _URL_MAX:
            raise ToolError("请提供有效的视频链接")
        lang = str(language or "auto").strip() or "auto"
        if len(lang) > _LANGUAGE_MAX:
            raise ToolError("language 参数过长")
        try:
            submission = await anyio.to_thread.run_sync(
                submit_url, deps.url_intake, user["id"], raw_url, lang
            )
        except URLIntakeError as exc:
            message = str(exc)
            if message in SERVER_FETCH_BLOCKED.values():
                message += "。转写完成后可以用 search_videos 或 list_videos 找到它。"
            raise ToolError(message) from None
        except HTTPException as exc:
            raise ToolError(str(exc.detail)) from None
        return mcp_tools.format_submission(submission.task, submission.duplicate, base_url)

    @server.tool(description="查询一个视频的转录进度：状态、阶段、百分比、排队位次和预计等待时间。")
    async def get_video_status(
        ctx: Context,
        task_id: Annotated[str, Field(description="视频的 task_id")],
    ) -> str:
        item, base_url = await owned_task(ctx, task_id)
        return mcp_tools.format_status(item, base_url)

    @server.tool(description="取一个已完成视频的 AI 笔记和章节（每章带时间戳链接）。")
    async def get_video_notes(
        ctx: Context,
        task_id: Annotated[str, Field(description="视频的 task_id")],
    ) -> str:
        item, base_url = await owned_task(ctx, task_id)
        return mcp_tools.format_notes(item, base_url)

    @server.tool(description=(
        "分页读取一个已完成视频的原文，每段带 [mm:ss] 时间戳链接。"
        "内容没读完时，结尾会给出下一页的 start_seconds。"
    ))
    async def get_transcript(
        ctx: Context,
        task_id: Annotated[str, Field(description="视频的 task_id")],
        start_seconds: Annotated[float, Field(description="从第几秒开始读，默认从头")] = 0,
        max_chars: Annotated[int, Field(description="本页最多多少字符，1000–20000")] = mcp_tools.TRANSCRIPT_CHARS_DEFAULT,
    ) -> str:
        item, base_url = await owned_task(ctx, task_id)
        text, _next_start = mcp_tools.transcript_page(item, base_url, start_seconds, max_chars)
        return text

    return server


def _unauthorized(message: str) -> JSONResponse:
    return JSONResponse({"detail": message}, status_code=401, headers={"WWW-Authenticate": "Bearer"})


class McpEndpoint:
    """挂在 `/mcp` 上的 ASGI 应用:先过 VT 自己的鉴权与限流,再交给 MCP SDK。

    无状态模式下每个请求本来就互不相干,所以这里不用 SDK 的会话管理器(它要求
    一个随应用启停的全局任务组),而是每个请求自带任务组,做法与 SDK 的无状态
    分支一致。这样端点不依赖应用的启停钩子,同一进程里有几个事件循环都不冲突。
    """

    def __init__(self, deps: McpDependencies) -> None:
        self._deps = deps
        self._server = build_mcp_server(deps)

    @property
    def server(self) -> FastMCP:
        return self._server

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        request = Request(scope, receive)
        denied = await self._authorize(request)
        if denied is not None:
            await denied(scope, receive, send)
            return
        await self._serve(scope, receive, send)

    async def _serve(self, scope: Scope, receive: Receive, send: Send) -> None:
        lowlevel = self._server._mcp_server
        transport = StreamableHTTPServerTransport(
            mcp_session_id=None, is_json_response_enabled=True, event_store=None, security_settings=None
        )

        async def run_server(*, task_status: TaskStatus[None] = anyio.TASK_STATUS_IGNORED) -> None:
            async with transport.connect() as (read_stream, write_stream):
                task_status.started()
                try:
                    await lowlevel.run(
                        read_stream, write_stream, lowlevel.create_initialization_options(), stateless=True
                    )
                except Exception:
                    LOGGER.exception("MCP 请求处理失败")

        # 服务端任务要等传输关闭才结束;请求被取消时也要关掉,否则任务组退不出来。
        async with anyio.create_task_group() as task_group:
            try:
                await task_group.start(run_server)
                await transport.handle_request(scope, receive, send)
            finally:
                with anyio.CancelScope(shield=True):
                    await transport.terminate()

    async def _authorize(self, request: Request) -> JSONResponse | None:
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not token.strip():
            return _unauthorized("需要 MCP 令牌：请求头 Authorization: Bearer <令牌>")
        try:
            identity = await anyio.to_thread.run_sync(self._deps.authenticate, token.strip())
        except mcp_tokens.McpAuthError as exc:
            if exc.status == 401:
                return _unauthorized(str(exc))
            return JSONResponse({"detail": str(exc)}, status_code=exc.status)
        user = identity.user
        over_budget = self._deps.account_budget(request, user)
        if over_budget is not None:
            return over_budget
        try:
            self._deps.guard(request, "mcp-request", identity=user["id"],
                             identity_rule=abuse.MCP_REQUESTS, kind="mcp-budget")
        except HTTPException as exc:
            return JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers)
        await anyio.to_thread.run_sync(self._deps.mark_used, identity.token_id)
        request.state.mcp_user = {"id": user["id"], "email": user.get("email") or ""}
        return None
