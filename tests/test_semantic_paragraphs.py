from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-sempara-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage
from videotranscriber.services import content as se

EMAIL = "sempara@example.com"
PASSWORD = "sempara-pass-123"

SEGS = [{"start": float(i * 5), "end": float(i * 5 + 5), "text": f"句{i}。"} for i in range(10)]


# ---- semantic_paragraphs 单元:解析、归一、重试、失败 ----

def test_semantic_paragraphs_normalizes_unsorted_and_missing_zero(monkeypatch):
    monkeypatch.setattr(se, "_api_request", lambda s, u, c: "[5, 3, 3, 7]")
    assert se.semantic_paragraphs(SEGS, ai_config={"key": "k"}) == [0, 3, 5, 7]


def test_semantic_paragraphs_drops_out_of_range(monkeypatch):
    monkeypatch.setattr(se, "_api_request", lambda s, u, c: "[0, 4, 99, -2]")
    assert se.semantic_paragraphs(SEGS, ai_config={"key": "k"}) == [0, 4]


def test_semantic_paragraphs_retries_once_then_succeeds(monkeypatch):
    replies = iter(["这不是JSON", "[0, 6]"])
    monkeypatch.setattr(se, "_api_request", lambda s, u, c: next(replies))
    assert se.semantic_paragraphs(SEGS, ai_config={"key": "k"}) == [0, 6]


def test_semantic_paragraphs_raises_on_persistent_garbage(monkeypatch):
    monkeypatch.setattr(se, "_api_request", lambda s, u, c: "抱歉我做不到")
    with pytest.raises(se.AIServiceError):
        se.semantic_paragraphs(SEGS, ai_config={"key": "k"})


# ---- reading_paragraphs:存了断点用断点,否则回落启发式 ----

def test_reading_paragraphs_prefers_stored_boundaries():
    item = {"segments": SEGS, "paragraphs": [0, 6]}
    paras = se.reading_paragraphs(item)
    assert len(paras) == 2
    assert paras[1]["start"] == 30.0
    assert paras[0]["text"].startswith("句0。") and "句5。" in paras[0]["text"]


def test_reading_paragraphs_falls_back_without_stored():
    paras = se.reading_paragraphs({"segments": SEGS, "paragraphs": []})
    assert paras == se.group_segments_for_reading(SEGS)


# ---- 端点与存储 ----

@pytest.fixture()
def client():
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    user = storage.create_user(
        EMAIL, auth.hash_password(PASSWORD), role="user", status="approved", must_change_password=False
    )
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield test_client, user


def _seed(user_id):
    storage.create_task({
        "id": "t1", "owner_id": user_id, "title": "分段任务",
        "source_type": "upload", "status": "success", "segments": SEGS,
    })


def test_paragraphs_endpoint_requires_ai_key(client):
    test_client, user = client
    _seed(user["id"])
    response = test_client.post("/api/tasks/t1/paragraphs")
    assert response.status_code == 400
    assert "AI 设置" in response.json()["detail"]


def test_paragraphs_endpoint_stores_boundaries_and_task_returns_them(client, monkeypatch):
    test_client, user = client
    _seed(user["id"])
    monkeypatch.setattr(app_module, "semantic_paragraphs", lambda segments, ai_config: [0, 4, 8])
    response = test_client.post("/api/tasks/t1/paragraphs", headers={"X-AI-Key": "sk-test"})
    assert response.status_code == 200
    assert response.json() == {"paragraphs": [0, 4, 8], "count": 3}
    task = test_client.get("/api/tasks/t1").json()
    assert task["paragraphs"] == [0, 4, 8]


def test_paragraphs_endpoint_maps_ai_failure_to_502(client, monkeypatch):
    test_client, user = client
    _seed(user["id"])

    def boom(segments, ai_config):
        raise se.AIServiceError("上游超时")

    monkeypatch.setattr(app_module, "semantic_paragraphs", boom)
    response = test_client.post("/api/tasks/t1/paragraphs", headers={"X-AI-Key": "sk-test"})
    assert response.status_code == 502
    assert storage.get_task("t1")["paragraphs"] == []  # 失败不落库


def test_paragraphs_discards_stale_result_when_transcript_changes(client, monkeypatch):
    test_client, user = client
    _seed(user["id"])

    def fake_semantic(segments, ai_config):
        changed = [dict(segment) for segment in segments]
        changed[0]["text"] = "编辑后的第一句。"
        storage.update_task("t1", segments=changed)
        return [0, 4, 8]

    monkeypatch.setattr(app_module, "semantic_paragraphs", fake_semantic)
    response = test_client.post("/api/tasks/t1/paragraphs", headers={"X-AI-Key": "sk-test"})
    assert response.status_code == 409
    task = storage.get_task("t1")
    assert task["paragraphs"] == []
    assert task["content_revision"] == 1


def test_requeue_clears_stored_paragraphs(client):
    test_client, user = client
    _seed(user["id"])
    storage.update_task("t1", paragraphs=[0, 4])
    assert storage.get_task("t1")["paragraphs"] == [0, 4]
    storage.queue_task("t1")
    assert storage.get_task("t1")["paragraphs"] == []
