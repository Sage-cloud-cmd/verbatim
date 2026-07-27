from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-auth-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

import pytest
from fastapi.testclient import TestClient

import app as app_module
import auth
import storage
from media_limits import MediaLimitError

EMAIL = "limits@example.com"
PASSWORD = "right-pass-123"


@pytest.fixture()
def client(monkeypatch):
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
        yield test_client, user


def _login(client: TestClient, password: str = PASSWORD):
    return client.post("/api/login", json={"email": EMAIL, "password": password})


def test_authentication_required_but_health_and_login_page_are_public(client):
    test_client, _ = client
    assert test_client.get("/api/tasks").status_code == 401
    assert test_client.get("/api/health").status_code == 200
    page = test_client.get("/", follow_redirects=False)
    assert page.status_code == 302
    assert page.headers["location"].startswith("/login")
    assert test_client.get("/login").status_code == 200


def test_health_is_ready_with_dependencies_storage_and_expected_workers(client, monkeypatch):
    test_client, _ = client
    monkeypatch.setenv("TRANSCRIBE_WORKERS", "2")
    monkeypatch.setattr(app_module, "capabilities", lambda: {
        "yt_dlp": True, "ffmpeg": True, "ffprobe": True, "whisper": True,
    })
    monkeypatch.setattr(app_module, "worker_activity", lambda max_age: {
        "active_workers": 2, "latest_heartbeat": "fresh", "max_age_seconds": max_age,
    })
    payload = test_client.get("/api/health").json()
    assert payload["ok"] is True
    assert payload["transcription_dependencies_ready"] is True
    assert payload["worker"]["ok"] is True
    assert payload["worker"]["expected_workers"] == 2
    assert payload["gates"] == []


def test_health_reports_each_missing_runtime_capability(client, monkeypatch):
    test_client, _ = client
    monkeypatch.setattr(app_module, "capabilities", lambda: {
        "yt_dlp": False, "ffmpeg": False, "ffprobe": False, "whisper": False,
    })
    monkeypatch.setattr(app_module, "worker_activity", lambda max_age: {
        "active_workers": 1, "latest_heartbeat": "fresh", "max_age_seconds": max_age,
    })
    payload = test_client.get("/api/health").json()
    assert payload["ok"] is False
    assert payload["transcription_dependencies_ready"] is False
    gates = "\n".join(payload["gates"])
    assert "yt-dlp" in gates
    assert "ffmpeg" in gates
    assert "ffprobe" in gates
    assert "Whisper" in gates


def test_health_is_not_ready_without_worker_or_with_too_few_slots(client, monkeypatch):
    test_client, _ = client
    monkeypatch.setenv("TRANSCRIBE_WORKERS", "2")
    monkeypatch.setattr(app_module, "capabilities", lambda: {
        "yt_dlp": True, "ffmpeg": True, "ffprobe": True, "whisper": True,
    })
    monkeypatch.setattr(app_module, "worker_activity", lambda max_age: {
        "active_workers": 1, "latest_heartbeat": "stale-or-missing", "max_age_seconds": max_age,
    })
    payload = test_client.get("/api/health").json()
    assert payload["ok"] is False
    assert payload["transcription_dependencies_ready"] is True
    assert payload["worker"]["ok"] is False
    assert payload["worker"]["active_workers"] == 1
    assert payload["worker"]["expected_workers"] == 2
    assert any("1/2" in gate for gate in payload["gates"])


def test_wrong_password_rejected_correct_password_grants_cookie(client):
    test_client, _ = client
    assert _login(test_client, "wrong-pass-123").status_code == 401
    ok = _login(test_client)
    assert ok.status_code == 200
    assert app_module.AUTH_COOKIE in ok.cookies
    assert test_client.get("/api/tasks").status_code == 200
    assert test_client.get("/", follow_redirects=False).status_code == 200


def test_stale_cookie_invalidated_after_password_change(client):
    test_client, user = client
    assert _login(test_client).status_code == 200
    assert test_client.get("/api/tasks").status_code == 200
    auth.change_password(user["id"], PASSWORD, "new-right-pass-123")
    assert test_client.get("/api/tasks").status_code == 401


def test_queue_limit_returns_429(client):
    test_client, user = client
    assert _login(test_client).status_code == 200
    for index in range(app_module.QUEUE_LIMIT):
        storage.create_task({
            "id": f"queued{index}", "owner_id": user["id"], "title": f"queued{index}",
            "source_type": "upload", "status": "pending",
        })
    response = test_client.post("/api/tasks/url", json={"url": "https://youtu.be/queue-limit"})
    assert response.status_code == 429
    assert "队列已满" in response.json()["detail"]


def test_low_disk_returns_507(client, monkeypatch):
    test_client, _ = client
    assert _login(test_client).status_code == 200
    monkeypatch.setattr(
        app_module, "ensure_disk_capacity", lambda *_args, **_kwargs: (_ for _ in ()).throw(MediaLimitError("服务器磁盘空间不足"))
    )
    response = test_client.post("/api/tasks/url", json={"url": "https://youtu.be/low-disk"})
    assert response.status_code == 507
    assert "磁盘" in response.json()["detail"]


def test_platform_url_tasks_keep_owner_pending_and_source_type(client, monkeypatch):
    test_client, user = client
    assert _login(test_client).status_code == 200
    monkeypatch.setattr(app_module, "validate_public_url", lambda url: url)

    cases = [
        ("https://youtu.be/abc", "youtube"),
        ("https://www.bilibili.com/video/BV1TEST", "bilibili"),
        ("https://v.douyin.com/abc/", "douyin"),
    ]
    for url, source_type in cases:
        response = test_client.post("/api/tasks/url", json={"url": url})
        assert response.status_code == 202
        task = response.json()
        assert task["source_type"] == source_type
        assert task["owner_id"] == user["id"]
        assert task["status"] == "pending"
        assert task["source"] == url


def test_local_upload_keeps_owner_pending_and_publishes_file(client):
    test_client, user = client
    assert test_client.post(
        "/api/tasks/upload",
        content=b"not-authenticated",
        headers={"x-filename": "sample.mp3", "content-type": "audio/mpeg"},
    ).status_code == 401
    assert _login(test_client).status_code == 200

    media = b"local-upload-regression"
    response = test_client.post(
        "/api/tasks/upload",
        content=media,
        headers={"x-filename": "sample.mp3", "content-type": "audio/mpeg"},
    )
    assert response.status_code == 202
    task = response.json()
    assert task["source_type"] == "upload"
    assert task["owner_id"] == user["id"]
    assert task["status"] == "pending"
    assert task["source"] == "sample.mp3"
    media_path = app_module.Path(task["media_path"])
    assert media_path.read_bytes() == media
    assert not media_path.with_name(media_path.name + ".part").exists()


def test_platform_url_endpoint_rejects_other_sites(client):
    test_client, _ = client
    assert _login(test_client).status_code == 200
    response = test_client.post("/api/tasks/url", json={"url": "https://example.com/video.mp4"})
    assert response.status_code == 400
    assert "YouTube" in response.json()["detail"]
