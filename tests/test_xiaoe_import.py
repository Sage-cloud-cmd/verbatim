from __future__ import annotations

import threading
import time
import urllib.error
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage
from videotranscriber.integrations import xiaoe as xiaoe_browser_source


EMAIL = "xiaoe-import@example.com"
PASSWORD = "XiaoeImport123!"
VIDEO_ID = "v_698c6dd8e4b0694c5b8868be"
VIDEO_URL = (
    "https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/"
    f"{VIDEO_ID}?product_id=course_39WEKNdE47BQgPKkkDBtAoIejU5"
)
AUDIO_URL = (
    "https://encrypt-k-vod.xet.tech/9764a7a5vodtransgzp1252524126/"
    "48b99f075145403715915329459/v.f1010.mp3?sign=test-only&t=123&us=test"
)


@pytest.fixture()
def client():
    # 登录限流按 IP 计数（8 次 / 300 秒），整套测试共用同一个来源地址。
    # 不清就会被前面用例累积的登录次数挤成 429 —— 与本文件要测的东西无关，
    # 而且会随着别的文件增删悄悄地时好时坏。仓库里另有十来个 fixture 同样这么做。
    app_module._rate_attempts.clear()
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
        conn.execute("DELETE FROM settings")
    user = storage.create_user(
        EMAIL, auth.hash_password(PASSWORD), role="admin", status="approved", must_change_password=False,
    )
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        token = test_client.post("/api/import-token").json()["token"]
        yield test_client, user, token


def payload(**changes) -> dict:
    result = {
        "source_url": VIDEO_URL,
        "video_id": VIDEO_ID,
        "title": "LLM HelloWorld",
        "duration": 388.94,
        "audio_url": AUDIO_URL,
        "language": "auto",
    }
    result.update(changes)
    return result


def test_extension_token_creates_direct_mp3_xiaoe_task(client, monkeypatch):
    _test_client, user, token = client

    def fake_download(url, destination, *, expected_duration, source_url):
        assert url == AUDIO_URL and expected_duration == 388.94 and source_url == VIDEO_URL
        destination.write_bytes(b"ID3\x04direct-audio")
        return destination

    monkeypatch.setattr(xiaoe_browser_source, "download_audio_track", fake_download)
    with TestClient(app_module.app) as browser:
        response = browser.post(
            "/api/tasks/xiaoe-audio-import",
            headers={"X-Import-Token": token},
            json=payload(),
        )

    assert response.status_code == 202
    task = storage.get_task(response.json()["id"])
    assert task and task["owner_id"] == user["id"] and task["source_type"] == "xiaoe"
    assert task["source"] == VIDEO_URL and task["status"] == "pending"
    media_path = Path(task["media_path"])
    assert media_path.suffix == ".mp3" and media_path.read_bytes().startswith(b"ID3")
    assert AUDIO_URL not in str(task)


def test_xiaoe_audio_import_requires_token_and_binds_page_id(client, monkeypatch):
    _test_client, _user, token = client
    monkeypatch.setattr(
        xiaoe_browser_source,
        "download_audio_track",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("invalid metadata must not download")),
    )
    with TestClient(app_module.app) as browser:
        assert browser.post("/api/tasks/xiaoe-audio-import", json=payload()).status_code == 401
        mismatch = browser.post(
            "/api/tasks/xiaoe-audio-import",
            headers={"X-Import-Token": token},
            json=payload(video_id="v_different123"),
        )
        lookalike = browser.post(
            "/api/tasks/xiaoe-audio-import",
            headers={"X-Import-Token": token},
            json=payload(source_url=f"https://appezrn4igg1968.h5.xet.pomoho.com.evil.test/p/course/video/{VIDEO_ID}"),
        )
    assert mismatch.status_code == 400 and "不一致" in mismatch.json()["detail"]
    assert lookalike.status_code == 400


def test_xiaoe_audio_url_accepts_only_exact_mp3_cdn():
    assert xiaoe_browser_source.validate_audio_track_url(AUDIO_URL) == AUDIO_URL
    for value in (
        "https://encrypt-k-vod.xet.tech.evil.test/path/audio.mp3?sign=x",
        "https://encrypt-k-vod.xet.tech/path/video.m3u8?sign=x",
        "http://encrypt-k-vod.xet.tech/path/audio.mp3?sign=x",
    ):
        with pytest.raises(xiaoe_browser_source.XiaoeBrowserSourceError):
            xiaoe_browser_source.validate_audio_track_url(value)


def test_duplicate_xiaoe_source_reuses_task_without_fetching_again(client, monkeypatch):
    _test_client, user, token = client
    storage.create_task({
        "id": "existing-xiaoe", "owner_id": user["id"], "title": "已有课程",
        "source_type": "xiaoe", "source": VIDEO_URL, "status": "processing",
    })
    monkeypatch.setattr(
        xiaoe_browser_source,
        "download_audio_track",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("duplicate must not fetch audio")),
    )
    with TestClient(app_module.app) as browser:
        response = browser.post(
            "/api/tasks/xiaoe-audio-import",
            headers={"X-Import-Token": token},
            json=payload(),
        )
    assert response.status_code == 200
    assert response.json()["id"] == "existing-xiaoe" and response.json()["duplicate"] is True


def test_xiaoe_url_endpoint_directs_user_to_extension(client):
    test_client, _user, _token = client
    response = test_client.post("/api/tasks/url", json={"url": VIDEO_URL})
    assert response.status_code == 400
    assert "Chrome 扩展" in response.json()["detail"] and "独立音频轨" in response.json()["detail"]


def test_concurrent_xiaoe_clicks_publish_only_one_task(client, monkeypatch):
    test_client, _user, token = client
    download_count = 0
    created: dict[str, dict] = {}
    guard = threading.Lock()

    def fake_download(_url, destination, **_kwargs):
        nonlocal download_count
        with guard:
            download_count += 1
        time.sleep(0.08)
        destination.write_bytes(b"ID3\x04direct-audio")
        return destination

    def fake_find(_owner_id, _source_url):
        with guard:
            return next(iter(created.values()), None)

    def fake_create(item):
        with guard:
            created[item["id"]] = {**item}
            return {**item}

    monkeypatch.setattr(xiaoe_browser_source, "download_audio_track", fake_download)
    monkeypatch.setattr(app_module, "find_task_by_source", fake_find)
    monkeypatch.setattr(app_module, "create_task", fake_create)

    def submit():
        return test_client.post(
            "/api/tasks/xiaoe-audio-import",
            headers={"X-Import-Token": token},
            json=payload(),
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _index: submit(), range(2)))

    assert sorted(response.status_code for response in responses) == [200, 202]
    assert len({response.json()["id"] for response in responses}) == 1
    assert download_count == 1
    assert len(created) == 1


def test_expired_audio_url_returns_safe_error_and_cleans_partial_file(tmp_path):
    class ExpiredOpener:
        def open(self, request, timeout):
            raise urllib.error.HTTPError(request.full_url, 403, "Forbidden", {}, None)

    destination = tmp_path / "expired.mp3"
    with pytest.raises(xiaoe_browser_source.XiaoeBrowserSourceError) as error:
        xiaoe_browser_source.download_audio_track(
            AUDIO_URL,
            destination,
            expected_duration=388.94,
            source_url=VIDEO_URL,
            opener=ExpiredOpener(),
        )

    assert "已失效" in str(error.value)
    assert "sign=test-only" not in str(error.value)
    assert not destination.exists()
    assert not destination.with_name("expired.mp3.part").exists()
