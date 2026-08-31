from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制(见该文件说明)。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage

ADMIN_EMAIL = "gate-owner@example.com"
PASSWORD = "registration-gate-123"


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


@pytest.fixture(autouse=True)
def _restore_registration_defaults():
    """注册开关和名额存在共享的 settings 表里。本文件是全套中唯一会改它的地方,
    不还原就会让后面所有建账号的用例撞上『已暂停』或『已达上限』。"""
    yield
    storage.init_db()
    storage.delete_setting("registration")


@pytest.fixture()
def owner():
    _reset()
    storage.create_user(ADMIN_EMAIL, auth.hash_password(PASSWORD), role="admin",
                        status="approved", must_change_password=False, bypass_gate=True)
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": ADMIN_EMAIL, "password": PASSWORD}).status_code == 200
        yield client


def _register(client: TestClient, email: str):
    app_module._rate_attempts.clear()
    return client.post("/api/register", json={"email": email, "password": "new-member-pass-1"})


def test_defaults_stay_open_with_twenty_seats(owner):
    body = owner.get("/api/admin/registration").json()
    assert body["open"] is True
    assert body["max_users"] == 20
    assert body["users_total"] == 1
    assert body["seats_left"] == 19


def test_closing_registration_rejects_new_sign_ups_and_reopening_restores_them(owner):
    assert _register(owner, "before-close@example.com").status_code == 201

    assert owner.patch("/api/admin/registration", json={"open": False, "max_users": 20}).status_code == 200
    blocked = _register(owner, "while-closed@example.com")
    assert blocked.status_code == 400
    assert "暂停" in blocked.json()["detail"]
    assert storage.get_user_by_email("while-closed@example.com") is None

    assert owner.patch("/api/admin/registration", json={"open": True, "max_users": 20}).status_code == 200
    assert _register(owner, "after-reopen@example.com").status_code == 201


def test_seat_cap_is_enforced_and_freed_by_deleting_a_user(owner):
    assert owner.patch("/api/admin/registration", json={"open": True, "max_users": 2}).status_code == 200
    assert _register(owner, "seat-two@example.com").status_code == 201  # 站长 + 1 = 满

    full = _register(owner, "seat-three@example.com")
    assert full.status_code == 400
    assert "上限" in full.json()["detail"]

    taken = storage.get_user_by_email("seat-two@example.com")
    assert owner.delete(f"/api/admin/users/{taken['id']}").status_code == 200
    assert _register(owner, "seat-three@example.com").status_code == 201


def test_seat_cap_cannot_be_set_below_existing_accounts(owner):
    assert _register(owner, "extra-one@example.com").status_code == 201
    assert _register(owner, "extra-two@example.com").status_code == 201
    response = owner.patch("/api/admin/registration", json={"open": True, "max_users": 2})
    assert response.status_code == 400
    assert "不能小于" in response.json()["detail"]
    assert storage.registration_settings()["max_users"] == 20


def test_seat_cap_range_is_validated(owner):
    assert owner.patch("/api/admin/registration", json={"open": True, "max_users": 0}).status_code == 422
    assert owner.patch("/api/admin/registration", json={"open": True, "max_users": 500}).status_code == 422


def test_the_owner_bootstrap_ignores_the_registration_gate(owner):
    """关闭注册、名额占满都不能把站长自己锁在服务器外面。"""
    assert owner.patch("/api/admin/registration", json={"open": False, "max_users": 1}).status_code == 200
    rescued = storage.ensure_admin("rescue-owner@example.com", auth.hash_password(PASSWORD))
    assert rescued["role"] == "admin"
    assert storage.get_user_by_email("rescue-owner@example.com") is not None
