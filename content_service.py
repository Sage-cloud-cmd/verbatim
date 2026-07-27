from __future__ import annotations

import json
import os
import re
import socket
import urllib.error
import urllib.request
from collections import Counter
from typing import Any

AI_TIMEOUT_SECONDS = float(os.getenv("AI_TIMEOUT_SECONDS", "12"))
AI_CONTEXT_MAX_CHARS = max(1000, int(os.getenv("AI_CONTEXT_MAX_CHARS", "12000")))
WORD_RE = re.compile(r"[A-Za-z0-9_]+|[\u4e00-\u9fff]{2,}")
STOP_WORDS = {"这个", "那个", "我们", "你们", "他们", "以及", "然后", "因为", "所以", "可以", "就是", "and", "the", "that", "with", "from", "this", "have", "for"}


class ContentServiceError(RuntimeError):
    """可安全暴露错误类别、但不包含密钥或上游响应正文的内容服务错误。"""

    code = "content_service_error"


class AITimeoutError(ContentServiceError):
    code = "timeout"


class AIUpstreamError(ContentServiceError):
    code = "upstream_error"


class AIInvalidResponseError(ContentServiceError):
    code = "invalid_response"


def _segments(task: dict[str, Any]) -> list[dict[str, Any]]:
    result = []
    for raw in task.get("segments") or []:
        text = str(raw.get("text", "")).strip()
        if not text:
            continue
        start = max(0.0, float(raw.get("start", 0)))
        end = max(start, float(raw.get("end", start)))
        result.append({"start": start, "end": end, "text": text})
    return sorted(result, key=lambda item: item["start"])


def timestamp(seconds: float, srt: bool = False) -> str:
    millis = max(0, round(float(seconds) * 1000))
    hours, millis = divmod(millis, 3_600_000)
    minutes, millis = divmod(millis, 60_000)
    secs, millis = divmod(millis, 1000)
    separator = "," if srt else "."
    return f"{hours:02d}:{minutes:02d}:{secs:02d}{separator}{millis:03d}"


def _display_time(seconds: float) -> str:
    total = max(0, int(seconds))
    hours, remain = divmod(total, 3600)
    minutes, secs = divmod(remain, 60)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}" if hours else f"{minutes:02d}:{secs:02d}"


def keywords(segments: list[dict[str, Any]], limit: int = 8) -> list[str]:
    counter: Counter[str] = Counter()
    for segment in segments:
        for token in WORD_RE.findall(segment["text"].lower()):
            if token not in STOP_WORDS and len(token) > 1:
                counter[token] += 1
    return [word for word, _ in counter.most_common(limit)]


def build_chapters(task: dict[str, Any], target_seconds: float = 180.0) -> list[dict[str, Any]]:
    segments = _segments(task)
    if not segments:
        return []
    groups: list[list[dict[str, Any]]] = [[]]
    group_start = segments[0]["start"]
    for segment in segments:
        if groups[-1] and segment["start"] - group_start >= target_seconds:
            groups.append([])
            group_start = segment["start"]
        groups[-1].append(segment)
    chapters = []
    for index, group in enumerate(groups, 1):
        chapter_words = keywords(group, 3)
        title = "、".join(chapter_words) if chapter_words else group[0]["text"][:24]
        chapters.append({
            "title": title or f"章节 {index}",
            "start": group[0]["start"],
            "end": group[-1]["end"],
            "summary": " ".join(item["text"] for item in group)[:240],
        })
    return chapters


def local_summary(task: dict[str, Any], chapters: list[dict[str, Any]] | None = None) -> str:
    segments = _segments(task)
    if not segments:
        return ""
    chapters = chapters if chapters is not None else build_chapters(task)
    title = str(task.get("title") or "转录笔记")
    key_points = segments[:3]
    if len(segments) > 4:
        key_points.append(segments[len(segments) // 2])
    if len(segments) > 3:
        key_points.append(segments[-1])
    seen: set[tuple[float, str]] = set()
    lines = [f"# {title}", "", "> 由当前转录确定性生成；每条内容均附原文时间，可点击核对。", "", "## 要点"]
    for item in key_points:
        marker = (item["start"], item["text"])
        if marker not in seen:
            seen.add(marker)
            lines.append(f"- [{_display_time(item['start'])}] {item['text']}")
    lines += ["", "## 时间轴"]
    for chapter in chapters:
        lines.append(f"- **{_display_time(chapter['start'])}–{_display_time(chapter['end'])} · {chapter['title']}**：{chapter['summary']}")
    words = keywords(segments)
    lines += ["", "## 关键词", "、".join(words) if words else "（转录内容较短，暂无关键词）"]
    return "\n".join(lines).strip() + "\n"


def _bounded_transcript(segments: list[dict[str, Any]], max_chars: int = AI_CONTEXT_MAX_CHARS) -> str:
    """只序列化调用方本次传入的片段，并在片段边界截断。"""
    lines: list[str] = []
    used = 0
    for segment in segments:
        line = f"[{_display_time(segment['start'])}] {segment['text']}"
        if lines and used + len(line) + 1 > max_chars:
            break
        if not lines and len(line) > max_chars:
            line = line[:max_chars]
        lines.append(line)
        used += len(line) + 1
    return "\n".join(lines)


def _validate_summary_markdown(content: str) -> str:
    content = content.strip()
    if not content or not re.search(r"(?m)^#\s+\S", content) or not re.search(r"(?m)^##\s+\S", content):
        raise AIInvalidResponseError("AI API 返回的摘要不是规范 Markdown")
    return content


def _ai_request(system: str, user: str) -> str:
    key = os.getenv("AI_API_KEY", "").strip()
    if not key:
        raise AIUpstreamError("AI API 未配置")
    base = os.getenv("AI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    if not base.lower().startswith(("https://", "http://")):
        raise AIUpstreamError("AI API 地址无效")
    model = os.getenv("AI_MODEL", "gpt-4o-mini")
    payload = json.dumps({"model": model, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}], "temperature": 0.2}).encode()
    request = urllib.request.Request(base + "/chat/completions", data=payload, method="POST", headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=AI_TIMEOUT_SECONDS) as response:
            raw = response.read().decode("utf-8")
    except (TimeoutError, socket.timeout) as exc:
        raise AITimeoutError("AI API 请求超时") from exc
    except (urllib.error.URLError, urllib.error.HTTPError, OSError) as exc:
        raise AIUpstreamError("AI API 上游请求失败") from exc
    try:
        data = json.loads(raw)
        content = data["choices"][0]["message"]["content"]
    except (json.JSONDecodeError, KeyError, IndexError, TypeError) as exc:
        raise AIInvalidResponseError("AI API 返回非法 JSON 结构") from exc
    if not isinstance(content, str) or not content.strip():
        raise AIInvalidResponseError("AI API 返回空内容")
    return content.strip()


def generate_notes(task: dict[str, Any], prefer_ai: bool = True) -> dict[str, Any]:
    segments = _segments(task)
    if not segments:
        raise ValueError("任务没有可用于总结的转录片段")
    chapters = build_chapters(task)
    fallback = local_summary(task, chapters)
    configured = bool(os.getenv("AI_API_KEY", "").strip())
    if not prefer_ai or not configured:
        notice = "已使用确定性本地总结" if not prefer_ai else "AI API 未配置，已使用确定性本地总结"
        return {"summary_md": fallback, "chapters": chapters, "mode": "local", "notice": notice}
    transcript = _bounded_transcript(segments)
    summary = _validate_summary_markdown(_ai_request(
        "仅根据带时间戳的转录生成 Markdown 中文笔记。必须包含一级标题和至少一个二级标题；不得补充转录外事实；要点必须保留时间戳以便追溯。",
        transcript,
    ))
    return {"summary_md": summary, "chapters": chapters, "mode": "ai", "notice": "已使用兼容 AI API 生成笔记"}


def _question_terms(question: str) -> set[str]:
    terms = set(re.findall(r"[a-z0-9_]{2,}", question.lower()))
    for phrase in re.findall(r"[\u4e00-\u9fff]+", question):
        phrase = re.sub(r"(什么|是否|怎么|为何|哪里|多少|请问|视频中)", "", phrase)
        terms.update(phrase[index:index + 2] for index in range(max(0, len(phrase) - 1)))
    return terms


def answer_question(task: dict[str, Any], question: str, prefer_ai: bool = True) -> dict[str, Any]:
    question = question.strip()
    if not question:
        raise ValueError("问题不能为空")
    segments = _segments(task)
    if not segments:
        raise ValueError("任务没有可用于问答的转录片段")
    q_tokens = _question_terms(question)
    ranked = sorted(
        ((sum(token in segment["text"].lower() for token in q_tokens), segment) for segment in segments),
        key=lambda item: (-item[0], item[1]["start"]),
    )
    evidence = [segment for score, segment in ranked if score > 0][:3]
    if not evidence:
        return {"answer": "视频中无法确认", "mode": "local", "notice": "当前转录中没有支撑该问题的证据", "sources": []}
    context = _bounded_transcript(evidence)
    local = f"根据当前转录，相关内容如下：\n{context}\n\n以上回答仅基于转录原文。"
    configured = bool(os.getenv("AI_API_KEY", "").strip())
    if prefer_ai and configured:
        answer = _ai_request("仅使用给定转录证据回答；证据不足时必须回答‘视频中无法确认’。保留引用时间戳。", f"问题：{question}\n\n证据：\n{context}")
        return {"answer": answer, "mode": "ai", "notice": "已使用兼容 AI API 回答", "sources": evidence}
    notice = "已使用本地转录检索" if not prefer_ai else "AI API 未配置，已使用本地转录检索"
    return {"answer": local, "mode": "local", "notice": notice, "sources": evidence}


def export_content(task: dict[str, Any], kind: str) -> tuple[str, str, str]:
    segments = _segments(task)
    if not segments:
        raise ValueError("任务没有可导出的转录片段")
    kind = kind.lower()
    if kind == "txt":
        return "\n".join(s["text"] for s in segments) + "\n", "text/plain; charset=utf-8", "txt"
    if kind == "srt":
        blocks = [f"{i}\n{timestamp(s['start'], True)} --> {timestamp(s['end'], True)}\n{s['text']}" for i, s in enumerate(segments, 1)]
        return "\n\n".join(blocks) + "\n", "application/x-subrip; charset=utf-8", "srt"
    if kind == "vtt":
        blocks = [f"{timestamp(s['start'])} --> {timestamp(s['end'])}\n{s['text']}" for s in segments]
        return "WEBVTT\n\n" + "\n\n".join(blocks) + "\n", "text/vtt; charset=utf-8", "vtt"
    if kind in {"md", "markdown"}:
        summary = str(task.get("summary_md") or local_summary(task, task.get("chapters") or None))
        transcript = "\n".join(f"- **[{_display_time(s['start'])}]** {s['text']}" for s in segments)
        return summary.rstrip() + "\n\n## 完整转录\n\n" + transcript + "\n", "text/markdown; charset=utf-8", "md"
    raise ValueError("不支持的导出格式；请选择 txt、srt、vtt 或 md")
