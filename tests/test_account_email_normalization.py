"""建号与登录必须共用同一套邮箱规则。

回归的是这个缺陷:`ensure_admin` 过去把邮箱原样入库,而登录路径的 `normalize_email`
要求域名带点号。于是 `admin@localhost` 建得出来、永远登不进去,用户看到的只有
「邮箱或密码不正确」。这里钉住三件事:

  1. 不合法邮箱在**建号阶段**就被挡下,并且报错说得清怎么改;
  2. 合法邮箱建出来的账号**真的能登录**(证明建号与登录的规范化前后一致);
  3. 存量废账号只被**报告**,不被自动删改。
"""
from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制(见该文件说明)。
import logging

import pytest
from fastapi.testclient import TestClient

from videotranscriber.domain.email import INVALID_EMAIL_HINT, is_reachable_email, normalize_email
from videotranscriber.infrastructure import storage
from videotranscriber.services import authentication as auth
from videotranscriber.web import application as app_module

PASSWORD = "email-rule-pass-123"


@pytest.fixture(autouse=True)
def _no_bootstrap_admin(monkeypatch):
    """test_backend_legacy.py 在导入时就把 VIDEO_TRANSCRIBER_ADMIN_PASSWORD 写进了 os.environ,
    之后每个 TestClient 启动都会 ensure_admin 出一个额外账号,污染本文件的人数断言。
    这里按仓库既有做法在每个用例内摘掉它。"""
    monkeypatch.delenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)


def _reset() -> None:
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")


@pytest.mark.parametrize("bad", ["admin@localhost", "admin@server", "owner@", "@example.com", "owner"])
def test_create_user_refuses_addresses_that_could_never_log_in(bad):
    _reset()
    with pytest.raises(ValueError) as raised:
        storage.create_user(bad, auth.hash_password(PASSWORD), status="approved", bypass_gate=True)
    # 报错要能指导操作:说清是域名缺点号,并给一个照着改就对的占位符模式
    # (不是一个具体的、语法合法的邮箱字符串——那类例子容易被原样抄进 .env,
    # 一旦举例用了 deploy/setup.sh 判定为样例账号的保留域名,下次部署会被拦下)。
    assert "点号" in str(raised.value)
    assert "姓名@公司域名.顶级域" in str(raised.value)
    assert storage.list_users() == []


def test_ensure_admin_refuses_localhost_instead_of_building_a_dead_account():
    _reset()
    with pytest.raises(ValueError, match="点号"):
        storage.ensure_admin("admin@localhost", auth.hash_password(PASSWORD))
    assert storage.get_user_by_email("admin@localhost") is None


def test_ensure_admin_account_can_actually_log_in():
    """关键用例:建号与登录走同一套规范化,所以建完必须真的登得进去。"""
    _reset()
    created = storage.ensure_admin("  Owner@Example.COM ", auth.hash_password(PASSWORD))
    assert created["email"] == "owner@example.com"

    with TestClient(app_module.app) as client:
        app_module._rate_attempts.clear()
        # 用户原样敲进去的大小写与空格,登录同样要认。
        assert client.post(
            "/api/login", json={"email": "  Owner@Example.COM ", "password": PASSWORD}
        ).status_code == 200

    assert auth.verify_login("owner@example.com", PASSWORD) is not None


def test_ensure_admin_is_idempotent_for_the_same_address_in_a_different_case():
    _reset()
    first = storage.ensure_admin("owner@example.com", auth.hash_password(PASSWORD))
    second = storage.ensure_admin("OWNER@EXAMPLE.COM", auth.hash_password(PASSWORD))
    assert first["id"] == second["id"]
    assert len(storage.list_users()) == 1


def test_registration_route_reports_the_actionable_reason():
    _reset()
    with TestClient(app_module.app) as client:
        app_module._rate_attempts.clear()
        response = client.post("/api/register", json={"email": "friend@localhost", "password": PASSWORD})
    assert response.status_code == 400
    assert "点号" in response.json()["detail"]


def test_startup_refuses_to_boot_with_an_unusable_admin_email(monkeypatch):
    _reset()
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_EMAIL", "admin@localhost")
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", PASSWORD)
    with pytest.raises(RuntimeError) as raised:
        with TestClient(app_module.app):
            pass
    message = str(raised.value)
    assert "VIDEO_TRANSCRIBER_ADMIN_EMAIL" in message
    assert "点号" in message
    assert storage.list_users() == []


def test_existing_dead_accounts_are_reported_but_never_touched(caplog):
    """存量废账号:只体检、只警告,一行数据都不许动。"""
    _reset()
    # 绕过新校验直接写一行,复现修复之前留下的历史数据。
    with storage.connect() as conn:
        conn.execute(
            "INSERT INTO users(id,email,password_hash,role,status,must_change_password,created_at)"
            " VALUES('legacy','admin@localhost','x','admin','approved',0,'2026-01-01T00:00:00Z')"
        )

    assert auth.unreachable_accounts() == ["admin@localhost"]

    with caplog.at_level(logging.WARNING, logger="videotranscriber.web"):
        app_module._warn_unreachable_accounts()
    assert "admin@localhost" in caplog.text

    # 体检之后账号仍在原处,状态、角色、密码散列都没变。
    survivor = storage.get_user_by_email("admin@localhost")
    assert survivor is not None
    assert survivor["role"] == "admin" and survivor["password_hash"] == "x"
    assert len(storage.list_users()) == 1


def test_normalization_rule_has_exactly_one_implementation():
    """服务层只是转出 domain 的那一份。两处各写一套就会再漂移一次。"""
    from videotranscriber.domain import email as domain_email

    assert auth.normalize_email is domain_email.normalize_email
    assert auth.INVALID_EMAIL_HINT is INVALID_EMAIL_HINT
    assert normalize_email(" A@B.CO ") == "a@b.co"
    assert is_reachable_email("a@b.co") is True
    assert is_reachable_email("A@b.co") is False
    assert is_reachable_email("a@localhost") is False
