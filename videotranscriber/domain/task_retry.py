"""失败任务能否重试的唯一判定。

【为什么要有这个模块】
契约审计发现：老前端用 `!['demo','douyin'].includes(source_type) && !imported_transcript`
自己判一遍要不要显示「重试」，但**没有复现「媒体文件是否还在」这一条**。
于是 upload / xiaoe 的失败任务在媒体被清理之后，前端仍然显示可点的重试按钮，
点下去必得 409。按钮能点却必然失败，是最难受的一类交互缺陷。

解法不是把同一套 if 在前端再抄一遍（抄一遍就会再漂移一次），而是让前后端共用
这一个函数：HTTP 路由用它拒绝请求，任务列表用它给出 `retryable` 与
`retry_block_reason`，前端只读这两个字段，不再自己推断。

本模块不依赖 FastAPI、不依赖数据库，只认一个任务字典。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Mapping

# 媒体文件被保留在服务器上的两类来源。其余来源要么本来就没有本地媒体
# （bilibili 每次重新抓取），要么明确不允许重试。
_LOCAL_MEDIA_SOURCES = {"upload", "xiaoe"}

_MISSING_MEDIA_MESSAGE = {
    "xiaoe": "小鹅通临时音频已不存在，请回到原视频页重新导入",
    "upload": "上传媒体已不存在，请重新上传",
}


def retry_block_reason(task: Mapping[str, Any]) -> str | None:
    """返回不能重试的原因；返回 None 表示可以重试。

    文案就是 HTTP 409 会返回给用户的那一句，前端可以直接展示，
    不需要再维护第二套解释。
    """
    if task.get("status") != "failed":
        return "只有失败任务可以重试"
    source_type = task.get("source_type")
    if source_type == "demo":
        return "演示任务没有真实媒体，不能重试"
    if task.get("imported_transcript"):
        return "浏览器导入的字幕不能重新转录；请回到原视频页再次导入"
    if source_type == "douyin":
        return "抖音临时音频不会保留；请从原视频页面重新导入"
    if source_type in _LOCAL_MEDIA_SOURCES:
        media_path = task.get("media_path")
        if not media_path or not Path(str(media_path)).is_file():
            return _MISSING_MEDIA_MESSAGE[str(source_type)]
    return None


def can_retry(task: Mapping[str, Any]) -> bool:
    return retry_block_reason(task) is None
