"""全文搜索:在一个用户自己的转录里找关键词。

网页的 `/api/search` 和 MCP 的 `search_videos` 共用这一份实现,两边的命中规则
不会各写各的、慢慢变得不一样。
"""

from __future__ import annotations

from typing import Any, Iterable

MIN_QUERY_LENGTH = 2
MAX_RESULTS = 30
HITS_PER_TASK = 5
HIT_TEXT_LIMIT = 200


def search_transcripts(
    tasks: Iterable[dict[str, Any]],
    query: str,
    *,
    max_results: int = MAX_RESULTS,
) -> list[dict[str, Any]]:
    """按标题和逐句文本做不区分大小写的包含匹配,只看已完成的任务。

    ``tasks`` 必须已经按归属用户过滤;这里不做权限判断。
    """
    stripped = query.strip()
    if len(stripped) < MIN_QUERY_LENGTH:
        return []
    needle = stripped.lower()
    results: list[dict[str, Any]] = []
    for task in tasks:
        if task.get("status") != "success":
            continue
        title = task.get("title") or ""
        title_match = needle in title.lower()
        hits: list[dict[str, Any]] = []
        for segment in task.get("segments") or []:
            text = (segment.get("text") or "").strip()
            if text and needle in text.lower():
                hits.append({"start": float(segment.get("start") or 0), "text": text[:HIT_TEXT_LIMIT]})
                if len(hits) >= HITS_PER_TASK:
                    break
        if title_match or hits:
            results.append(
                {
                    "task_id": task["id"],
                    "title": title,
                    "source_type": task.get("source_type"),
                    "title_match": title_match,
                    "hits": hits,
                }
            )
            if len(results) >= max_results:
                break
    return results
