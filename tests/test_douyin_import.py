from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.integrations import douyin as douyin_browser_source
from videotranscriber.infrastructure import storage


EMAIL = "douyin-import@example.com"
PASSWORD = "DouyinImport123!"
VIDEO_ID = "7671245307723762979"
VIDEO_URL = f"https://www.douyin.com/video/{VIDEO_ID}"
AUDIO_URL = "https://v26-web.douyinvod.com/path/media-audio-und-mp4a/object?sig=test-only"


@pytest.fixture()
def client():
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
        conn.execute("DELETE FROM settings")
    user = storage.create_user(
        EMAIL, auth.hash_password(PASSWORD), role="admin", status="approved", must_change_password=False,
    )
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield test_client, user


def payload() -> dict:
    return {
        "source_url": VIDEO_URL,
        "video_id": VIDEO_ID,
        "title": "分享两个私藏的神级 prompt",
        "duration": 155.57,
        "audio_url": AUDIO_URL,
        "language": "auto",
    }


def test_extension_token_creates_zero_video_douyin_task(client, monkeypatch):
    test_client, user = client
    token = test_client.post("/api/import-token").json()["token"]

    def fake_download(_url, destination, *, expected_duration):
        assert expected_duration == 155.57
        destination.write_bytes(b"audio-only")
        return destination

    monkeypatch.setattr(douyin_browser_source, "download_audio_track", fake_download)
    with TestClient(app_module.app) as anon:
        response = anon.post(
            "/api/tasks/douyin-audio-import",
            headers={"X-Import-Token": token},
            json=payload(),
        )

    assert response.status_code == 202
    task = storage.get_task(response.json()["id"])
    assert task["owner_id"] == user["id"] and task["source_type"] == "douyin"
    assert task["source"] == VIDEO_URL and task["title"].startswith("分享两个")
    assert task["media_path"] and task["media_path"].endswith(".m4a")
    assert AUDIO_URL not in str(task)


def test_douyin_import_rejects_missing_token(client):
    with TestClient(app_module.app) as anon:
        response = anon.post("/api/tasks/douyin-audio-import", json=payload())
    assert response.status_code == 401


def test_duplicate_douyin_source_returns_existing_task_without_fetching_again(client, monkeypatch):
    test_client, user = client
    storage.create_task({
        "id": "existing-douyin", "owner_id": user["id"], "title": "已有任务",
        "source_type": "douyin", "source": VIDEO_URL, "status": "processing",
    })
    token = test_client.post("/api/import-token").json()["token"]
    monkeypatch.setattr(
        douyin_browser_source,
        "download_audio_track",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("duplicate must not fetch audio")),
    )
    with TestClient(app_module.app) as anon:
        response = anon.post(
            "/api/tasks/douyin-audio-import",
            headers={"X-Import-Token": token},
            json=payload(),
        )
    assert response.status_code == 200
    assert response.json()["id"] == "existing-douyin" and response.json()["duplicate"] is True


def test_douyin_failed_task_cannot_retry_without_a_fresh_page_import(client):
    test_client, user = client
    storage.create_task({
        "id": "failed-douyin", "owner_id": user["id"], "title": "失败任务",
        "source_type": "douyin", "source": VIDEO_URL, "status": "failed",
    })
    response = test_client.post("/api/tasks/failed-douyin/retry")
    assert response.status_code == 409 and "重新导入" in response.json()["detail"]
