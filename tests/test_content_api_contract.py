from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-content-api-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from types import SimpleNamespace

import app as app_module
import auth
import storage

PASSWORD = "ContentPass123!"
SEGMENTS = [{"start": 0, "end": 2, "text": "只属于当前视频的证据"}]


@pytest.fixture()
def matrix(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    owners = [
        storage.create_user(f"content-{i}@example.com", auth.hash_password(PASSWORD), role="user", status="approved", must_change_password=False)
        for i in (1, 2)
    ]
    for owner in owners:
        for status in ("pending", "processing", "failed", "success"):
            storage.create_task({
                "id": f"{owner['id']}-{status}", "owner_id": owner["id"], "title": status,
                "source_type": "upload", "source": "a.mp4", "status": status,
                "segments": SEGMENTS, "summary_md": "# 原摘要", "chapters": [{"title": "原章节", "start": 0, "end": 2, "summary": "原"}],
            })
        storage.create_task({
            "id": f"{owner['id']}-empty", "owner_id": owner["id"], "title": "empty",
            "source_type": "upload", "source": "a.mp4", "status": "success", "segments": [],
            "summary_md": "# 空片段旧摘要", "chapters": [],
        })
    with app_module._rate_lock:
        app_module._rate_attempts.clear()
    yield owners


def _client(email: str) -> TestClient:
    client = TestClient(app_module.app)
    assert client.post("/api/login", json={"email": email, "password": PASSWORD}).status_code == 200
    return client


def test_route_handlers_bind_all_content_access_to_request_owner(matrix, monkeypatch):
    owner1, owner2 = matrix
    foreign_id = f"{owner2['id']}-success"
    request = SimpleNamespace(state=SimpleNamespace(user=owner1), headers={})

    with pytest.raises(HTTPException) as summary_error:
        app_module.task_summary(foreign_id, request)
    assert summary_error.value.status_code == 404

    with pytest.raises(HTTPException) as update_error:
        app_module.task_summary_update(foreign_id, app_module.SummaryUpdateInput(summary_md="# 越权"), request)
    assert update_error.value.status_code == 404

    with pytest.raises(HTTPException) as question_error:
        app_module.task_question(foreign_id, app_module.QuestionInput(question="证据是什么"), request)
    assert question_error.value.status_code == 404


@pytest.mark.parametrize("operation", ["summary", "question"])
def test_content_endpoints_hide_other_owner_as_404(matrix, operation):
    owner1, owner2 = matrix
    with _client(owner1["email"]) as client:
        task_id = f"{owner2['id']}-success"
        response = client.post(f"/api/tasks/{task_id}/summary") if operation == "summary" else client.post(f"/api/tasks/{task_id}/questions", json={"question": "证据是什么"})
        assert response.status_code == 404
        assert response.json() == {"detail": "任务不存在"}


@pytest.mark.parametrize("status", ["pending", "processing", "failed"])
@pytest.mark.parametrize("operation", ["summary", "question"])
def test_content_endpoints_reject_non_success_without_mutation(matrix, status, operation):
    owner, _ = matrix
    task_id = f"{owner['id']}-{status}"
    before = storage.get_task(task_id, owner_id=owner["id"])
    with _client(owner["email"]) as client:
        response = client.post(f"/api/tasks/{task_id}/summary") if operation == "summary" else client.post(f"/api/tasks/{task_id}/questions", json={"question": "证据是什么"})
    assert response.status_code == 409
    after = storage.get_task(task_id, owner_id=owner["id"])
    assert (after["status"], after["summary_md"], after["chapters"]) == (before["status"], before["summary_md"], before["chapters"])


@pytest.mark.parametrize("operation", ["summary", "question"])
def test_content_endpoints_reject_success_with_empty_segments(matrix, operation):
    owner, _ = matrix
    task_id = f"{owner['id']}-empty"
    with _client(owner["email"]) as client:
        response = client.post(f"/api/tasks/{task_id}/summary") if operation == "summary" else client.post(f"/api/tasks/{task_id}/questions", json={"question": "证据是什么"})
    assert response.status_code == 409


def test_summary_persists_chapters_and_markdown_across_fresh_client(matrix, monkeypatch):
    owner, _ = matrix
    task_id = f"{owner['id']}-success"
    generated = {"summary_md": "# 新摘要", "chapters": [{"title": "新章节", "start": 0, "end": 2, "summary": "新"}], "mode": "local"}
    monkeypatch.setattr(app_module, "generate_notes", lambda *args, **kwargs: generated)
    with _client(owner["email"]) as client:
        response = client.post(f"/api/tasks/{task_id}/summary")
        assert response.status_code == 200
    with _client(owner["email"]) as fresh_client:
        persisted = fresh_client.get(f"/api/tasks/{task_id}")
        assert persisted.status_code == 200
        assert persisted.json()["summary_md"] == generated["summary_md"]
        assert persisted.json()["chapters"] == generated["chapters"]


def test_summary_generation_failure_does_not_pollute_success_task(matrix, monkeypatch):
    owner, _ = matrix
    task_id = f"{owner['id']}-success"
    before = storage.get_task(task_id, owner_id=owner["id"])
    monkeypatch.setattr(app_module, "generate_notes", lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("provider failed")))
    with _client(owner["email"]) as client:
        with pytest.raises(RuntimeError, match="provider failed"):
            client.post(f"/api/tasks/{task_id}/summary")
    after = storage.get_task(task_id, owner_id=owner["id"])
    assert (after["status"], after["error"], after["summary_md"], after["chapters"]) == (before["status"], before["error"], before["summary_md"], before["chapters"])
