"""Conversation, export, and Obsidian HTTP controllers."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import PlainTextResponse

from videotranscriber.api.schemas import ConversationInput


@dataclass(frozen=True)
class ConversationRouteDependencies:
    get_task: Callable[..., dict | None]
    cleanup_expired_chat_threads: Callable[..., Any]
    list_chat_threads: Callable[..., list[dict]]
    create_chat_thread: Callable[..., dict]
    get_chat_thread: Callable[..., dict | None]
    list_chat_messages: Callable[..., list[dict]]
    delete_chat_thread: Callable[..., bool]
    delete_task_chat_threads: Callable[..., int]
    export_content: Callable[[dict, str], tuple[str, str]]
    obsidian_target_dir: Callable[[], Path | None]
    build_obsidian_note: Callable[[dict], tuple[str, str]]
    vault_root: Callable[[], Path]
    user_retention_hours: Callable[[dict], int]


def _public_chat_thread(thread: dict, current_content_revision: int | None = None) -> dict:
    expires = datetime.fromisoformat(thread["expires_at"]).astimezone(timezone.utc)
    remaining = max(0, int((expires - datetime.now(timezone.utc)).total_seconds()))
    source_revision = int(thread.get("content_revision") or 0)
    return {
        **thread, "content_revision": source_revision,
        "stale": current_content_revision is not None and source_revision != current_content_revision,
        "remaining_seconds": remaining, "expires_soon": remaining <= 86400,
    }


def build_conversation_router(deps: ConversationRouteDependencies) -> APIRouter:
    router = APIRouter(tags=["conversations"])

    @router.get("/api/tasks/{task_id}/conversations")
    def task_conversations(task_id: str, request: Request) -> dict:
        owner_id = request.state.user["id"]
        task = deps.get_task(task_id, owner_id=owner_id)
        if not task:
            raise HTTPException(404, "任务不存在")
        deps.cleanup_expired_chat_threads()
        revision = int(task.get("content_revision") or 0)
        return {"items": [_public_chat_thread(item, revision) for item in deps.list_chat_threads(task_id, owner_id)],
                "retention_hours": deps.user_retention_hours(request.state.user)}

    @router.post("/api/tasks/{task_id}/conversations")
    def task_conversation_create(task_id: str, payload: ConversationInput, request: Request) -> dict:
        owner_id = request.state.user["id"]
        task = deps.get_task(task_id, owner_id=owner_id)
        if not task:
            raise HTTPException(404, "任务不存在")
        try:
            thread = deps.create_chat_thread(task_id, owner_id, payload.title,
                                              retention_hours=deps.user_retention_hours(request.state.user))
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        return _public_chat_thread(thread, int(task.get("content_revision") or 0))

    @router.get("/api/tasks/{task_id}/conversations/{thread_id}")
    def task_conversation(task_id: str, thread_id: str, request: Request) -> dict:
        owner_id = request.state.user["id"]
        task = deps.get_task(task_id, owner_id=owner_id)
        thread = deps.get_chat_thread(thread_id, task_id=task_id, owner_id=owner_id)
        if not task or not thread:
            raise HTTPException(404, "对话不存在或已过期")
        return {"thread": _public_chat_thread(thread, int(task.get("content_revision") or 0)),
                "messages": deps.list_chat_messages(thread_id, task_id=task_id, owner_id=owner_id)}

    @router.delete("/api/tasks/{task_id}/conversations/{thread_id}")
    def task_conversation_delete(task_id: str, thread_id: str, request: Request) -> dict:
        deleted = deps.delete_chat_thread(thread_id, task_id=task_id, owner_id=request.state.user["id"])
        if not deleted:
            raise HTTPException(404, "对话不存在")
        return {"deleted": True}

    @router.delete("/api/tasks/{task_id}/conversations")
    def task_conversations_delete(task_id: str, request: Request) -> dict:
        owner_id = request.state.user["id"]
        if not deps.get_task(task_id, owner_id=owner_id):
            raise HTTPException(404, "任务不存在")
        return {"deleted": deps.delete_task_chat_threads(task_id, owner_id=owner_id)}

    @router.get("/api/tasks/{task_id}/conversations/{thread_id}/export")
    def task_conversation_export(task_id: str, thread_id: str, request: Request) -> PlainTextResponse:
        owner_id = request.state.user["id"]
        task = deps.get_task(task_id, owner_id=owner_id)
        thread = deps.get_chat_thread(thread_id, task_id=task_id, owner_id=owner_id)
        if not task or not thread:
            raise HTTPException(404, "对话不存在")
        messages = deps.list_chat_messages(thread_id, task_id=task_id, owner_id=owner_id)
        lines = [f"# {thread['title']}", "", f"> 视频：{task['title']}", f"> 对话更新：{thread['updated_at']}", ""]
        if int(thread.get("content_revision") or 0) != int(task.get("content_revision") or 0):
            lines.extend(["> ⚠️ 此对话基于旧字幕版本，仅作为历史记录保留。", ""])
        for message in messages:
            lines.extend(["## 我" if message["role"] == "user" else "## AI 老师", "", message["content"], ""])
            if message.get("followups"):
                lines.extend(["**继续思考**", *[f"- {value}" for value in message["followups"]], ""])
        safe_id = "".join(char for char in thread_id if char.isalnum())[:32] or "conversation"
        return PlainTextResponse("\n".join(lines), media_type="text/markdown; charset=utf-8",
                                 headers={"Content-Disposition": f'attachment; filename="conversation-{safe_id}.md"'})

    @router.get("/api/tasks/{task_id}/export/{export_format}")
    def task_export(task_id: str, export_format: str, request: Request) -> PlainTextResponse:
        item = deps.get_task(task_id, owner_id=request.state.user["id"])
        if not item:
            raise HTTPException(404, "任务不存在")
        if item["status"] != "success":
            raise HTTPException(409, "任务尚未成功，不能导出")
        try:
            content, media_type = deps.export_content(item, export_format)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        extension = "md" if export_format.lower() == "markdown" else export_format.lower()
        safe_id = "".join(char for char in task_id if char.isalnum() or char in "-_")[:80] or "transcript"
        return PlainTextResponse(content, media_type=media_type,
                                 headers={"Content-Disposition": f'attachment; filename="{safe_id}.{extension}"'})

    @router.post("/api/tasks/{task_id}/obsidian", status_code=201)
    def task_to_obsidian(task_id: str, request: Request) -> dict:
        target = deps.obsidian_target_dir()
        if target is None:
            raise HTTPException(409, "未配置 Obsidian 库（OBSIDIAN_VAULT_DIR），此功能仅本地可用")
        item = deps.get_task(task_id, owner_id=request.state.user["id"])
        if not item:
            raise HTTPException(404, "任务不存在")
        if item["status"] != "success":
            raise HTTPException(409, "任务尚未成功，不能存入 Obsidian")
        try:
            name, content = deps.build_obsidian_note(item)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        target.mkdir(parents=True, exist_ok=True)
        destination = target / f"{name}.md"
        counter = 2
        while destination.exists():
            destination = target / f"{name} {counter}.md"
            counter += 1
        destination.write_text(content, encoding="utf-8")
        return {"saved": True, "note_path": str(destination.relative_to(deps.vault_root()))}

    return router
