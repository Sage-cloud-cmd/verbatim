from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制(见该文件说明)。
import json

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage

ADMIN_EMAIL = "privacy-owner@example.com"
USER_EMAIL = "privacy-member@example.com"
PASSWORD = "admin-privacy-123"

# 这些字符串只存在于会员任务里。站长的任何后台响应都不允许出现它们。
SECRET_TITLE = "会员私密视频标题-KEEPOUT"
SECRET_SOURCE = "https://www.bilibili.com/video/BV1DAgS6SEga"
SECRET_TRANSCRIPT = "这句转录正文绝不能出现在后台"
SECRET_SUMMARY = "这段 AI 笔记也绝不能出现在后台"
SECRET_CHAT = "这条问答内容同样不能外泄"
SECRET_EVIDENCE = "长视频中间证据也不能出现在站长后台"


@pytest.fixture(autouse=True)
def _no_bootstrap_admin(monkeypatch):
    """test_backend_legacy.py 在导入时就把 VIDEO_TRANSCRIBER_ADMIN_PASSWORD 写进了 os.environ,
    之后每个 TestClient 启动都会 ensure_admin 出一个额外账号,污染人数与名额断言。
    这里按仓库既有做法在每个用例内摘掉它。"""
    monkeypatch.delenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)


def _reset() -> None:
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
        conn.execute("DELETE FROM settings")
        conn.execute("DELETE FROM admin_audit_log")


@pytest.fixture()
def owner_with_member_content():
    _reset()
    storage.create_user(ADMIN_EMAIL, auth.hash_password(PASSWORD), role="admin",
                        status="approved", must_change_password=False, bypass_gate=True)
    member = storage.create_user(USER_EMAIL, auth.hash_password(PASSWORD), role="user",
                                 status="approved", must_change_password=False, bypass_gate=True)
    media = storage.UPLOAD_DIR / "privacy-task.m4a"
    media.write_bytes(b"y" * 1024)
    storage.create_task({
        "id": "privacytask", "owner_id": member["id"], "title": SECRET_TITLE,
        "source_type": "bilibili", "source": SECRET_SOURCE, "media_path": str(media),
        "status": "success", "stage": "完成", "language": "zh",
    })
    storage.update_task("privacytask", summary_md=SECRET_SUMMARY)
    with storage.connect() as conn:
        conn.execute(
            "UPDATE tasks SET segments_json=? WHERE id=?",
            (json.dumps([{"start": 0.0, "end": 3.0, "text": SECRET_TRANSCRIPT}], ensure_ascii=False), "privacytask"),
        )
    thread = storage.create_chat_thread(task_id="privacytask", owner_id=member["id"], title="问答")
    storage.append_chat_message(thread["id"], task_id="privacytask", owner_id=member["id"],
                                role="user", content=SECRET_CHAT)
    task = storage.get_task("privacytask", owner_id=member["id"])
    assert storage.save_summary_evidence(
        "privacytask", member["id"], content_revision=task["content_revision"],
        template="general", chunk_index=1, chunk_total=1, chunk_signature="c" * 24,
        evidence=SECRET_EVIDENCE,
    )

    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": ADMIN_EMAIL, "password": PASSWORD}).status_code == 200
        yield client, member


def _leaks(text: str) -> list[str]:
    return [secret for secret in
            (SECRET_TITLE, SECRET_SOURCE, SECRET_TRANSCRIPT, SECRET_SUMMARY, SECRET_CHAT, SECRET_EVIDENCE)
            if secret in text]


def test_admin_endpoints_never_return_member_content(owner_with_member_content):
    client, member = owner_with_member_content
    responses = [
        client.get("/api/admin/users"),
        client.get("/api/admin/overview"),
        client.get("/api/admin/registration"),
        client.get("/api/admin/audit"),
        client.patch(f"/api/admin/users/{member['id']}/retention", json={"retention_days": 14}),
        client.post(f"/api/admin/users/{member['id']}/cleanup"),
        client.post(f"/api/admin/users/{member['id']}/revoke-sessions"),
        client.patch(f"/api/admin/users/{member['id']}/status", json={"status": "disabled"}),
    ]
    for response in responses:
        assert response.status_code == 200, response.text
        assert not _leaks(response.text), f"{response.request.url} 泄露了 {_leaks(response.text)}"


def test_admin_user_row_exposes_only_metadata_keys(owner_with_member_content):
    client, member = owner_with_member_content
    row = next(item for item in client.get("/api/admin/users").json() if item["id"] == member["id"])
    assert set(row) == {
        "id", "email", "role", "status", "must_change_password", "retention_days",
        "created_at", "approved_at", "usage",
    }
    assert set(row["usage"]) == {
        "task_count", "active_count", "finished_count", "expired_count",
        "file_bytes", "data_bytes", "total_bytes", "next_expiry_at", "last_active_at",
    }


def test_admin_cannot_read_a_member_task_through_the_normal_task_api(owner_with_member_content):
    client, _ = owner_with_member_content
    # 站长仍然只是另一个账号:任务级接口按 owner 隔离,后台身份不给他开后门。
    assert client.get("/api/tasks/privacytask").status_code == 404
    assert not any(item["id"] == "privacytask" for item in client.get("/api/tasks").json())


def test_admin_metrics_match_what_the_member_sees(owner_with_member_content):
    client, member = owner_with_member_content
    row = next(item for item in client.get("/api/admin/users").json() if item["id"] == member["id"])
    mine = storage.user_storage_summary(member["id"])
    assert row["usage"]["total_bytes"] == mine["total_bytes"]
    assert row["usage"]["file_bytes"] == mine["file_bytes"]
    assert row["usage"]["task_count"] == mine["task_count"]
