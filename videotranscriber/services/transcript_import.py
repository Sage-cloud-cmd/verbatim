"""外部字幕导入:把「粘贴的文字记录」或「bookmarklet 抓到的字幕轨」变成标准 segments。

背景(2026-07-29 定案):本机与服务器的出口 IP 是 Oracle 机房地址,YouTube 对其返回
LOGIN_REQUIRED 降级响应——实测同一 IP 下 yt-dlp 新旧版本、7 种 player client、
Invidious/Piped 公共实例全部失败,而浏览器里一切正常。因此改由「用户自己的浏览器」
取字幕再交给本站:服务器全程不出网,不受 IP 信誉与反爬规则影响。
"""

from __future__ import annotations

import re

# 允许 0:00 / 00:00 / 1:02:03 / [00:00] / (0:00) 等常见写法
_TS = re.compile(r"^[\[\(]?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[\]\)]?$")
_TS_INLINE = re.compile(r"^[\[\(]?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[\]\)]?\s+(.*)$")

MAX_SEGMENTS = 20000
MAX_TEXT = 5000


class TranscriptImportError(ValueError):
    """用户可见的导入失败原因。"""


def _ts_to_seconds(hours: str | None, minutes: str, seconds: str) -> float:
    return float(int(hours or 0) * 3600 + int(minutes) * 60 + int(seconds))


def parse_transcript_text(text: str) -> list[dict]:
    """解析 YouTube「显示文字记录」复制出来的纯文本。

    支持两种排版:时间戳单独一行(文字在下一行),或「0:00 文字」同一行。
    """
    if not text or not text.strip():
        raise TranscriptImportError("字幕内容不能为空")
    raw: list[tuple[float, str]] = []
    pending: float | None = None
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        inline = _TS_INLINE.match(line)
        if inline:
            start = _ts_to_seconds(inline.group(1), inline.group(2), inline.group(3))
            body = inline.group(4).strip()
            if body:
                raw.append((start, body))
                pending = None
            else:
                pending = start
            continue
        stamp = _TS.match(line)
        if stamp:
            pending = _ts_to_seconds(stamp.group(1), stamp.group(2), stamp.group(3))
            continue
        if pending is not None:
            raw.append((pending, line))
            pending = None
        elif raw:  # 续行:并进上一句,避免丢字
            raw[-1] = (raw[-1][0], f"{raw[-1][1]} {line}".strip())
    if not raw:
        raise TranscriptImportError(
            "没找到时间戳。请在 YouTube 视频下点「展开」→「显示文字记录」，"
            "全选复制那一栏的内容(每行形如 0:00 文字)再粘贴。"
        )
    return _finalize([{"start": start, "end": start, "text": body} for start, body in raw])


def normalize_segments(items: object) -> list[dict]:
    """校验并规整外部(bookmarklet)送来的 segments。"""
    if not isinstance(items, list) or not items:
        raise TranscriptImportError("字幕数据为空或格式不对")
    cleaned: list[dict] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        text = str(item.get("text") or "").strip()
        if not text:
            continue
        try:
            start = float(item.get("start") or 0)
            end = float(item.get("end") if item.get("end") is not None else start)
        except (TypeError, ValueError):
            continue
        if start < 0 or start > 86400 * 2:
            continue
        cleaned.append({"start": start, "end": max(end, start), "text": text[:MAX_TEXT]})
    if not cleaned:
        raise TranscriptImportError("字幕数据里没有有效的文字行")
    return _finalize(cleaned)


def _finalize(segments: list[dict]) -> list[dict]:
    """排序、补 end(用下一句的 start)、限量。"""
    if len(segments) > MAX_SEGMENTS:
        raise TranscriptImportError(f"字幕行数超出上限（{MAX_SEGMENTS}）")
    segments.sort(key=lambda s: s["start"])
    for index, segment in enumerate(segments):
        segment["text"] = str(segment["text"])[:MAX_TEXT].strip()
        segment["start"] = round(float(segment["start"]), 3)
        following = segments[index + 1]["start"] if index + 1 < len(segments) else None
        end = float(segment.get("end") or 0)
        if following is not None and (end <= segment["start"] or end > following):
            end = following
        if end <= segment["start"]:
            end = segment["start"] + 4.0  # 末句给个合理时长
        segment["end"] = round(end, 3)
    return segments
