from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-search-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage

EMAIL = "search@example.com"
OTHER_EMAIL = "other@example.com"
PASSWORD = "search-pass-123"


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


def _seed_success(owner_id, task_id, title, segments):
    storage.create_task({
        "id": task_id, "owner_id": owner_id, "title": title,
        "source_type": "upload", "status": "success", "segments": segments,
    })


def test_search_matches_segment_text_and_returns_timestamp(client):
    test_client, user = client
    _seed_success(user["id"], "t1", "机器学习入门讲座", [
        {"start": 0.0, "text": "今天我们来讲神经网络的基础。"},
        {"start": 12.5, "text": "反向传播是训练的核心算法。"},
        {"start": 30.0, "text": "梯度下降负责更新权重。"},
    ])
    body = test_client.get("/api/search", params={"q": "反向传播"}).json()
    assert body["query"] == "反向传播"
    assert len(body["results"]) == 1
    result = body["results"][0]
    assert result["task_id"] == "t1"
    assert len(result["hits"]) == 1
    assert result["hits"][0]["start"] == 12.5
    assert "反向传播" in result["hits"][0]["text"]


def test_search_matches_title(client):
    test_client, user = client
    _seed_success(user["id"], "t1", "机器学习入门讲座", [{"start": 0.0, "text": "与查询无关的内容"}])
    body = test_client.get("/api/search", params={"q": "讲座"}).json()
    assert len(body["results"]) == 1
    assert body["results"][0]["title_match"] is True


def test_search_is_case_insensitive(client):
    test_client, user = client
    _seed_success(user["id"], "t1", "Lecture", [{"start": 5.0, "text": "Backpropagation and Gradient Descent"}])
    body = test_client.get("/api/search", params={"q": "gradient"}).json()
    assert len(body["results"]) == 1
    assert body["results"][0]["hits"][0]["start"] == 5.0


def test_search_short_query_returns_empty(client):
    test_client, user = client
    _seed_success(user["id"], "t1", "标题", [{"start": 0.0, "text": "神经网络"}])
    body = test_client.get("/api/search", params={"q": "网"}).json()  # 单字 < 2,不检索
    assert body["results"] == []


def test_search_only_returns_own_tasks(client):
    test_client, user = client
    other = storage.create_user(
        OTHER_EMAIL, auth.hash_password(PASSWORD), role="user", status="approved", must_change_password=False
    )
    _seed_success(other["id"], "t-other", "别人的私密视频", [{"start": 0.0, "text": "机密内容"}])
    _seed_success(user["id"], "t-mine", "我的视频", [{"start": 0.0, "text": "机密内容"}])
    body = test_client.get("/api/search", params={"q": "机密内容"}).json()
    assert len(body["results"]) == 1
    assert body["results"][0]["task_id"] == "t-mine"


def test_search_ignores_non_success_tasks(client):
    test_client, user = client
    storage.create_task({
        "id": "t-pending", "owner_id": user["id"], "title": "排队中",
        "source_type": "upload", "status": "pending", "segments": [{"start": 0.0, "text": "关键词命中"}],
    })
    body = test_client.get("/api/search", params={"q": "关键词命中"}).json()
    assert body["results"] == []


def test_search_requires_login():
    with TestClient(app_module.app) as anon:
        assert anon.get("/api/search", params={"q": "任何"}).status_code == 401
