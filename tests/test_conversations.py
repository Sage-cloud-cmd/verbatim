from __future__ import annotations

import os
import tempfile
from datetime import datetime, timedelta, timezone

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-chat-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage


EMAIL = "chat@example.com"
PASSWORD = "ChatPass123!"


@pytest.fixture()
def client(monkeypatch):
    storage.init_db()
    with app_module._rate_lock:
        app_module._rate_attempts.clear()
    owner = storage.ensure_admin(EMAIL, auth.hash_password(PASSWORD))
    with storage.connect() as conn:
        conn.execute("DELETE FROM chat_threads")
        conn.execute("DELETE FROM tasks")
    storage.create_task({
        "id": "chat-task", "owner_id": owner["id"], "title": "规划方法",
        "source_type": "youtube", "source": "https://youtu.be/example",
        "status": "success", "segments": [
            {"start": 0, "end": 10, "text": "先看清问题，再选择规划方法。"},
            {"start": 67, "end": 80, "text": "Grilling 适合快速验证模糊需求。"},
            {"start": 144, "end": 160, "text": "最后建议根据团队复杂度组合使用。"},
        ],
    })
    calls = []

    def teacher(question, segments, ai_config=None, history=None, focus=None):
        calls.append({"question": question, "history": history or [], "focus": focus})
        return {
            "answer": "**结论**：先验证问题，再选方法。[01:07]",
            "followups": ["你的场景里最不确定的部分是什么？", "你会怎样验证它？"],
            "citations": [67.0], "mode": "ai", "notice": "test",
        }

    monkeypatch.setattr(app_module, "answer_question", teacher)
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield test_client, calls, owner


def test_teacher_chat_persists_context_and_sliding_expiry(client):
    http, calls, _ = client
    first = http.post("/api/tasks/chat-task/questions", json={"question": "我应该怎么选？"})
    assert first.status_code == 200
    body = first.json()
    thread_id = body["thread"]["id"]
    assert body["followups"] and body["citations"] == [67.0]
    assert body["thread"]["remaining_seconds"] > 6 * 24 * 3600

    second = http.post("/api/tasks/chat-task/questions", json={
        "question": "能结合上一条再解释吗？", "thread_id": thread_id,
        "focus_time": 67, "focus_label": "快速验证",
    })
    assert second.status_code == 200
    assert len(calls[1]["history"]) == 2
    assert calls[1]["focus"] == {"time": 67.0, "label": "快速验证"}

    detail = http.get(f"/api/tasks/chat-task/conversations/{thread_id}").json()
    assert [message["role"] for message in detail["messages"]] == ["user", "assistant", "user", "assistant"]
    assert detail["messages"][-1]["followups"] == body["followups"]
    listing = http.get("/api/tasks/chat-task/conversations").json()
    assert listing["retention_hours"] == 168
    assert listing["items"][0]["message_count"] == 4


def test_chat_can_export_delete_and_expires_without_copying_transcript(client):
    http, _, owner = client
    result = http.post("/api/tasks/chat-task/questions", json={"question": "总结一下"}).json()
    thread_id = result["thread"]["id"]
    exported = http.get(f"/api/tasks/chat-task/conversations/{thread_id}/export")
    assert exported.status_code == 200
    assert "# 总结一下" in exported.text and "## AI 老师" in exported.text
    assert "Grilling 适合快速验证模糊需求" not in exported.text

    expired_at = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
    with storage.connect() as conn:
        conn.execute("UPDATE chat_threads SET expires_at=? WHERE id=?", (expired_at, thread_id))
    assert storage.cleanup_expired_chat_threads() == 1
    assert http.get(f"/api/tasks/chat-task/conversations/{thread_id}").status_code == 404

    thread = storage.create_chat_thread("chat-task", owner["id"], "随任务删除")
    storage.append_chat_message(thread["id"], task_id="chat-task", owner_id=owner["id"], role="user", content="测试")
    storage.delete_task("chat-task")
    with storage.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM chat_threads WHERE id=?", (thread["id"],)).fetchone()[0] == 0


def test_slow_answer_is_not_persisted_after_transcript_changes(client, monkeypatch):
    http, _, owner = client

    def stale_teacher(*_args, **_kwargs):
        storage.update_task("chat-task", segments=[
            {"start": 0, "end": 10, "text": "问答生成期间被修改的新字幕"},
        ])
        return {"answer": "旧字幕答案", "followups": [], "citations": [], "mode": "ai", "notice": "test"}

    monkeypatch.setattr(app_module, "answer_question", stale_teacher)
    response = http.post("/api/tasks/chat-task/questions", json={"question": "这段说了什么？"})
    assert response.status_code == 409
    assert storage.list_chat_threads("chat-task", owner["id"]) == []


def test_transcript_edit_keeps_old_conversation_as_read_only_history(client):
    http, calls, _ = client
    first = http.post("/api/tasks/chat-task/questions", json={"question": "原字幕讲了什么？"})
    assert first.status_code == 200
    old_thread_id = first.json()["thread"]["id"]
    assert first.json()["thread"]["content_revision"] == 0

    before = http.get("/api/tasks/chat-task").json()
    edited = http.patch("/api/tasks/chat-task/segments/0", json={
        "text": "字幕已经修改，旧问答只应作为历史保留。",
        "expected_content_revision": before["content_revision"],
    })
    assert edited.status_code == 200
    current_revision = edited.json()["content_revision"]

    listing = http.get("/api/tasks/chat-task/conversations").json()
    old = next(item for item in listing["items"] if item["id"] == old_thread_id)
    assert old["stale"] is True and old["content_revision"] == 0
    detail = http.get(f"/api/tasks/chat-task/conversations/{old_thread_id}").json()
    assert detail["thread"]["stale"] is True
    assert [message["role"] for message in detail["messages"]] == ["user", "assistant"]
    exported = http.get(f"/api/tasks/chat-task/conversations/{old_thread_id}/export")
    assert "此对话基于旧字幕版本" in exported.text

    stale_continue = http.post("/api/tasks/chat-task/questions", json={
        "question": "继续旧对话", "thread_id": old_thread_id,
    })
    assert stale_continue.status_code == 409
    assert len(calls) == 1  # 在调用 AI 前就拒绝，旧历史不会混入新字幕。

    fresh = http.post("/api/tasks/chat-task/questions", json={"question": "按新字幕重新回答"})
    assert fresh.status_code == 200
    assert fresh.json()["thread"]["id"] != old_thread_id
    assert fresh.json()["thread"]["content_revision"] == current_revision
    assert fresh.json()["thread"]["stale"] is False


def test_concurrent_thread_delete_cannot_leave_half_a_turn(client, monkeypatch):
    http, _, owner = client
    thread = storage.create_chat_thread("chat-task", owner["id"], "即将删除")

    def deleting_teacher(*_args, **_kwargs):
        assert storage.delete_chat_thread(thread["id"], task_id="chat-task", owner_id=owner["id"])
        return {"answer": "不应落库", "followups": [], "citations": [], "mode": "ai", "notice": "test"}

    monkeypatch.setattr(app_module, "answer_question", deleting_teacher)
    response = http.post("/api/tasks/chat-task/questions", json={
        "question": "继续回答", "thread_id": thread["id"],
    })
    assert response.status_code == 409
    with storage.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM chat_messages WHERE thread_id=?", (thread["id"],)).fetchone()[0] == 0
