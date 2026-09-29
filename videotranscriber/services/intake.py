"""按链接提交转录任务:平台识别、服务端抓取边界、同源复用和收件容量。

网页的 `/api/tasks/url` 和 MCP 的 `transcribe_video` 共用这一份实现。这里只抛
`URLIntakeError`(调用方按 400 处理);收件容量闸 `ensure_intake_capacity`
由调用方注入,它自己的异常原样向上传。
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any, Callable

from videotranscriber.integrations.platform_urls import PlatformURLError
from videotranscriber.services.transcription import PipelineError

# 这三个平台当前不在服务端抓取(见 CLAUDE.md「数据与安全边界」),只能由扩展在
# 用户浏览器里读取后导入。文案与网页入口保持一致。
SERVER_FETCH_BLOCKED = {
    "youtube": "YouTube 请连接 Chrome 扩展后从工作台发起；当前不提供服务器端抓取",
    "douyin": "抖音请连接 Chrome 扩展后从工作台发起；服务端不解析或下载抖音视频",
    "xiaoe": "小鹅通请打开具体视频播放页，再通过 Chrome 扩展读取独立音频轨并转录",
}


class URLIntakeError(Exception):
    """链接本身不能收:平台不支持、被拦截或地址不安全。"""


@dataclass(frozen=True)
class URLIntakeDependencies:
    classify_platform_url: Callable[[str], tuple[str, str]]
    extract_platform_url: Callable[[str], str]
    validate_public_url: Callable[[str], str]
    find_task_by_source: Callable[[str, str], dict | None]
    ensure_intake_capacity: Callable[[str | None], None]
    create_task: Callable[[dict], dict]


@dataclass(frozen=True)
class URLSubmission:
    task: dict[str, Any]
    duplicate: bool
    source_type: str


def submit_url(deps: URLIntakeDependencies, owner_id: str, raw_url: str, language: str) -> URLSubmission:
    # 延迟导入:测试会在调用时替换 integrations.bilibili 里的实现。
    from videotranscriber.integrations.bilibili import BiliError, canonical_bilibili_url

    try:
        source_type, url = deps.classify_platform_url(deps.extract_platform_url(raw_url))
    except PlatformURLError as exc:
        raise URLIntakeError(str(exc)) from exc
    if source_type in SERVER_FETCH_BLOCKED:
        raise URLIntakeError(SERVER_FETCH_BLOCKED[source_type])
    if source_type == "bilibili":
        try:
            url = canonical_bilibili_url(url)
        except BiliError as exc:
            raise URLIntakeError(str(exc)) from exc
    else:
        try:
            url = deps.validate_public_url(url)
        except PipelineError as exc:
            raise URLIntakeError(str(exc)) from exc
    existing = deps.find_task_by_source(owner_id, url)
    if existing:
        return URLSubmission(task=existing, duplicate=True, source_type=source_type)
    deps.ensure_intake_capacity(owner_id)
    task = deps.create_task(
        {
            "id": uuid.uuid4().hex,
            "owner_id": owner_id,
            "title": "B 站视频（解析中…）",
            "source_type": source_type,
            "source": url,
            "status": "pending",
            "stage": "排队等待处理",
            "language": language,
        }
    )
    return URLSubmission(task=task, duplicate=False, source_type=source_type)
