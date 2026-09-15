"""邀请码注册。

在此之前,朋友要用这个工作台必须走「注册 → pending → 微信戳站长 → 站长开后台批准」。
邀请码把这一串压成一条链接:点开、填邮箱密码、直接进工作台。

这里守住三条不能松的边界:
- 邀请码**跳过公开注册开关**(站长关掉公开注册后仍要能定向放人),但**不跳过名额上限**。
- 核销与建号必须原子:建号失败时邀请码不能被白白消耗。
- 库里只存 SHA-256,明文只在创建那一次回显;审计日志里也不许出现明文。
"""
from __future__ import annotations

import json

# 数据目录隔离由项目根 conftest.py 统一强制(见该文件说明)。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage

ADMIN_EMAIL = "owner@example.com"
PASSWORD = "invite-suite-123"
NEW_PASSWORD = "friend-password-123"


@pytest.fixture(autouse=True)
def _no_bootstrap_admin(monkeypatch):
    """与 test_admin_console.py 同一处理:摘掉环境里的站长密码,避免额外账号污染名额断言。"""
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
def console():
    _reset()
    storage.create_user(ADMIN_EMAIL, auth.hash_password(PASSWORD), role="admin",
                        status="approved", bypass_gate=True)
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": ADMIN_EMAIL, "password": PASSWORD}).status_code == 200
        yield client


def _issue(console, **overrides) -> tuple[str, dict]:
    payload = {"label": "给朋友", "max_uses": 1, "ttl_days": 7, **overrides}
    response = console.post("/api/admin/invites", json=payload)
    assert response.status_code == 201, response.text
    body = response.json()
    return body["code"], body["invite"]


def _signup(email: str, code: str | None = None, password: str = NEW_PASSWORD):
    payload = {"email": email, "password": password}
    if code is not None:
        payload["invite"] = code
    return TestClient(app_module.app).post("/api/register", json=payload)


# ---- 权限 ----

def test_invite_endpoints_reject_normal_accounts(console):
    storage.create_user("member@example.com", auth.hash_password(PASSWORD), status="approved", bypass_gate=True)
    friend = TestClient(app_module.app)
    assert friend.post("/api/login", json={"email": "member@example.com", "password": PASSWORD}).status_code == 200
    assert friend.get("/api/admin/invites").status_code == 403
    assert friend.post("/api/admin/invites", json={"label": "x"}).status_code == 403
    assert friend.delete("/api/admin/invites/whatever").status_code == 403


# ---- 快速通道本身 ----

def test_invited_signup_is_approved_and_signed_in_immediately(console):
    code, _ = _issue(console)
    response = _signup("friend@example.com")
    assert response.status_code == 400  # 无邀请码不能建号

    client = TestClient(app_module.app)
    response = client.post("/api/register", json={
        "email": "invited@example.com", "password": NEW_PASSWORD, "invite": code,
    })
    assert response.status_code == 201
    body = response.json()
    assert body["user"]["status"] == "approved"
    assert body["redirect"] == "/"
    # 会话当场建好,不需要再登录一次。
    assert client.cookies.get(app_module.AUTH_COOKIE)
    me = client.get("/api/me")
    assert me.status_code == 200 and me.json()["email"] == "invited@example.com"


def test_plain_signup_is_rejected_without_creating_account(console):
    response = _signup("plain@example.com")
    assert response.status_code == 400
    assert storage.get_user_by_email("plain@example.com") is None


# ---- 次数与有效期 ----

def test_single_use_code_cannot_be_reused(console):
    code, _ = _issue(console, max_uses=1)
    assert _signup("first@example.com", code).status_code == 201
    second = _signup("second@example.com", code)
    assert second.status_code == 400
    assert second.json()["detail"] == "邀请码无效或已失效"
    assert storage.get_user_by_email("second@example.com") is None


def test_multi_use_code_runs_out_after_its_quota(console):
    code, record = _issue(console, max_uses=3, label="发群里")
    for index in range(3):
        assert _signup(f"m{index}@example.com", code).status_code == 201
    assert _signup("overflow@example.com", code).status_code == 400

    listed = next(row for row in console.get("/api/admin/invites").json() if row["id"] == record["id"])
    assert listed["state"] == "used_up"
    assert listed["used_count"] == 3
    assert [entry["email"] for entry in listed["used"]] == [f"m{i}@example.com" for i in range(3)]


def test_expired_code_is_rejected(console):
    code, record = _issue(console, ttl_days=1)
    invites = json.loads(storage.get_setting("invites"))
    for entry in invites.values():
        if entry["id"] == record["id"]:
            entry["expires_at"] = "2020-01-01T00:00:00+00:00"
    storage.set_setting("invites", json.dumps(invites))

    assert storage.peek_invite(code) is None
    assert _signup("late@example.com", code).status_code == 400
    listed = next(row for row in console.get("/api/admin/invites").json() if row["id"] == record["id"])
    assert listed["state"] == "expired"


def test_revoked_code_dies_immediately(console):
    code, record = _issue(console, max_uses=5)
    assert console.delete(f"/api/admin/invites/{record['id']}").status_code == 200
    assert _signup("toolate@example.com", code).status_code == 400
    assert console.delete(f"/api/admin/invites/{record['id']}").status_code == 404


# ---- 不能松的边界 ----

def test_invite_bypasses_the_registration_switch_but_never_the_seat_cap(console):
    """关掉公开注册后邀请码仍然可用——这正是它存在的理由;但名额是硬墙。"""
    storage.set_registration_settings(open_registration=False, max_users=3)
    code, _ = _issue(console, max_uses=10)

    assert _signup("nocode@example.com").status_code == 400          # 无码:被开关拦住
    assert _signup("viainvite@example.com", code).status_code == 201  # 有码:放行

    # 站长 + 上面这位 = 2 个,名额 3,再来一个刚好满。
    assert _signup("third@example.com", code).status_code == 201
    blocked = _signup("fourth@example.com", code)
    assert blocked.status_code == 400
    assert "上限" in blocked.json()["detail"]


def test_invite_is_not_spent_when_account_creation_fails(console):
    """邮箱重复导致建号失败时,核销必须跟着回滚,否则这一次名额白白蒸发。"""
    code, record = _issue(console, max_uses=1)
    assert _signup("taken@example.com", code).status_code == 201

    # 换一枚全新的码,验证失败路径不会消耗它。
    fresh_code, fresh_record = _issue(console, max_uses=1)
    duplicate = _signup("taken@example.com", fresh_code)
    assert duplicate.status_code == 201  # 邮箱重复被匿名化成“已提交”,防枚举
    assert duplicate.json().get("redirect") is None

    still_usable = storage.peek_invite(fresh_code)
    assert still_usable is not None and still_usable["used_count"] == 0
    listed = next(row for row in console.get("/api/admin/invites").json() if row["id"] == fresh_record["id"])
    assert listed["state"] == "active"


# ---- 明文不落地 ----

def test_plaintext_code_never_persists_or_leaks(console):
    import hashlib

    code, _ = _issue(console)
    stored = storage.get_setting("invites")
    assert code not in stored
    assert hashlib.sha256(code.encode()).hexdigest() in stored

    assert code not in console.get("/api/admin/invites").text
    assert code not in console.get("/api/admin/audit").text
    actions = [entry["action"] for entry in console.get("/api/admin/audit").json()]
    assert "invite.create" in actions


def test_preview_reveals_only_validity_and_label(console):
    code, _ = _issue(console, label="给老王")
    anon = TestClient(app_module.app)
    assert anon.get(f"/api/invite/{code}").json() == {"valid": True, "label": "给老王"}
    # 不存在与已失效必须长得一模一样,不泄露「这个码曾经存在」。
    assert anon.get("/api/invite/definitely-not-a-code").json() == {"valid": False}


def test_preview_is_rate_limited_against_enumeration(console):
    app_module._rate_attempts.clear()
    anon = TestClient(app_module.app)
    codes = [anon.get(f"/api/invite/guess-{index}").status_code for index in range(12)]
    assert 429 in codes, "预校验接口没有限流,邀请码可被暴力枚举"


# ---- 参数校验 ----

@pytest.mark.parametrize("payload", [
    {"max_uses": 0}, {"max_uses": 51}, {"ttl_days": 0}, {"ttl_days": 91},
])
def test_invalid_invite_parameters_are_refused(console, payload):
    assert console.post("/api/admin/invites", json=payload).status_code == 422


def test_permanent_invite_is_allowed(console):
    code, record = _issue(console, ttl_days=None)
    assert record["expires_at"] is None
    assert storage.peek_invite(code) is not None


# ---- 前端契约 ----

def test_login_page_handles_the_invite_landing():
    """邀请落地页的三件事:读 `invite` 参数、直接落在注册态、把码带进注册请求。

    这三条原先钉的是旧登录页(static/login.html + login.js,已删除),
    现在钉新登录页的源码 —— 规则没变,实现换了地方。
    """
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    state = (root / "frontend/src/auth/authState.ts").read_text(encoding="utf-8")
    page = (root / "frontend/src/auth/LoginPage.tsx").read_text(encoding="utf-8")

    assert 'params.get("invite")' in state
    # 带码进来直接落在注册页,而不是让人先点一下「注册申请」。
    assert "const mode: AuthMode = invite\n    ? \"register\"" in state
    assert "register(email.trim(), password, invite)" in page
    # 服务端已建会话时直接进工作台。
    assert "result.redirect" in page


def test_admin_console_exposes_invite_management():
    """站长后台的邀请码:签发、撤销、以及前端自己拼的邀请链接。

    这三条原先钉的是旧后台(static/admin.html + admin.js,已删除),
    现在钉新后台的源码。撤销仍然是行内二次确认(ConfirmAction),不是原生弹窗
    —— 「不许原生弹窗」由 tests/test_admin_next_contract.py 全局守着。
    """
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    api = (root / "frontend/src/api/admin.ts").read_text(encoding="utf-8")
    state = (root / "frontend/src/admin/adminState.ts").read_text(encoding="utf-8")
    section = (root / "frontend/src/admin/AccessSection.tsx").read_text(encoding="utf-8")

    assert '"/api/admin/invites"' in api
    assert "export function revokeInvite" in api
    assert '"invite.create": "创建邀请码"' in state and '"invite.revoke": "撤销邀请码"' in state
    # 链接由前端用 location.origin 拼,后端不需要知道对外域名。
    assert "`${origin}/login?invite=${encodeURIComponent(code)}`" in state
    assert "inviteLink(window.location.origin" in section
    # 撤销是破坏性操作,走共用的行内二次确认组件。
    assert "ConfirmAction" in section

@pytest.mark.parametrize("code", [None, "", " ", "invalid-invite"])
def test_invalid_invites_are_rejected_before_password_work(console, monkeypatch, code):
    def expensive_work_must_not_run(password):
        pytest.fail("Rejected registrations must not hash passwords")
    monkeypatch.setattr(auth, "hash_password", expensive_work_must_not_run)
    assert _signup("no-entry@example.com", code).status_code == 400
    assert storage.get_user_by_email("no-entry@example.com") is None


def test_single_use_invite_cannot_create_two_accounts_concurrently(console):
    from concurrent.futures import ThreadPoolExecutor
    code, _ = _issue(console)
    def attempt(index):
        try:
            auth.register(f"race-{index}@example.com", NEW_PASSWORD, code)
            return True
        except ValueError:
            return False
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sum(pool.map(attempt, range(2))) == 1
    assert sum(storage.get_user_by_email(f"race-{index}@example.com") is not None for index in range(2)) == 1
