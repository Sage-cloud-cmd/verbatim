"""Canonical URL parsing shared by supported platform integrations."""

from __future__ import annotations

import re
import urllib.parse


class PlatformURLError(ValueError):
    """A safe, user-facing platform URL validation error."""


_PLATFORM_HOSTS = {
    "youtube": {
        "youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be",
    },
    "bilibili": {
        "bilibili.com", "www.bilibili.com", "m.bilibili.com", "b23.tv", "www.b23.tv",
    },
    "douyin": {
        "douyin.com", "www.douyin.com", "m.douyin.com", "v.douyin.com",
    },
}
_HOST_TO_PLATFORM = {
    host: platform
    for platform, hosts in _PLATFORM_HOSTS.items()
    for host in hosts
}

_XIAOE_HOST_SUFFIX = ".h5.xet.pomoho.com"
_XIAOE_VIDEO_PATH_RE = re.compile(r"^/p/course/video/(v_[0-9A-Za-z_-]{6,80})/?$")


def _is_xiaoe_host(host: str) -> bool:
    """Accept only tenant subdomains of the observed 小鹅通 H5 delivery host."""
    normalized = (host or "").lower().rstrip(".")
    tenant = normalized.removesuffix(_XIAOE_HOST_SUFFIX)
    return normalized.endswith(_XIAOE_HOST_SUFFIX) and bool(tenant) and "." not in tenant


def xiaoe_video_id(value: str) -> str:
    """Return the stable lesson id for a supported 小鹅通 video page, else ``""``."""
    try:
        parsed = urllib.parse.urlsplit(value.strip())
    except (AttributeError, ValueError):
        return ""
    if parsed.scheme != "https" or not parsed.hostname or not _is_xiaoe_host(parsed.hostname):
        return ""
    match = _XIAOE_VIDEO_PATH_RE.fullmatch(parsed.path)
    return match.group(1) if match else ""


def canonical_xiaoe_video_url(value: str) -> str:
    """Validate a 小鹅通 lesson page while retaining playback-required query parameters."""
    source_type, normalized = classify_platform_url(value)
    if source_type != "xiaoe" or not xiaoe_video_id(normalized):
        raise PlatformURLError("请打开具体的小鹅通视频播放页后再开始转录")
    return normalized

# A share sheet rarely puts the URL on a line by itself.  Keep extraction
# deliberately small and conservative: only http(s) candidates are considered
# and the candidate still has to pass ``classify_platform_url`` below.  This
# means a pasted paragraph never broadens the set of hosts the app can access.
_URL_TOKEN_RE = re.compile(r"(?i)(?<![\w@])https?://[^\s<>\"'`]+")
_TRAILING_URL_PUNCTUATION = ".,!?;:，。！？；：、…)]}>》）】〉」』”’"


def _trim_url_token(value: str) -> str:
    token = value.strip().lstrip("<[【")
    # Chinese share copy commonly ends with prose punctuation immediately
    # after the URL.  Strip only punctuation that cannot be meaningful in a
    # supported platform URL; query values and path characters remain intact.
    while token and token[-1] in _TRAILING_URL_PUNCTUATION:
        token = token[:-1]
    return token


def classify_platform_url(value: str) -> tuple[str, str]:
    """Return ``(source_type, normalized_url)`` for an allowed public platform URL."""
    if not value or not value.strip():
        raise PlatformURLError("URL 不能为空")
    url = value.strip()
    try:
        parsed = urllib.parse.urlsplit(url)
        port = parsed.port
    except ValueError as exc:
        raise PlatformURLError("URL 格式无效") from exc
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise PlatformURLError("仅支持 YouTube、Bilibili、抖音或小鹅通的 http/https 链接")
    if parsed.username or parsed.password:
        raise PlatformURLError("平台链接不能包含用户名或密码")
    if port is not None and port != (443 if parsed.scheme == "https" else 80):
        raise PlatformURLError("平台链接不支持非默认端口")
    host = parsed.hostname.lower().rstrip(".")
    platform = "xiaoe" if _is_xiaoe_host(host) else _HOST_TO_PLATFORM.get(host)
    if not platform:
        raise PlatformURLError("仅支持 YouTube、Bilibili、抖音或小鹅通链接")
    return platform, urllib.parse.urlunsplit(parsed)


def extract_platform_url(value: str) -> str:
    """Extract and normalize the first supported platform URL from any text.

    Users often paste the complete Douyin share card (title, hashtags and the
    ``复制此链接…`` suffix), not just the URL.  The old caller sent that whole
    paragraph to ``urlsplit`` and rejected it before a task could be created.
    We scan URL-shaped tokens, then run the same strict host/credential/port
    validation as a direct URL.  Unsupported URLs are ignored so a paragraph
    containing tracking links cannot change the allowed platform surface.
    """
    if not value or not value.strip():
        raise PlatformURLError("URL 不能为空")
    for match in _URL_TOKEN_RE.finditer(value):
        candidate = _trim_url_token(match.group(0))
        if not candidate:
            continue
        try:
            _platform, normalized = classify_platform_url(candidate)
        except PlatformURLError:
            continue
        return normalized
    raise PlatformURLError("未找到支持的 YouTube、Bilibili、抖音或小鹅通链接；可直接粘贴链接或整段分享文案")


def platform_source_key(value: str) -> str:
    """Return a small stable identity for one concrete platform video.

    Tracking parameters, timestamps and host variants must not turn one video into several
    tasks. Short links that have not been resolved yet deliberately fall back to no key; the
    platform import path stores the resolved canonical URL before creating a task.
    """
    try:
        platform, normalized = classify_platform_url(value)
        parsed = urllib.parse.urlsplit(normalized)
    except PlatformURLError:
        return ""
    host = (parsed.hostname or "").lower().rstrip(".")
    path = parsed.path.rstrip("/")
    query = urllib.parse.parse_qs(parsed.query)

    if platform == "youtube":
        video_id = ""
        if host == "youtu.be":
            video_id = next((part for part in path.split("/") if part), "")
        elif path == "/watch":
            video_id = (query.get("v") or [""])[0]
        else:
            match = re.fullmatch(r"/(?:shorts|live|embed)/([A-Za-z0-9_-]{6,20})", path)
            video_id = match.group(1) if match else ""
        return f"youtube:{video_id}" if re.fullmatch(r"[A-Za-z0-9_-]{6,20}", video_id) else ""

    if platform == "bilibili":
        if host in {"b23.tv", "www.b23.tv"}:
            return ""
        match = re.search(r"/video/(BV[0-9A-Za-z]{10}|av[0-9]+)(?:/|$)", parsed.path, re.I)
        if not match:
            return ""
        page = 1
        try:
            page = max(1, int((query.get("p") or ["1"])[0]))
        except ValueError:
            page = 1
        return f"bilibili:{match.group(1).lower()}:p{page}"

    if platform == "douyin":
        match = re.fullmatch(r"/video/([0-9]{8,32})", path)
        return f"douyin:{match.group(1)}" if match else ""
    if platform == "xiaoe":
        video_id = xiaoe_video_id(normalized)
        return f"xiaoe:{host}:{video_id}" if video_id else ""
    return ""
