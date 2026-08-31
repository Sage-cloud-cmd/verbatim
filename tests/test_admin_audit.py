from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制(见该文件说明)。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage

ADMIN_EMAIL = "audit-owner@example.com"
USER_EMAIL = "audit-member@example.com"
PASSWORD = "admin-audit-123"
SHARED_AI_KEY = "sk-audit-secret-NEVER-LOGGED"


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
def owner():
    _reset()
    storage.create_user(ADMIN_EMAIL, auth.hash_password(PASSWORD), role="admin",
                        status="approved", must_change_password=False, bypass_gate=True)
    member = storage.create_user(USER_EMAIL, auth.hash_password(PASSWORD), role="user",
                                 status="pending", must_change_password=False, bypass_gate=True)
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": ADMIN_EMAIL, "password": PASSWORD}).status_code == 200
        yield client, member
    storage.clear_shared_ai_config()


def _actions(client: TestClient) -> list[str]:
    return [row["action"] for row in client.get("/api/admin/audit").json()]


def test_every_owner_action_is_recorded_with_actor_and_target(owner):
    client, member = owner
    assert client.patch(f"/api/admin/users/{member['id']}/status", json={"status": "approved"}).status_code == 200
    entries = client.get("/api/admin/audit").json()
    assert entries, "批准账号后应当留下审计记录"
    latest = entries[0]
    assert latest["action"] == "user.approved"
    assert latest["actor_email"] == ADMIN_EMAIL
    assert latest["target_email"] == USER_EMAIL
    assert latest["created_at"]


def test_all_write_operations_leave_a_trail(owner):
    client, member = owner
    client.patch(f"/api/admin/users/{member['id']}/status", json={"status": "approved"})
    client.patch(f"/api/admin/users/{member['id']}/retention", json={"retention_days": 14})
    client.post(f"/api/admin/users/{member['id']}/revoke-sessions")
    client.post(f"/api/admin/users/{member['id']}/cleanup")
    client.patch("/api/admin/registration", json={"open": False, "max_users": 20})
    client.put("/api/admin/shared-ai", json={"key": SHARED_AI_KEY, "base_url": "https://relay.test/v1", "model": "m-1"})
    client.post(f"/api/admin/users/{member['id']}/reset-password")
    client.delete(f"/api/admin/users/{member['id']}")

    recorded = set(_actions(client))
    assert {
        "user.approved", "user.retention", "user.revoke_sessions", "user.cleanup",
        "registration.update", "shared_ai.update", "user.reset_password", "user.delete",
    } <= recorded


def test_audit_never_stores_a_temporary_password_or_an_ai_key(owner):
    client, member = owner
    client.patch(f"/api/admin/users/{member['id']}/status", json={"status": "approved"})
    temporary = client.post(f"/api/admin/users/{member['id']}/reset-password").json()["temporary_password"]
    client.put("/api/admin/shared-ai", json={"key": SHARED_AI_KEY, "base_url": "https://relay.test/v1", "model": "m-1"})

    dump = client.get("/api/admin/audit").text
    assert temporary not in dump
    assert SHARED_AI_KEY not in dump
    with storage.connect() as conn:
        rows = " ".join(str(dict(row)) for row in conn.execute("SELECT * FROM admin_audit_log"))
    assert temporary not in rows
    assert SHARED_AI_KEY not in rows


def test_a_read_only_request_writes_nothing(owner):
    client, _ = owner
    client.get("/api/admin/users")
    client.get("/api/admin/overview")
    client.get("/api/admin/registration")
    assert client.get("/api/admin/audit").json() == []


def test_history_survives_deleting_the_account_it_refers_to(owner):
    client, member = owner
    client.patch(f"/api/admin/users/{member['id']}/status", json={"status": "approved"})
    client.delete(f"/api/admin/users/{member['id']}")
    entries = client.get("/api/admin/audit").json()
    assert any(row["target_email"] == USER_EMAIL for row in entries), "账号删除后仍应看得到它的历史"


def test_expired_audit_rows_are_swept(owner):
    client, member = owner
    client.patch(f"/api/admin/users/{member['id']}/status", json={"status": "approved"})
    with storage.connect() as conn:
        conn.execute("UPDATE admin_audit_log SET created_at='2020-01-01T00:00:00+00:00'")
    assert storage.cleanup_expired_audit() == 1
    assert client.get("/api/admin/audit").json() == []
