"""Core task, storage, search, and media controllers."""

from __future__ import annotations

import hashlib
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse

from videotranscriber.api.schemas import (
    MindmapUpdateInput,
    SegmentUpdateInput,
    StorageCleanupInput,
    StorageSettingsInput,
    TaskTitleUpdateInput,
)


@dataclass(frozen=True)
class CoreRouteDependencies:
    """Application-owned services passed explicitly to the core HTTP routes."""

    list_task_summaries: Callable[..., list[dict]]
    list_tasks: Callable[..., list[dict]]
    get_task: Callable[..., dict | None]
    update_task: Callable[..., dict | None]
    create_task: Callable[[dict], dict]
    delete_task: Callable[..., bool]
    user_storage_summary: Callable[[str], dict]
    set_user_retention_days: Callable[[str, int], dict | None]
    cleanup_expired_tasks: Callable[..., dict]
    delete_finished_tasks: Callable[[str], dict]
    ensure_intake_capacity: Callable[[str | None], None]
    raise_write_conflict: Callable[[str, str], None]
    classify_notes_summary: Callable[[str, list[dict], str], str]
    queue_task: Callable[..., dict | None]
    upload_dir: Path


def build_core_router(deps: CoreRouteDependencies) -> APIRouter:
    router = APIRouter(tags=["core"])

    def derivative_meta(item: dict) -> dict:
        return {
            "content_revision": int(item.get("content_revision") or 0),
            "mindmap_revision": int(item.get("mindmap_revision") or 0),
            "mindmap_source_signature": mindmap_source_signature(item.get("summary_md") or ""),
            "summary_mode": deps.classify_notes_summary(
                item.get("title") or "转录总结",
                item.get("segments") or [],
                item.get("summary_md") or "",
            ),
        }

    @router.get("/api/tasks")
    def tasks_index(request: Request, view: Optional[str] = None) -> list[dict]:
        owner_id = request.state.user["id"]
        if view == "list":
            return deps.list_task_summaries(owner_id=owner_id)
        return deps.list_tasks(owner_id=owner_id)

    @router.get("/api/storage")
    def storage_status(request: Request) -> dict:
        return deps.user_storage_summary(request.state.user["id"])

    @router.patch("/api/storage")
    def storage_settings(payload: StorageSettingsInput, request: Request) -> dict:
        try:
            user = deps.set_user_retention_days(request.state.user["id"], payload.retention_days)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        if not user:
            raise HTTPException(404, "用户不存在")
        return deps.user_storage_summary(user["id"])

    @router.post("/api/storage/cleanup")
    def storage_cleanup(payload: StorageCleanupInput, request: Request) -> dict:
        owner_id = request.state.user["id"]
        if payload.mode == "expired":
            result = deps.cleanup_expired_tasks(datetime.now(timezone.utc), owner_id=owner_id)
        elif payload.mode == "finished":
            result = deps.delete_finished_tasks(owner_id)
        else:
            raise HTTPException(400, "清理方式无效")
        public_result = {
            "deleted": result.get("deleted") or [],
            "failed_count": len(result.get("failed") or {}),
            "freed_bytes": int(result.get("freed_bytes") or 0),
        }
        return {"result": public_result, "storage": deps.user_storage_summary(owner_id)}

    @router.get("/api/search")
    def search_transcripts(request: Request, q: str = "") -> dict:
        query = q.strip()
        if len(query) < 2:
            return {"query": query, "results": []}
        needle = query.lower()
        results: list[dict] = []
        for task in deps.list_tasks(owner_id=request.state.user["id"]):
            if task.get("status") != "success":
                continue
            title = task.get("title") or ""
            title_match = needle in title.lower()
            hits: list[dict] = []
            for segment in task.get("segments") or []:
                text = (segment.get("text") or "").strip()
                if text and needle in text.lower():
                    hits.append({"start": float(segment.get("start") or 0), "text": text[:200]})
                    if len(hits) >= 5:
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
                if len(results) >= 30:
                    break
        return {"query": query, "results": results}

    @router.get("/api/tasks/{task_id}")
    def task_detail(task_id: str, request: Request) -> dict:
        item = deps.get_task(task_id, owner_id=request.state.user["id"])
        if not item:
            raise HTTPException(404, "任务不存在")
        item.update(derivative_meta(item))
        return item

    @router.patch("/api/tasks/{task_id}")
    def task_title_update(
        task_id: str,
        payload: TaskTitleUpdateInput,
        request: Request,
    ) -> dict:
        owner_id = request.state.user["id"]
        item = deps.get_task(task_id, owner_id=owner_id)
        if not item:
            raise HTTPException(404, "任务不存在")
        title = normalize_task_title(payload.title)
        if payload.expected_title_revision != int(item.get("title_revision") or 0):
            raise HTTPException(409, "名称已在其他页面修改，本次没有覆盖；请刷新后重试")
        if title == (item.get("title") or ""):
            return {
                "id": item["id"],
                "title": title,
                "title_revision": item["title_revision"],
                "updated_at": item["updated_at"],
            }
        updated = deps.update_task(
            task_id,
            expected_owner_id=owner_id,
            expected_title_revision=payload.expected_title_revision,
            title=title,
            title_user_edited=True,
        )
        if not updated:
            deps.raise_write_conflict(owner_id, "名称已在其他页面修改，本次没有覆盖；请刷新后重试")
        return {
            "id": updated["id"],
            "title": updated["title"],
            "title_revision": updated["title_revision"],
            "updated_at": updated["updated_at"],
        }

    @router.patch("/api/tasks/{task_id}/mindmap")
    def task_mindmap_update(
        task_id: str,
        payload: MindmapUpdateInput,
        request: Request,
    ) -> dict:
        owner_id = request.state.user["id"]
        item = deps.get_task(task_id, owner_id=owner_id)
        if not item:
            raise HTTPException(404, "任务不存在")
        if item["status"] != "success":
            raise HTTPException(409, "任务尚未成功，不能编辑思维导图")
        current_source_signature = mindmap_source_signature(item.get("summary_md") or "")
        if payload.source_signature != current_source_signature:
            raise HTTPException(409, "笔记已变化，知识图修改基于旧内容，未保存；请刷新后重试")
        if payload.expected_mindmap_revision != int(item.get("mindmap_revision") or 0):
            raise HTTPException(409, "知识图已在其他页面修改，未覆盖对方的新版本；请刷新后重试")
        node_ids = {*payload.nodes, *payload.positions}
        if any(not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", node_id) for node_id in node_ids):
            raise HTTPException(422, "节点 ID 格式不正确")
        mindmap = {
            "source_signature": current_source_signature,
            "nodes": {
                node_id: node.model_dump()
                for node_id, node in payload.nodes.items()
            },
            "positions": {
                node_id: position.model_dump()
                for node_id, position in payload.positions.items()
            },
        }
        updated = deps.update_task(
            task_id,
            expected_owner_id=owner_id,
            expected_summary_md=item.get("summary_md") or "",
            expected_mindmap_revision=payload.expected_mindmap_revision,
            mindmap=mindmap,
        )
        if not updated:
            deps.raise_write_conflict(owner_id, "笔记或知识图已变化，本次修改未保存；请刷新后重试")
        return {
            "mindmap": updated["mindmap"],
            "updated_at": updated["updated_at"],
            **derivative_meta(updated),
        }

    @router.patch("/api/tasks/{task_id}/segments/{segment_index}")
    def task_segment_update(
        task_id: str,
        segment_index: int,
        payload: SegmentUpdateInput,
        request: Request,
    ) -> dict:
        owner_id = request.state.user["id"]
        item = deps.get_task(task_id, owner_id=owner_id)
        if not item:
            raise HTTPException(404, "任务不存在")
        if item["status"] != "success":
            raise HTTPException(409, "任务尚未成功，不能编辑片段")
        if payload.expected_content_revision != int(item.get("content_revision") or 0):
            raise HTTPException(409, "字幕已在其他页面修改，本次编辑未覆盖新版本；请刷新后重试")
        segments = list(item.get("segments") or [])
        if segment_index < 0 or segment_index >= len(segments):
            raise HTTPException(404, "片段不存在")
        text = "\n".join(" ".join(line.split()) for line in payload.text.splitlines()).strip()
        if not text:
            raise HTTPException(400, "片段文本不能为空")
        if len(text) > 5000:
            raise HTTPException(400, "片段文本不能超过 5000 字符")
        segments[segment_index] = {**segments[segment_index], "text": text}
        translations = list(item.get("translations") or [])
        if segment_index < len(translations):
            translations[segment_index] = ""
        updated = deps.update_task(
            task_id,
            expected_owner_id=owner_id,
            expected_content_revision=payload.expected_content_revision,
            segments=segments,
            translations=translations,
            translation_generation=None,
            paragraphs=[],
            summary_md="",
            chapters=[],
            mindmap={},
        )
        if not updated:
            deps.raise_write_conflict(owner_id, "字幕已在其他页面修改，本次编辑未覆盖新版本；请刷新后重试")
        return {
            "segment": updated["segments"][segment_index],
            "translations": updated.get("translations") or [],
            "translation_lang": updated.get("translation_lang"),
            "translation_generation": updated.get("translation_generation"),
            "translation_visible": bool(updated.get("translation_visible")),
            "paragraphs": updated.get("paragraphs") or [],
            "summary_md": updated.get("summary_md") or "",
            "chapters": updated.get("chapters") or [],
            "mindmap": updated.get("mindmap") or {},
            "updated_at": updated["updated_at"],
            **derivative_meta(updated),
        }

    @router.get("/api/tasks/{task_id}/media")
    def task_media(task_id: str, request: Request) -> FileResponse:
        item = deps.get_task(task_id, owner_id=request.state.user["id"])
        if not item:
            raise HTTPException(404, "任务不存在")
        media_path = item.get("media_path")
        if not media_path or not Path(media_path).is_file():
            raise HTTPException(404, "此任务没有可播放的本地媒体")
        resolved = Path(media_path).resolve()
        try:
            resolved.relative_to(deps.upload_dir.resolve())
        except ValueError as exc:
            raise HTTPException(403, "媒体路径不受信任") from exc
        return FileResponse(resolved, filename=None)

    @router.post("/api/tasks/{task_id}/retry", status_code=202)
    def task_retry(task_id: str, request: Request) -> dict:
        owner_id = request.state.user["id"]
        deps.ensure_intake_capacity(owner_id)
        item = deps.get_task(task_id, owner_id=owner_id)
        if not item:
            raise HTTPException(404, "任务不存在")
        if item["status"] != "failed":
            raise HTTPException(409, "只有失败任务可以重试")
        if item["source_type"] == "demo":
            raise HTTPException(409, "演示任务没有真实媒体，不能重试")
        if item.get("imported_transcript"):
            raise HTTPException(409, "浏览器导入的字幕不能重新转录；请回到原视频页再次导入")
        if item["source_type"] == "douyin":
            raise HTTPException(409, "抖音临时音频不会保留；请从原视频页面重新导入")
        if item["source_type"] in {"upload", "xiaoe"}:
            media_path = item.get("media_path")
            if not media_path or not Path(media_path).is_file():
                if item["source_type"] == "xiaoe":
                    message = "小鹅通临时音频已不存在，请回到原视频页重新导入"
                else:
                    message = "上传媒体已不存在，请重新上传"
                raise HTTPException(409, message)
        retried = deps.queue_task(
            task_id,
            expected_owner_id=owner_id,
            expected_status="failed",
            expected_content_revision=int(item.get("content_revision") or 0),
        )
        if not retried:
            deps.raise_write_conflict(owner_id, "任务状态或版本已变化，本次重试未提交；请刷新后重试")
        return retried

    @router.delete("/api/tasks/{task_id}", status_code=204)
    def task_delete(task_id: str, request: Request) -> Response:
        if not deps.delete_task(task_id, expected_owner_id=request.state.user["id"]):
            raise HTTPException(404, "任务不存在")
        return Response(status_code=204)

    @router.post("/api/tasks/demo", status_code=201)
    def demo_task(request: Request) -> dict:
        return deps.create_task(
            {
                "id": uuid.uuid4().hex,
                "owner_id": request.state.user["id"],
                "title": "演示任务（未转录）",
                "source_type": "demo",
                "source": None,
                "status": "failed",
                "progress": 0,
                "error": "演示种子不包含伪造转录；请上传真实媒体以生成内容。",
            }
        )

    return router


def normalize_task_title(value: str) -> str:
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", value):
        raise HTTPException(400, "名称包含不支持的控制字符")
    title = " ".join(value.split()).strip()
    if not title:
        raise HTTPException(400, "名称不能为空")
    if len(title) > 180:
        raise HTTPException(400, "名称不能超过 180 个字符")
    return title


def mindmap_source_signature(summary_md: str) -> str:
    return hashlib.sha256(summary_md.encode("utf-8")).hexdigest()[:24]
