from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-auth-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

import pytest
from fastapi.testclient import TestClient

from fastapi import HTTPException

from videotranscriber.services import abuse
from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage
from videotranscriber.domain.media_limits import MediaLimitError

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
        "ffmpeg": True, "ffprobe": True, "whisper": True,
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
        "ffmpeg": False, "ffprobe": False, "whisper": False,
    })
    monkeypatch.setattr(app_module, "worker_activity", lambda max_age: {
        "active_workers": 1, "latest_heartbeat": "fresh", "max_age_seconds": max_age,
    })
    payload = test_client.get("/api/health").json()
    assert payload["ok"] is False
    assert payload["transcription_dependencies_ready"] is False
    gates = "\n".join(payload["gates"])
    assert "ffmpeg" in gates
    assert "ffprobe" in gates
    assert "Whisper" in gates


def test_health_is_not_ready_without_worker_or_with_too_few_slots(client, monkeypatch):
    test_client, _ = client
    monkeypatch.setenv("TRANSCRIBE_WORKERS", "2")
    monkeypatch.setattr(app_module, "capabilities", lambda: {
        "ffmpeg": True, "ffprobe": True, "whisper": True,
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
    response = test_client.post("/api/tasks/url", json={"url": "https://www.bilibili.com/video/BV1DAgS6SEga"})
    assert response.status_code == 429
    assert "队列已满" in response.json()["detail"]


def test_low_disk_returns_507(client, monkeypatch):
    test_client, _ = client
    assert _login(test_client).status_code == 200
    monkeypatch.setattr(
        app_module, "ensure_disk_capacity", lambda *_args, **_kwargs: (_ for _ in ()).throw(MediaLimitError("服务器磁盘空间不足"))
    )
    response = test_client.post("/api/tasks/url", json={"url": "https://www.bilibili.com/video/BV1DAgS6SEga"})
    assert response.status_code == 507
    assert "磁盘" in response.json()["detail"]


def test_platform_url_tasks_keep_owner_pending_and_source_type(client, monkeypatch):
    test_client, user = client
    assert _login(test_client).status_code == 200
    monkeypatch.setattr(app_module, "validate_public_url", lambda url: url)

    cases = [("https://www.bilibili.com/video/BV1DAgS6SEga", "bilibili")]
    for url, source_type in cases:
        response = test_client.post("/api/tasks/url", json={"url": url})
        assert response.status_code == 202
        task = response.json()
        assert task["source_type"] == source_type
        assert task["owner_id"] == user["id"]
        assert task["status"] == "pending"
        assert task["source"] == url


def test_extension_token_can_create_a_bilibili_url_task(client):
    test_client, user = client
    assert _login(test_client).status_code == 200
    token = test_client.post("/api/import-token").json()["token"]

    with TestClient(app_module.app) as anonymous:
        missing = anonymous.post("/api/tasks/url", json={"url": "https://www.bilibili.com/video/BV1DAgS6SEga"})
        response = anonymous.post(
            "/api/tasks/url",
            headers={"X-Import-Token": token},
            json={"url": "https://www.bilibili.com/video/BV1DAgS6SEga"},
        )

    assert missing.status_code == 401
    assert response.status_code == 202
    task = storage.get_task(response.json()["id"])
    assert task["owner_id"] == user["id"]
    assert task["source_type"] == "bilibili"


def test_bilibili_tracking_variants_reuse_one_task(client):
    test_client, user = client
    assert _login(test_client).status_code == 200
    first = test_client.post(
        "/api/tasks/url",
        json={"url": "https://www.bilibili.com/video/BV1DAgS6SEga?p=2&spm_id_from=333"},
    )
    second = test_client.post(
        "/api/tasks/url",
        json={"url": "https://m.bilibili.com/video/BV1DAgS6SEga?vd_source=tracking&p=2"},
    )

    assert first.status_code == 202
    assert second.status_code == 200
    assert second.json()["id"] == first.json()["id"]
    assert second.json()["duplicate"] is True
    assert "直接复用" in second.json()["message"]
    assert len(storage.list_tasks(owner_id=user["id"])) == 1


def test_extension_can_lookup_existing_video_without_returning_task_contents(client):
    test_client, user = client
    assert _login(test_client).status_code == 200
    task = storage.create_task({
        "id": "lookup-youtube",
        "owner_id": user["id"],
        "title": "已有 YouTube 视频",
        "source_type": "youtube",
        "source": "https://www.youtube.com/watch?v=iOiHcbwt0Ns&t=20",
        "status": "success",
        "segments": [{"start": 0, "end": 1, "text": "不能从查询接口返回"}],
        "summary_md": "不能从查询接口返回",
    })
    token = test_client.post("/api/import-token").json()["token"]

    with TestClient(app_module.app) as anonymous:
        missing = anonymous.post(
            "/api/tasks/lookup", json={"url": "https://youtu.be/iOiHcbwt0Ns?si=tracking"},
        )
        found = anonymous.post(
            "/api/tasks/lookup",
            headers={"X-Import-Token": token},
            json={"url": "https://youtu.be/iOiHcbwt0Ns?si=tracking"},
        )

    assert missing.status_code == 401
    assert found.status_code == 200
    assert found.json()["found"] is True
    assert found.json()["task"]["id"] == task["id"]
    assert "segments" not in found.json()["task"]
    assert "summary_md" not in found.json()["task"]
    assert "source" not in found.json()["task"]


def test_extension_task_status_waits_for_real_completion_and_is_content_free(client):
    test_client, user = client
    assert _login(test_client).status_code == 200
    storage.create_task({
        "id": "status-youtube",
        "owner_id": user["id"],
        "title": "正在生成 AI 笔记",
        "source_type": "youtube",
        "source": "https://youtu.be/iOiHcbwt0Ns",
        "status": "processing",
        "progress": 82,
        "stage": "生成 AI 笔记",
        "segments": [{"start": 0, "end": 1, "text": "不能返回给扩展状态接口"}],
        "summary_md": "不能返回给扩展状态接口",
    })
    token = test_client.post("/api/import-token").json()["token"]

    with TestClient(app_module.app) as anonymous:
        missing = anonymous.post("/api/tasks/status", json={"task_id": "status-youtube"})
        processing = anonymous.post(
            "/api/tasks/status",
            headers={"X-Import-Token": token},
            json={"task_id": "status-youtube"},
        )
        storage.update_task("status-youtube", status="success", progress=100, stage="完成")
        completed = anonymous.post(
            "/api/tasks/status",
            headers={"X-Import-Token": token},
            json={"task_id": "status-youtube"},
        )

    assert missing.status_code == 401
    assert processing.status_code == 200
    assert processing.json()["task"]["status"] == "processing"
    assert processing.json()["task"]["progress"] == 82
    assert processing.json()["task"]["stage"] == "生成 AI 笔记"
    assert completed.json()["task"]["status"] == "success"
    assert completed.json()["task"]["progress"] == 100
    for response in (processing, completed):
        assert "segments" not in response.json()["task"]
        assert "summary_md" not in response.json()["task"]
        assert "source" not in response.json()["task"]


def test_storage_settings_and_manual_cleanup_are_scoped_to_current_user(client):
    test_client, user = client
    assert _login(test_client).status_code == 200
    storage.create_task({
        "id": "space-finished", "owner_id": user["id"], "title": "完成任务",
        "source_type": "youtube", "source": "https://youtu.be/iOiHcbwt0Ns", "status": "success",
        "segments": [{"start": 0, "end": 1, "text": "测试"}],
    })
    other = storage.create_user(
        "other-space@example.com", auth.hash_password("OtherPass123!"),
        role="user", status="approved", must_change_password=False,
    )
    storage.create_task({
        "id": "other-active", "owner_id": other["id"], "title": "其他账号任务",
        "source_type": "upload", "status": "pending",
    })

    initial = test_client.get("/api/storage")
    changed = test_client.patch("/api/storage", json={"retention_days": 14})
    invalid = test_client.patch("/api/storage", json={"retention_days": 30})
    cleaned = test_client.post("/api/storage/cleanup", json={"mode": "finished"})

    assert initial.status_code == 200 and initial.json()["retention_days"] == 7
    assert initial.json()["task_count"] == 1
    assert changed.status_code == 200 and changed.json()["retention_days"] == 14
    assert invalid.status_code == 400
    assert cleaned.status_code == 200
    assert cleaned.json()["result"]["deleted"] == ["space-finished"]
    assert storage.get_task("space-finished") is None
    assert storage.get_task("other-active") is not None


def test_bilibili_url_import_preflight_is_narrowly_scoped(client):
    test_client, _ = client
    response = test_client.options(
        "/api/tasks/url",
        headers={
            "Origin": "https://www.bilibili.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-import-token",
        },
    )
    assert response.status_code == 204
    assert response.headers["access-control-allow-origin"] == "https://www.bilibili.com"


def test_bilibili_url_import_rejects_accounts_that_still_need_a_password_change(client):
    test_client, user = client
    token = storage.create_import_token(user["id"])
    with storage.connect() as conn:
        conn.execute("UPDATE users SET must_change_password=1 WHERE id=?", (user["id"],))

    with TestClient(app_module.app) as anonymous:
        response = anonymous.post(
            "/api/tasks/url",
            headers={"X-Import-Token": token},
            json={"url": "https://www.bilibili.com/video/BV1DAgS6SEga"},
        )

    assert response.status_code == 403
    assert "修改临时密码" in response.json()["detail"]


def test_douyin_share_paragraph_is_directed_to_browser_extension(client):
    test_client, _ = client
    assert _login(test_client).status_code == 200
    share_text = (
        "2.33 :8pm 04/20 EHI:/ L@W.md 分享两个私藏的神级prompt # AI # 数字生命卡兹克 "
        "# prompt分享 # vibecoding # ai教程 https://v.douyin.com/YCCJc_wqrDU/ "
        "复制此链接，打开Dou音搜索，直接观看视频！"
    )

    response = test_client.post("/api/tasks/url", json={"url": share_text})

    assert response.status_code == 400
    assert "Chrome 扩展" in response.json()["detail"]
    assert "不解析或下载抖音视频" in response.json()["detail"]


def test_youtube_url_endpoint_directs_people_to_the_extension(client):
    test_client, _ = client
    assert _login(test_client).status_code == 200
    response = test_client.post("/api/tasks/url", json={"url": "https://youtu.be/O6D7dMQylhU"})
    assert response.status_code == 400
    assert "Chrome 扩展" in response.json()["detail"]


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


# ---- 反向代理下的限流取值 ----

def _fake_request(headers: dict, host: str = "10.0.0.9"):
    """最小 Request 替身:_client_ip 只用到 headers 与 client.host。"""
    class _Client:
        def __init__(self, value): self.host = value

    class _Request:
        def __init__(self):
            self.headers = {key.lower(): value for key, value in headers.items()}
            self.client = _Client(host)

    return _Request()


def test_rate_limit_ignores_forwarded_headers_when_no_proxy_is_declared(monkeypatch):
    """直连部署时任何客户端都能伪造 X-Forwarded-For。不信任它,才不会被绕过登录限流。"""
    monkeypatch.delenv("VIDEO_TRANSCRIBER_TRUSTED_PROXY", raising=False)
    request = _fake_request({"X-Forwarded-For": "1.2.3.4, 5.6.7.8"}, host="198.51.100.7")
    assert app_module._client_ip(request) == "198.51.100.7"


def test_rate_limit_uses_the_last_forwarded_hop_behind_a_declared_proxy(monkeypatch):
    """上了反代之后 request.client.host 恒等于反代自己,必须改用它观测到的地址。"""
    monkeypatch.setenv("VIDEO_TRANSCRIBER_TRUSTED_PROXY", "1")
    request = _fake_request({"X-Forwarded-For": "1.2.3.4, 203.0.113.9"}, host="127.0.0.1")
    assert app_module._client_ip(request) == "203.0.113.9"

    bare = _fake_request({}, host="127.0.0.1")
    assert app_module._client_ip(bare) == "127.0.0.1"


def _rejected(request, action: str, **kwargs) -> bool:
    """过一次闸,把 429 翻译成布尔值。"""
    try:
        app_module._guard(request, action, **kwargs)
    except HTTPException as exc:
        assert exc.status_code == 429
        assert int(exc.headers["Retry-After"]) >= 1, "429 必须告诉客户端要等多久"
        return True
    return False


def test_two_clients_behind_one_proxy_do_not_share_a_login_bucket(monkeypatch):
    monkeypatch.setenv("VIDEO_TRANSCRIBER_TRUSTED_PROXY", "1")
    app_module._rate_attempts.clear()
    first = _fake_request({"X-Forwarded-For": "203.0.113.1"}, host="127.0.0.1")
    second = _fake_request({"X-Forwarded-For": "203.0.113.2"}, host="127.0.0.1")
    rule = abuse.Rule(8, 300)
    for _ in range(8):
        assert _rejected(first, "login", ip_rule=rule) is False
    assert _rejected(first, "login", ip_rule=rule) is True
    assert _rejected(second, "login", ip_rule=rule) is False
    app_module._rate_attempts.clear()
