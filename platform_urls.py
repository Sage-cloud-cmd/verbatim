from __future__ import annotations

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
        raise PlatformURLError("仅支持 YouTube、Bilibili、抖音的 http/https 链接")
    if parsed.username or parsed.password:
        raise PlatformURLError("平台链接不能包含用户名或密码")
    if port is not None and port != (443 if parsed.scheme == "https" else 80):
        raise PlatformURLError("平台链接不支持非默认端口")
    platform = _HOST_TO_PLATFORM.get(parsed.hostname.lower().rstrip("."))
    if not platform:
        raise PlatformURLError("仅支持 YouTube、Bilibili、抖音公开链接")
    return platform, urllib.parse.urlunsplit(parsed)
