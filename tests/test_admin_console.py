from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制(见该文件说明)。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage

ADMIN_EMAIL = "owner@example.com"
OTHER_ADMIN_EMAIL = "second-owner@example.com"
USER_EMAIL = "member@example.com"
PASSWORD = "admin-console-123"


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


def _make_user(email: str, *, role: str = "user", status: str = "approved") -> dict:
    return storage.create_user(
        email, auth.hash_password(PASSWORD), role=role, status=status,
        must_change_password=False, bypass_gate=True,
    )


@pytest.fixture()
def console():
    _reset()
    admin = _make_user(ADMIN_EMAIL, role="admin")
    member = _make_user(USER_EMAIL)
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": ADMIN_EMAIL, "password": PASSWORD}).status_code == 200
        yield client, admin, member


def _as_member() -> TestClient:
    friend = TestClient(app_module.app)
    assert friend.post("/api/login", json={"email": USER_EMAIL, "password": PASSWORD}).status_code == 200
    return friend


# ---- 权限门禁 ----

def test_every_admin_endpoint_rejects_a_normal_account(console):
    _, _, member = console
    friend = _as_member()
    assert friend.get("/api/admin/users").status_code == 403
    assert friend.get("/api/admin/overview").status_code == 403
    assert friend.get("/api/admin/audit").status_code == 403
    assert friend.get("/api/admin/registration").status_code == 403
    assert friend.patch("/api/admin/registration", json={"open": False, "max_users": 20}).status_code == 403
    assert friend.delete(f"/api/admin/users/{member['id']}").status_code == 403
    assert friend.post(f"/api/admin/users/{member['id']}/revoke-sessions").status_code == 403
    assert friend.patch(f"/api/admin/users/{member['id']}/retention", json={"retention_days": 14}).status_code == 403
    assert friend.post(f"/api/admin/users/{member['id']}/cleanup").status_code == 403


def test_console_shell_is_not_reachable_by_a_normal_account(console):
    friend = _as_member()
    response = friend.get("/admin", follow_redirects=False)
    assert response.status_code == 302
    assert response.headers["location"] == "/"


def test_admin_can_open_the_console_shell(console):
    client, _, _ = console
    assert client.get("/admin").status_code == 200


# ---- 概览 ----

def test_overview_reports_queue_disk_and_seats(console):
    client, _, _ = console
    body = client.get("/api/admin/overview").json()
    assert body["version"] == app_module.VERSION
    assert body["queue"]["limit"] == app_module.QUEUE_LIMIT
    assert body["disk"]["total_bytes"] > 0
    assert body["disk"]["min_free_bytes"] >= 0
    assert body["accounts"]["users_total"] == 2
    assert body["registration"]["open"] is True
    assert body["seats_left"] == body["registration"]["max_users"] - 2


def test_overview_worker_block_matches_the_health_endpoint(console):
    """概览的 worker 判定必须和 /api/health 完全一致,否则后台会显示 undefined 或与健康检查打架。"""
    client, _, _ = console
    overview = client.get("/api/admin/overview").json()["worker"]
    health = client.get("/api/health").json()["worker"]
    assert set(overview) == {"active_workers", "latest_heartbeat", "max_age_seconds", "expected_workers", "ok"}
    assert overview["expected_workers"] == health["expected_workers"]
    assert overview["max_age_seconds"] == health["max_age_seconds"]
    assert overview["ok"] == health["ok"]


# ---- 用户管理 ----

def test_self_reset_is_rejected_without_losing_session_or_password(console):
    client, admin, _ = console
    response = client.post(f"/api/admin/users/{admin['id']}/reset-password")
    assert response.status_code == 400
    assert "修改密码" in response.json()["detail"]
    assert client.get("/api/admin/users").status_code == 200
    assert auth.verify_login(ADMIN_EMAIL, PASSWORD)
    assert not storage.get_user(admin["id"])["must_change_password"]


def test_password_change_keeps_current_session_and_revokes_others(console):
    client, _, _ = console
    other = TestClient(app_module.app)
    assert other.post("/api/login", json={"email": ADMIN_EMAIL, "password": PASSWORD}).status_code == 200
    response = client.post("/api/change-password", json={
        "current_password": PASSWORD, "new_password": "changed-password-123",
    })
    assert response.status_code == 200
    assert client.get("/api/admin/users").status_code == 200
    assert other.get("/api/me").status_code == 401
    assert not auth.verify_login(ADMIN_EMAIL, PASSWORD)
    assert auth.verify_login(ADMIN_EMAIL, "changed-password-123")


def test_wrong_current_password_preserves_session_and_password(console):
    client, _, _ = console
    response = client.post("/api/change-password", json={
        "current_password": "wrong-password-123", "new_password": "changed-password-123",
    })
    assert response.status_code == 400
    assert client.get("/api/admin/users").status_code == 200
    assert auth.verify_login(ADMIN_EMAIL, PASSWORD)


def test_member_reset_then_change_preserves_admin_and_member_current_sessions(console):
    client, _, member = console
    friend = _as_member()
    result = client.post(f"/api/admin/users/{member['id']}/reset-password")
    assert result.status_code == 200
    assert client.get("/api/admin/users").status_code == 200
    assert friend.get("/api/me").status_code == 401
    temporary = result.json()["temporary_password"]
    login = friend.post("/api/login", json={"email": USER_EMAIL, "password": temporary})
    assert login.status_code == 200
    assert login.json()["user"]["must_change_password"]
    assert friend.get("/api/tasks").status_code == 403
    assert friend.post("/api/change-password", json={
        "current_password": temporary, "new_password": "member-changed-123",
    }).status_code == 200
    assert not friend.get("/api/me").json()["must_change_password"]
    assert friend.get("/api/tasks").status_code == 200
    assert client.get("/api/admin/users").status_code == 200

def test_user_list_carries_usage_metadata(console):
    client, _, member = console
    storage.create_task({
        "id": "admintask1", "owner_id": member["id"], "title": "会员的任务",
        "source_type": "upload", "source": None, "status": "success",
        "stage": "完成", "language": "zh",
    })
    rows = client.get("/api/admin/users").json()
    row = next(item for item in rows if item["id"] == member["id"])
    assert row["usage"]["task_count"] == 1
    assert row["usage"]["finished_count"] == 1
    assert row["usage"]["total_bytes"] > 0


def test_admin_cannot_delete_itself_or_another_admin(console):
    client, admin, _ = console
    other = _make_user(OTHER_ADMIN_EMAIL, role="admin")
    assert client.delete(f"/api/admin/users/{admin['id']}").status_code == 400
    assert client.delete(f"/api/admin/users/{other['id']}").status_code == 403
    assert storage.get_user(admin["id"]) is not None
    assert storage.get_user(other["id"]) is not None


def test_deleting_a_user_removes_its_tasks_media_and_frees_the_seat(console):
    client, _, member = console
    media = storage.UPLOAD_DIR / "admindel.m4a"
    media.write_bytes(b"x" * 2048)
    storage.create_task({
        "id": "admindel", "owner_id": member["id"], "title": "待删除任务",
        "source_type": "upload", "source": None, "media_path": str(media),
        "status": "success", "stage": "完成", "language": "zh",
    })
    before = client.get("/api/admin/registration").json()["users_total"]

    body = client.delete(f"/api/admin/users/{member['id']}").json()
    assert body["deleted_tasks"] == 1
    assert body["freed_bytes"] >= 2048
    assert not media.exists()
    assert storage.get_user(member["id"]) is None
    assert storage.get_task("admindel") is None
    assert client.get("/api/admin/registration").json()["users_total"] == before - 1


def test_revoke_sessions_logs_the_member_out_immediately(console):
    client, _, member = console
    friend = _as_member()
    assert friend.get("/api/me").status_code == 200
    assert client.post(f"/api/admin/users/{member['id']}/revoke-sessions").status_code == 200
    assert friend.get("/api/me").status_code == 401


def test_admin_sets_retention_and_cleans_up_on_behalf_of_a_member(console):
    client, _, member = console
    updated = client.patch(f"/api/admin/users/{member['id']}/retention", json={"retention_days": 14})
    assert updated.status_code == 200
    assert updated.json()["retention_days"] == 14
    assert storage.get_user(member["id"])["retention_days"] == 14

    assert client.patch(
        f"/api/admin/users/{member['id']}/retention", json={"retention_days": 30},
    ).status_code == 400

    cleanup = client.post(f"/api/admin/users/{member['id']}/cleanup")
    assert cleanup.status_code == 200
    assert cleanup.json()["deleted_count"] == 0


def test_missing_user_is_reported_as_404(console):
    client, _, _ = console
    assert client.delete("/api/admin/users/nope").status_code == 404
    assert client.post("/api/admin/users/nope/revoke-sessions").status_code == 404
    assert client.patch("/api/admin/users/nope/retention", json={"retention_days": 7}).status_code == 404
    assert client.post("/api/admin/users/nope/cleanup").status_code == 404


def _bulk(client, *users):
    return client.post("/api/admin/users/bulk-delete", json={"users": [
        {"id": user["id"], "status": user["status"]} for user in users
    ]})


def test_bulk_delete_removes_selected_data_and_sessions_only(console):
    client, admin, member = console
    pending = _make_user("bulk-pending@example.com", status="pending")
    friend = _as_member()
    media = storage.UPLOAD_DIR / "bulk-delete.m4a"
    media.write_bytes(b"x" * 32)
    storage.create_task({"id": "bulk-delete", "owner_id": member["id"], "title": "fixture",
                         "source_type": "upload", "media_path": str(media), "status": "success"})
    result = _bulk(client, member, pending)
    assert result.status_code == 200, result.text
    assert result.json()["deleted_count"] == 2
    assert result.json()["deleted_tasks"] == 1
    assert not media.exists()
    assert storage.get_task("bulk-delete") is None
    assert storage.get_user(member["id"]) is None
    assert storage.get_user(pending["id"]) is None
    assert friend.get("/api/me").status_code == 401
    assert client.get("/api/admin/users").status_code == 200
    assert storage.get_user(admin["id"]) is not None
    assert any(row["action"] == "user.bulk_delete" for row in storage.list_audit())


@pytest.mark.parametrize("invalid", ["self", "admin", "stale", "missing", "duplicate", "active"])
def test_invalid_bulk_selection_never_partially_deletes(console, invalid):
    client, admin, member = console
    other = _make_user("bulk-other@example.com", status="pending")
    target = other.copy()
    if invalid == "self": target = admin
    if invalid == "admin": target = _make_user(OTHER_ADMIN_EMAIL, role="admin")
    if invalid == "stale": storage.update_user_status(other["id"], "approved", admin["id"])
    if invalid == "missing": target["id"] = "missing-id"
    if invalid == "duplicate": target = member
    if invalid == "active":
        storage.create_task({"id": "bulk-active", "owner_id": other["id"], "title": "fixture", "source_type": "upload", "status": "processing"})
    response = _bulk(client, member, target)
    assert response.status_code in (403, 409), response.text
    assert storage.get_user(member["id"]) is not None
    assert storage.get_user(other["id"]) is not None


def test_bulk_delete_requires_admin_and_bounded_selection(console):
    client, _, member = console
    assert _bulk(_as_member(), member).status_code == 403
    assert _bulk(TestClient(app_module.app), member).status_code == 401
    assert _bulk(client).status_code == 422
    assert _bulk(client, *([member] * 201)).status_code == 422
