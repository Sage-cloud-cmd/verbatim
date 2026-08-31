"""Validation and download boundary for browser-captured Xiaoe audio."""

from __future__ import annotations

import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from videotranscriber.domain.media_limits import (
    MAX_MEDIA_BYTES,
    MediaLimitError,
    ensure_disk_capacity,
    validate_media_duration,
    validate_media_size,
)
from videotranscriber.integrations.platform_urls import PlatformURLError, canonical_xiaoe_video_url, xiaoe_video_id


MAX_XIAOE_AUDIO_BYTES = min(MAX_MEDIA_BYTES, 512 * 1024**2)
_AUDIO_HOSTS = {"encrypt-k-vod.xet.tech"}
_AUDIO_CONTENT_TYPES = {
    "application/octet-stream",
    "binary/octet-stream",
    "audio/mpeg",
    "audio/mp3",
}


class XiaoeBrowserSourceError(ValueError):
    """A safe, user-facing failure for browser-assisted 小鹅通 imports."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(
        self,
        req: Any,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> None:
        return None


def canonical_xiaoe_source(source_url: str, video_id: str) -> str:
    """Validate the tenant lesson page and bind it to the observed resource id."""
    try:
        source = canonical_xiaoe_video_url(source_url)
    except PlatformURLError as exc:
        raise XiaoeBrowserSourceError(str(exc)) from exc
    if xiaoe_video_id(source) != str(video_id or "").strip():
        raise XiaoeBrowserSourceError("小鹅通页面与视频标识不一致，请重新打开原视频")
    return source


def validate_audio_track_url(audio_url: str) -> str:
    """Accept only the independent MP3 object exposed by the lesson detail response."""
    value = str(audio_url or "").strip()
    if not value or len(value) > 12_000:
        raise XiaoeBrowserSourceError("小鹅通页面没有提供可用的独立音频轨")
    try:
        parsed = urllib.parse.urlsplit(value)
        port = parsed.port
    except ValueError as exc:
        raise XiaoeBrowserSourceError("小鹅通独立音频地址无效") from exc
    host = (parsed.hostname or "").lower().rstrip(".")
    if (
        parsed.scheme != "https"
        or host not in _AUDIO_HOSTS
        or parsed.username
        or parsed.password
        or port not in {None, 443}
        or not parsed.path.lower().endswith(".mp3")
    ):
        raise XiaoeBrowserSourceError("小鹅通页面返回的不是可信独立音频轨")
    return urllib.parse.urlunsplit(parsed)


def download_audio_track(
    audio_url: str,
    destination: Path,
    *,
    expected_duration: float,
    source_url: str,
    opener: Any | None = None,
) -> Path:
    """Fetch one short-lived MP3 without cookies, redirects, or persisted signed URLs."""
    try:
        validate_media_duration(float(expected_duration))
        canonical_xiaoe_video_url(source_url)
    except (TypeError, ValueError, PlatformURLError, MediaLimitError) as exc:
        raise XiaoeBrowserSourceError(str(exc)) from exc
    trusted_url = validate_audio_track_url(audio_url)
    destination = Path(destination)
    partial = destination.with_name(destination.name + ".part")
    client = opener or urllib.request.build_opener(_NoRedirect)
    request = urllib.request.Request(
        trusted_url,
        headers={
            "Accept": "audio/mpeg,audio/*;q=0.9,application/octet-stream;q=0.8",
            "Referer": source_url,
            "User-Agent": "Mozilla/5.0 VideoTranscriber/0.25",
        },
    )
    published = False
    try:
        try:
            response = client.open(request, timeout=30)
        except urllib.error.HTTPError as exc:
            if exc.code in {301, 302, 303, 307, 308}:
                raise XiaoeBrowserSourceError("小鹅通音频地址发生了不受信任的跳转，请重新发起", 502) from exc
            if exc.code in {401, 403, 404}:
                raise XiaoeBrowserSourceError("小鹅通音频地址已失效，请刷新视频页后重新导入", 502) from exc
            raise XiaoeBrowserSourceError(f"小鹅通音频读取失败（HTTP {exc.code}）", 502) from exc
        except (OSError, urllib.error.URLError) as exc:
            raise XiaoeBrowserSourceError("无法连接小鹅通音频服务，请稍后重试", 502) from exc

        with response:
            validate_audio_track_url(response.geturl())
            content_type = str(response.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            if content_type and content_type not in _AUDIO_CONTENT_TYPES and not content_type.startswith("audio/"):
                raise XiaoeBrowserSourceError("小鹅通返回的内容不是可转录音频")
            declared_text = response.headers.get("Content-Length")
            try:
                declared = int(declared_text) if declared_text else 0
            except ValueError as exc:
                raise XiaoeBrowserSourceError("小鹅通音频大小信息无效", 502) from exc
            if declared < 0 or declared > MAX_XIAOE_AUDIO_BYTES:
                raise XiaoeBrowserSourceError("小鹅通音频超过大小限制", 413)
            try:
                ensure_disk_capacity(destination.parent, declared)
                total = 0
                with partial.open("xb") as output:
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        validate_media_size(total)
                        if total > MAX_XIAOE_AUDIO_BYTES:
                            raise MediaLimitError("小鹅通音频超过大小限制")
                        ensure_disk_capacity(destination.parent, len(chunk))
                        output.write(chunk)
            except MediaLimitError as exc:
                status = 507 if "磁盘" in str(exc) else 413
                raise XiaoeBrowserSourceError(str(exc), status) from exc
            if total == 0:
                raise XiaoeBrowserSourceError("小鹅通独立音频轨为空", 502)
            partial.replace(destination)
            published = True
            return destination
    finally:
        partial.unlink(missing_ok=True)
        if not published:
            destination.unlink(missing_ok=True)
