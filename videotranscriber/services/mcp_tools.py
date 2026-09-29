"""MCP 工具的输出:把任务数据排成 AI 工具好读的 Markdown。

这里只做格式化与分页,不碰鉴权和数据库;调用方(`api/mcp.py`)负责按令牌主人
取数据。输出里只出现原站页面链接(B 站/YouTube/抖音/小鹅通的页面深链)和 VT 详情页
链接,**不出现**媒体文件地址、`/api/tasks/{id}/media`、服务器路径或任何密钥。
"""

from __future__ import annotations

from typing import Any, Iterable

from videotranscriber.services.content import link_timestamps, origin_deeplink, reading_paragraphs

TRANSCRIPT_CHARS_DEFAULT = 8000
TRANSCRIPT_CHARS_MIN = 1000
TRANSCRIPT_CHARS_MAX = 20000

PLATFORM_LABELS = {
    "bilibili": "B 站",
    "youtube": "YouTube",
    "douyin": "抖音",
    "xiaoe": "小鹅通",
    "upload": "本地上传",
    "url": "网络媒体",
}
STATUS_LABELS = {
    "pending": "排队中",
    "processing": "转录中",
    "success": "已完成",
    "failed": "失败",
}


def clamp(value: int, low: int, high: int) -> int:
    return max(low, min(high, int(value)))


def stamp(seconds: float) -> str:
    total = max(0, int(seconds or 0))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes:02d}:{secs:02d}"


def _seconds_text(value: float) -> str:
    return f"{float(value):.3f}".rstrip("0").rstrip(".")


def _platform(item: dict[str, Any]) -> str:
    source_type = str(item.get("source_type") or "")
    return PLATFORM_LABELS.get(source_type, source_type or "未知来源")


def _status(item: dict[str, Any]) -> str:
    status = str(item.get("status") or "pending")
    return STATUS_LABELS.get(status, status)


def detail_url(base_url: str, task_id: str) -> str:
    return f"{base_url.rstrip('/')}/tasks/{task_id}"


def _stamped(item: dict[str, Any], seconds: float) -> str:
    link = origin_deeplink(item, seconds)
    return f"[{stamp(seconds)}]({link})" if link else f"[{stamp(seconds)}]"


def not_ready(item: dict[str, Any], base_url: str) -> str:
    """任务还没完成时,笔记/原文类工具统一给出的说明。"""
    lines = [f"「{item.get('title') or '这个视频'}」还没有转录完成：{_status(item)}。"]
    if item.get("status") == "failed" and item.get("error"):
        lines.append(f"失败原因：{item['error']}")
    elif item.get("stage"):
        lines.append(f"当前阶段：{item['stage']}")
    lines.append(f"可以用 get_video_status 查询进度。详情页：{detail_url(base_url, item['id'])}")
    return "\n".join(lines)


def format_video_list(items: list[dict[str, Any]], base_url: str) -> str:
    if not items:
        return "还没有任何视频。可以用 transcribe_video 提交一个 B 站链接，或在 VT 网页里上传。"
    lines = [f"最近的 {len(items)} 个视频（新的在前）：", ""]
    for index, item in enumerate(items, 1):
        facts = [_platform(item), _status(item)]
        if float(item.get("duration") or 0) > 0:
            facts.append(f"时长 {stamp(item['duration'])}")
        if item.get("status") == "success":
            facts.append("有 AI 笔记" if item.get("has_notes") else "暂无 AI 笔记")
        lines.append(f"{index}. **{item.get('title') or '未命名视频'}** — {' · '.join(facts)}")
        created = str(item.get("created_at") or "")[:10]
        lines.append(f"   task_id: `{item['id']}`" + (f" · 创建于 {created}" if created else "")
                     + f" · 详情：{detail_url(base_url, item['id'])}")
    return "\n".join(lines)


def format_search(
    query: str,
    results: list[dict[str, Any]],
    tasks_by_id: dict[str, dict[str, Any]],
    base_url: str,
) -> str:
    if not results:
        return f"在已完成的视频里没有找到「{query}」。"
    lines = [f"「{query}」出现在 {len(results)} 个视频里：", ""]
    for result in results:
        item = tasks_by_id.get(result["task_id"], {"id": result["task_id"]})
        title = result.get("title") or "未命名视频"
        lines.append(f"### {title}")
        lines.append(f"task_id: `{result['task_id']}` · {_platform(result)} · 详情：{detail_url(base_url, result['task_id'])}")
        if result.get("title_match") and not result.get("hits"):
            lines.append("- 标题命中")
        for hit in result.get("hits") or []:
            lines.append(f"- {_stamped(item, hit['start'])} {hit['text']}")
        lines.append("")
    return "\n".join(lines).rstrip()


def format_submission(task: dict[str, Any], duplicate: bool, base_url: str) -> str:
    lines = [
        ("这个链接已经有任务，直接复用：" if duplicate else "已提交转录：") + f"**{task.get('title') or '视频任务'}**",
        f"task_id: `{task['id']}` · 状态：{_status(task)}",
        f"详情页：{detail_url(base_url, task['id'])}",
    ]
    if task.get("status") == "success":
        lines.append("已经转录完成，可以直接用 get_video_notes 或 get_transcript。")
    else:
        lines.append("转录需要几分钟。用 get_video_status 查询进度，完成后再用 get_video_notes / get_transcript。")
    return "\n".join(lines)


def format_status(item: dict[str, Any], base_url: str) -> str:
    lines = [f"**{item.get('title') or '视频任务'}**",
             f"状态：{_status(item)} · 进度 {int(item.get('progress') or 0)}%"]
    if item.get("stage"):
        lines.append(f"阶段：{item['stage']}")
    if item.get("status") == "pending" and item.get("queue_position"):
        queue = f"排队第 {int(item['queue_position'])} 位"
        eta = item.get("queue_eta_seconds")
        if eta:
            queue += f"，预计约 {max(1, round(float(eta) / 60))} 分钟后开始"
        lines.append(queue)
    if item.get("status") == "failed" and item.get("error"):
        lines.append(f"失败原因：{item['error']}")
    if item.get("status") == "success":
        lines.append("已完成，可以用 get_video_notes 取笔记，或用 get_transcript 取原文。")
    lines.append(f"详情页：{detail_url(base_url, item['id'])}")
    return "\n".join(lines)


def format_notes(item: dict[str, Any], base_url: str) -> str:
    if item.get("status") != "success":
        return not_ready(item, base_url)
    lines = [f"# {item.get('title') or '未命名视频'}", ""]
    facts = [f"来源：{_platform(item)}"]
    page = origin_deeplink(item)
    if page:
        facts.append(f"原视频：{page}")
    if float(item.get("duration") or 0) > 0:
        facts.append(f"时长：{stamp(item['duration'])}")
    facts.append(f"VT 详情页：{detail_url(base_url, item['id'])}")
    lines.extend(f"- {fact}" for fact in facts)
    lines.append("")
    summary = str(item.get("summary_md") or "").strip()
    lines.append("## AI 笔记")
    if summary:
        lines.append(link_timestamps(summary, item))
    else:
        lines.append("这个视频还没有生成 AI 笔记。可以到 VT 详情页生成，或者用 get_transcript 读原文。")
    chapters = item.get("chapters") or []
    if chapters:
        lines.extend(["", "## 章节"])
        for chapter in chapters:
            heading = str(chapter.get("title") or "").strip() or "未命名章节"
            line = f"- {_stamped(item, float(chapter.get('start') or 0))} {heading}"
            detail = str(chapter.get("summary") or "").strip()
            if detail and detail != heading:
                line += f" — {detail}"
            lines.append(line)
    return "\n".join(lines)


def transcript_page(
    item: dict[str, Any],
    base_url: str,
    start_seconds: float = 0,
    max_chars: int = TRANSCRIPT_CHARS_DEFAULT,
) -> tuple[str, float | None]:
    """从 ``start_seconds`` 所在的段落开始,按段落取原文,不超过 ``max_chars``。

    返回 (文本, 下一页的 start_seconds 或 None)。翻页用段落起点衔接:下一页从第一个
    没放进本页的段落开始,不重复也不遗漏。单个段落比 ``max_chars`` 还长时整段放入,
    保证每页至少前进一段。
    """
    if item.get("status") != "success":
        return not_ready(item, base_url), None
    limit = clamp(max_chars, TRANSCRIPT_CHARS_MIN, TRANSCRIPT_CHARS_MAX)
    paragraphs = [p for p in reading_paragraphs(item) if str(p.get("text") or "").strip()]
    title = item.get("title") or "未命名视频"
    if not paragraphs:
        return f"「{title}」没有可读的原文。", None
    start = max(0.0, float(start_seconds or 0))
    first = 0
    for index, paragraph in enumerate(paragraphs):
        if float(paragraph["start"]) <= start:
            first = index
        else:
            break
    header = f"# {title} — 原文（从 {stamp(paragraphs[first]['start'])} 起）\n\n"
    body: list[str] = []
    used = len(header)
    next_start: float | None = None
    for paragraph in paragraphs[first:]:
        line = f"{_stamped(item, float(paragraph['start']))} {str(paragraph['text']).strip()}"
        if body and used + len(line) + 1 > limit:
            next_start = float(paragraph["start"])
            break
        body.append(line)
        used += len(line) + 1
    text = header + "\n".join(body)
    if next_start is None:
        text += "\n\n（已到结尾）"
    else:
        text += (f"\n\n（未完）下一页：get_transcript(task_id=\"{item['id']}\", "
                 f"start_seconds={_seconds_text(next_start)})")
    return text, next_start


def index_tasks(tasks: Iterable[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {str(task["id"]): task for task in tasks}
