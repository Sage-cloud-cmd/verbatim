"""Media size, duration, and disk-capacity policies."""

from __future__ import annotations

import os
import shutil
from pathlib import Path

MAX_MEDIA_BYTES = int(os.getenv("MAX_MEDIA_BYTES", str(4 * 1024 ** 3)))
# 默认 1 小时,不是「服务器扛不扛得住单个文件」,而是队头阻塞:TRANSCRIBE_WORKERS=1 时
# 一个 4 小时的视频会把全站堵死 4×R 小时(R=耗时÷时长)。想放宽先加 worker 或加核。
MAX_MEDIA_DURATION_SECONDS = float(os.getenv(
    "MAX_MEDIA_DURATION_SECONDS",
    os.getenv("VIDEO_TRANSCRIBER_MAX_DURATION_SECONDS", "3600"),
))
MIN_FREE_BYTES = max(0, int(os.getenv("VIDEO_TRANSCRIBER_MIN_FREE_BYTES", str(10 * 1024 ** 3))))


class MediaLimitError(ValueError):
    """A safe media size, duration, or disk-capacity failure."""


def validate_media_size(size: int) -> None:
    if size < 0:
        raise MediaLimitError("媒体大小无效")
    if size > MAX_MEDIA_BYTES:
        raise MediaLimitError("媒体超过大小限制")


def validate_media_duration(duration: float) -> float:
    if duration <= 0:
        raise MediaLimitError("媒体时长无效")
    if duration > MAX_MEDIA_DURATION_SECONDS:
        raise MediaLimitError("媒体超过时长限制")
    return duration


def ensure_disk_capacity(path: Path, incoming_bytes: int = 0) -> None:
    required = MIN_FREE_BYTES + max(0, incoming_bytes)
    if shutil.disk_usage(path).free < required:
        raise MediaLimitError("服务器磁盘空间不足")
