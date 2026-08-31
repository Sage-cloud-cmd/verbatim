from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-byok-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage

EMAIL = "byok@example.com"
PASSWORD = "ByokPass123!"


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)
    storage.init_db()
    owner = storage.ensure_admin(EMAIL, auth.hash_password(PASSWORD))
    with storage.connect() as conn:
        conn.execute("DELETE FROM tasks")
    storage.create_task({
        "id": "byok1", "owner_id": owner["id"], "title": "t", "source_type": "upload", "source": "a.mp4",
        "status": "success", "summary_md": "# n",
        "segments": [{"start": 0, "end": 1, "text": "文字"}],
    })
    with app_module._rate_lock:
        app_module._rate_attempts.clear()
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield test_client


@pytest.fixture()
def capture_notes(monkeypatch):
    captured = {}

    def fake_generate_notes(title, segments, template="general", ai_config=None):
        captured["ai_config"] = ai_config
        return {"chapters": [], "summary_md": "# ok", "keywords": [], "mode": "local", "notice": "test"}

    monkeypatch.setattr(app_module, "generate_notes", fake_generate_notes)
    return captured


def test_summary_without_headers_passes_none(client, capture_notes):
    assert client.post("/api/tasks/byok1/summary").status_code == 200
    assert capture_notes["ai_config"] is None


def test_summary_forwards_byok_headers(client, capture_notes):
    response = client.post("/api/tasks/byok1/summary", headers={
        "X-AI-Key": "sk-user-own-key",
        "X-AI-Base-URL": "https://1.1.1.1/v1",
        "X-AI-Model": "deepseek-chat",
    })
    assert response.status_code == 200
    assert capture_notes["ai_config"] == {
        "key": "sk-user-own-key",
        "base_url": "https://1.1.1.1/v1",
        "model": "deepseek-chat",
    }
    # key 绝不能出现在响应里
    assert "sk-user-own-key" not in response.text


@pytest.mark.parametrize("bad_url", [
    "http://127.0.0.1:8765/api",       # 本机回环
    "http://localhost/v1",             # localhost
    "http://192.168.1.1/v1",           # 私网
    "http://10.0.0.5/v1",              # 私网
    "ftp://api.example.com/v1",        # 非 http(s)
    "http://nas.local/v1",             # mDNS 内网
])
def test_summary_rejects_internal_base_url(client, capture_notes, bad_url):
    response = client.post("/api/tasks/byok1/summary", headers={
        "X-AI-Key": "sk-x", "X-AI-Base-URL": bad_url,
    })
    assert response.status_code == 400, bad_url
    assert "ai_config" not in capture_notes  # 未到达业务层


def test_questions_forward_byok_headers(client, monkeypatch):
    captured = {}

    def fake_answer(question, segments, ai_config=None):
        captured["ai_config"] = ai_config
        return {"answer": "a", "mode": "local", "notice": "test"}

    monkeypatch.setattr(app_module, "answer_question", fake_answer)
    response = client.post(
        "/api/tasks/byok1/questions",
        json={"question": "问点什么"},
        headers={"X-AI-Key": "sk-q"},
    )
    assert response.status_code == 200
    assert captured["ai_config"]["key"] == "sk-q"
