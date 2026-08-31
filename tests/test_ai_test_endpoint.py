from __future__ import annotations

import io
import json
import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-aitest-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage
from videotranscriber.services import content as se

EMAIL = "aitest@example.com"
PASSWORD = "aitest-pass-123"


@pytest.fixture()
def client():
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    storage.create_user(
        EMAIL, auth.hash_password(PASSWORD), role="user", status="approved", must_change_password=False
    )
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield test_client


def test_ai_test_requires_login():
    storage.init_db()
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/ai/test", headers={"X-AI-Key": "sk-x"}).status_code == 401


def test_ai_test_requires_key(client):
    response = client.post("/api/ai/test")
    assert response.status_code == 400
    assert "API Key" in response.json()["detail"]


def test_ai_test_success_returns_latency(client, monkeypatch):
    monkeypatch.setattr(
        app_module, "ai_connectivity_test",
        lambda cfg: {"model": "m1", "base_url": "https://relay.example/v1", "reply": "OK"},
    )
    response = client.post("/api/ai/test", headers={"X-AI-Key": "sk-1", "X-AI-Model": "m1"})
    assert response.status_code == 200
    data = response.json()
    assert data["ok"] is True
    assert data["model"] == "m1"
    assert isinstance(data["latency_ms"], int)


def test_ai_test_maps_failure_to_502_with_reason(client, monkeypatch):
    def boom(cfg):
        raise se.AIServiceError("HTTP 401，key 无效或已过期")

    monkeypatch.setattr(app_module, "ai_connectivity_test", boom)
    response = client.post("/api/ai/test", headers={"X-AI-Key": "sk-bad"})
    assert response.status_code == 502
    assert "401" in response.json()["detail"]


def test_connectivity_unit_requires_key():
    with pytest.raises(se.AIServiceError):
        se.ai_connectivity_test({})


class _TimeoutOpener:
    """模拟 Python 3.9 读响应阶段抛裸 socket.timeout(不是 URLError 也不是 TimeoutError)。"""

    def open(self, *args, **kwargs):
        import socket

        raise socket.timeout("The read operation timed out")


def test_connectivity_maps_raw_socket_timeout_to_human_error(monkeypatch):
    monkeypatch.setattr(se.urllib.request, "build_opener", lambda *a: _TimeoutOpener())
    with pytest.raises(se.AIServiceError) as exc_info:
        se.ai_connectivity_test({"key": "sk-x"})
    assert "超时" in str(exc_info.value)


def test_api_request_maps_raw_socket_timeout_to_human_error(monkeypatch):
    monkeypatch.setattr(se.urllib.request, "build_opener", lambda *a: _TimeoutOpener())
    with pytest.raises(se.AIServiceError) as exc_info:
        se._api_request("system", "user", {"key": "sk-x"})
    assert "超时" in str(exc_info.value)


def test_outbound_requests_carry_custom_user_agent(monkeypatch):
    """公益站的 Cloudflare 按 UA 封 python 默认 UA(403 error 1010),两条出站通路都必须带自家 UA。"""
    captured = {}

    class _CaptureOpener:
        def open(self, request, timeout=None):
            captured["ua"] = request.get_header("User-agent")
            return io.BytesIO(json.dumps({"choices": [{"message": {"content": "OK"}}]}).encode())

    monkeypatch.setattr(se.urllib.request, "build_opener", lambda *a: _CaptureOpener())
    se.ai_connectivity_test({"key": "sk-x"})
    assert captured["ua"] and "VideoTranscriber" in captured["ua"]
    captured.clear()
    se._api_request("system", "user", {"key": "sk-x"})
    assert captured["ua"] and "VideoTranscriber" in captured["ua"]
