"""Validation and download boundary for browser-captured Douyin audio."""

from __future__ import annotations

import re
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


MAX_DOUYIN_AUDIO_BYTES = min(MAX_MEDIA_BYTES, 512 * 1024**2)
_VIDEO_ID = re.compile(r"^[0-9]{8,32}$")
_SOURCE_HOSTS = {"douyin.com", "www.douyin.com", "m.douyin.com"}
_AUDIO_CONTENT_TYPES = {
    "application/octet-stream",
    "binary/octet-stream",
    "audio/aac",
    "audio/mp4",
    "audio/mpeg",
    "video/mp4",  # Douyin's audio-only MP4 track is sometimes labelled video/mp4.
}


class DouyinBrowserSourceError(ValueError):
    """A safe, user-facing failure for the browser-assisted Douyin path."""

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


def canonical_douyin_source(source_url: str, video_id: str) -> str:
    """Validate browser metadata and return a query-free canonical source URL."""
    clean_id = str(video_id or "").strip()
    if not _VIDEO_ID.fullmatch(clean_id):
        raise DouyinBrowserSourceError("抖音视频标识无效，请从视频页面重新发起")
    try:
        parsed = urllib.parse.urlsplit(str(source_url or "").strip())
    except ValueError as exc:
        raise DouyinBrowserSourceError("抖音原视频地址无效") from exc
    host = (parsed.hostname or "").lower().rstrip(".")
    if (
        parsed.scheme != "https"
        or host not in _SOURCE_HOSTS
        or parsed.username
        or parsed.password
        or parsed.port not in {None, 443}
    ):
        raise DouyinBrowserSourceError("只能从可信的抖音视频页面导入")
    match = re.fullmatch(r"/video/([0-9]{8,32})/?", parsed.path)
    if not match or match.group(1) != clean_id:
        raise DouyinBrowserSourceError("抖音页面与视频标识不一致，请重新打开原视频")
    return f"https://www.douyin.com/video/{clean_id}"


def validate_audio_track_url(audio_url: str) -> str:
    """Accept only Douyin's independent HTTPS audio CDN objects.

    The signed query is intentionally returned only to the in-memory downloader.  Callers must
    never persist it in a task, response, log, or error message.
    """
    value = str(audio_url or "").strip()
    if not value or len(value) > 12_000:
        raise DouyinBrowserSourceError("抖音页面没有提供可用的独立音频轨")
    try:
        parsed = urllib.parse.urlsplit(value)
    except ValueError as exc:
        raise DouyinBrowserSourceError("抖音独立音频轨地址无效") from exc
    host = (parsed.hostname or "").lower().rstrip(".")
    trusted_host = host == "douyinvod.com" or host.endswith(".douyinvod.com")
    if (
        parsed.scheme != "https"
        or not trusted_host
        or parsed.username
        or parsed.password
        or parsed.port not in {None, 443}
        or "audio" not in parsed.path.lower()
    ):
        raise DouyinBrowserSourceError("抖音页面返回的不是可信独立音频轨")
    return urllib.parse.urlunsplit(parsed)


def download_audio_track(
    audio_url: str,
    destination: Path,
    *,
    expected_duration: float,
    opener: Any | None = None,
) -> Path:
    """Temporarily fetch one independent audio track without cookies or redirects."""
    try:
        validate_media_duration(float(expected_duration))
    except (TypeError, ValueError, MediaLimitError) as exc:
        raise DouyinBrowserSourceError(str(exc)) from exc
    trusted_url = validate_audio_track_url(audio_url)
    destination = Path(destination)
    partial = destination.with_name(destination.name + ".part")
    client = opener or urllib.request.build_opener(_NoRedirect)
    request = urllib.request.Request(
        trusted_url,
        headers={
            "Accept": "audio/*,video/mp4;q=0.9,application/octet-stream;q=0.8",
            "Referer": "https://www.douyin.com/",
            "User-Agent": "Mozilla/5.0 VideoTranscriber/0.20",
        },
    )
    published = False
    try:
        try:
            response = client.open(request, timeout=30)
        except urllib.error.HTTPError as exc:
            if exc.code in {301, 302, 303, 307, 308}:
                raise DouyinBrowserSourceError("抖音音频地址发生了不受信任的跳转，请重新发起", 502) from exc
            raise DouyinBrowserSourceError(f"抖音音频读取失败（HTTP {exc.code}）", 502) from exc
        except (OSError, urllib.error.URLError) as exc:
            raise DouyinBrowserSourceError("无法连接抖音音频服务，请稍后重试", 502) from exc

        with response:
            validate_audio_track_url(response.geturl())
            content_type = str(response.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            if content_type and content_type not in _AUDIO_CONTENT_TYPES and not content_type.startswith("audio/"):
                raise DouyinBrowserSourceError("抖音返回的内容不是可转录音频")
            declared_text = response.headers.get("Content-Length")
            try:
                declared = int(declared_text) if declared_text else 0
            except ValueError as exc:
                raise DouyinBrowserSourceError("抖音音频大小信息无效", 502) from exc
            if declared < 0 or declared > MAX_DOUYIN_AUDIO_BYTES:
                raise DouyinBrowserSourceError("抖音音频超过大小限制", 413)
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
                        if total > MAX_DOUYIN_AUDIO_BYTES:
                            raise MediaLimitError("抖音音频超过大小限制")
                        ensure_disk_capacity(destination.parent, len(chunk))
                        output.write(chunk)
            except MediaLimitError as exc:
                status = 507 if "磁盘" in str(exc) else 413
                raise DouyinBrowserSourceError(str(exc), status) from exc
            if total == 0:
                raise DouyinBrowserSourceError("抖音独立音频轨为空", 502)
            partial.replace(destination)
            published = True
            return destination
    finally:
        partial.unlink(missing_ok=True)
        if not published:
            destination.unlink(missing_ok=True)
