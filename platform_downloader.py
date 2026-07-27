from __future__ import annotations

import re
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from media_limits import (
    MAX_MEDIA_BYTES,
    MediaLimitError,
    ensure_disk_capacity,
    validate_media_duration,
    validate_media_size,
)
from platform_urls import PlatformURLError, classify_platform_url
from storage import UPLOAD_DIR


class PlatformDownloadError(Exception):
    """A safe, user-facing platform extraction or download failure."""


@dataclass(frozen=True)
class DownloadedMedia:
    path: Path
    title: str
    duration: float


def _load_yt_dlp():
    try:
        import yt_dlp
    except ImportError as exc:
        raise PlatformDownloadError("缺少 yt-dlp；请安装项目依赖后重试") from exc
    return yt_dlp


def _validate_metadata(info: dict[str, Any]) -> float:
    duration = info.get("duration")
    if duration is None:
        raise PlatformDownloadError("平台未提供可验证的视频时长")
    try:
        checked_duration = validate_media_duration(float(duration))
        declared_size = info.get("filesize") or info.get("filesize_approx")
        if declared_size is not None:
            validate_media_size(int(declared_size))
            ensure_disk_capacity(UPLOAD_DIR, int(declared_size))
        else:
            ensure_disk_capacity(UPLOAD_DIR)
    except (TypeError, ValueError, MediaLimitError) as exc:
        raise PlatformDownloadError(str(exc)) from exc
    return checked_duration


def _downloaded_path(info: dict[str, Any], ydl: Any, work_dir: Path) -> Path:
    candidates = info.get("requested_downloads") or []
    raw_path = candidates[0].get("filepath") if candidates else None
    path = Path(raw_path or ydl.prepare_filename(info)).resolve()
    root = work_dir.resolve()
    if path.parent != root or not path.is_file():
        raise PlatformDownloadError("平台下载未生成有效媒体文件")
    return path


def download_platform_media(
    url: str,
    task_id: str,
    *,
    ydl_factory: Callable[[dict[str, Any]], Any] | None = None,
) -> DownloadedMedia:
    try:
        platform, normalized_url = classify_platform_url(url)
    except PlatformURLError as exc:
        raise PlatformDownloadError(str(exc)) from exc
    if platform not in {"youtube", "douyin"}:
        raise PlatformDownloadError("该下载器仅处理 YouTube 或抖音链接")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", task_id):
        raise PlatformDownloadError("任务标识无效")

    yt_dlp = _load_yt_dlp() if ydl_factory is None else None
    factory = ydl_factory or yt_dlp.YoutubeDL
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    work_dir = Path(tempfile.mkdtemp(prefix=f"{task_id}-", suffix=".part", dir=UPLOAD_DIR))
    destination: Path | None = None
    published = False

    def progress_hook(status: dict[str, Any]) -> None:
        downloaded = int(status.get("downloaded_bytes") or 0)
        total = int(status.get("total_bytes") or status.get("total_bytes_estimate") or 0)
        validate_media_size(max(downloaded, total))
        ensure_disk_capacity(UPLOAD_DIR, max(0, total - downloaded))

    options = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "format": "bestaudio/best",
        "outtmpl": str(work_dir / "%(id)s.%(ext)s"),
        "restrictfilenames": True,
        "continuedl": False,
        "nopart": False,
        "max_filesize": MAX_MEDIA_BYTES,
        "socket_timeout": 30,
        "retries": 2,
        "fragment_retries": 2,
        "geo_bypass": False,
        "proxy": "",
        "progress_hooks": [progress_hook],
    }
    try:
        ensure_disk_capacity(UPLOAD_DIR)
        with factory(options) as ydl:
            metadata = ydl.extract_info(normalized_url, download=False)
            if not isinstance(metadata, dict):
                raise PlatformDownloadError("平台未返回有效视频信息")
            duration = _validate_metadata(metadata)
            info = ydl.extract_info(normalized_url, download=True)
            if not isinstance(info, dict):
                raise PlatformDownloadError("平台下载未返回有效媒体信息")
            source = _downloaded_path(info, ydl, work_dir)
            validate_media_size(source.stat().st_size)
            suffix = source.suffix.lower() or ".media"
            destination = UPLOAD_DIR / f"{task_id}{suffix}"
            source.replace(destination)
            published = True
            title = str(metadata.get("title") or info.get("title") or f"{platform} 视频").strip()
            return DownloadedMedia(destination, title[:180], duration)
    except PlatformDownloadError:
        raise
    except MediaLimitError as exc:
        raise PlatformDownloadError(str(exc)) from exc
    except Exception as exc:
        download_error = getattr(getattr(yt_dlp, "utils", None), "DownloadError", ()) if yt_dlp else ()
        if download_error and isinstance(exc, download_error):
            raise PlatformDownloadError("平台视频提取或下载失败；请确认内容公开且可访问") from exc
        raise PlatformDownloadError("平台视频下载失败") from exc
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
        if not published and destination is not None:
            destination.unlink(missing_ok=True)
