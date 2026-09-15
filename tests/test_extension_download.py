"""扩展下载地址的契约：站长在后台填，会员在工作台看到。

扩展包不由本站托管——站长把 ZIP 传到网盘，把分享链接填进后台。于是这里守的
不是「打包对不对」，而是这条链接从填进去到显示出来的路上，有哪几件事一旦悄悄
改坏、线上不会报错、只会让人装不上或者被坑：

  1. **只许 http(s)**。这个值最终是页面上的一个 href，`javascript:` 漏过去
     就是一个注入点，而这种配置错误平时一声不吭。
  2. **要登录才看得到**。分享链接常带提取码，这道门让「拿到链接的人」
     至少是「有账号的人」。
  3. **只有站长能改**。会员能改就等于谁都能把下载按钮指到任意地址。
  4. **没配时不能给一个死按钮**，页面要说明还没配。
"""
from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制(见该文件说明)。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.infrastructure import storage
from videotranscriber.services import authentication as auth
from videotranscriber.web import application as app_module

PASSWORD = "extension-dl-123"
SHARE_URL = "https://share.example.com/s/5u9vq0iQ?code=zero"


@pytest.fixture(autouse=True)
def _no_bootstrap_admin(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)


def _reset() -> None:
    # 限流按 IP 计数，全套测试共用同一个 TestClient 来源地址，不清就会被前面
    # 用例的登录次数挤成 429。tasks 有指向 users 的外键，要先于 users 清掉。
    app_module._rate_attempts.clear()
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    storage.clear_extension_download_settings()


def _client_for(email: str, *, role: str = "user") -> TestClient:
    storage.create_user(
        email, auth.hash_password(PASSWORD), role=role, status="approved",
        must_change_password=False, bypass_gate=True,
    )
    client = TestClient(app_module.app)
    assert client.post("/api/login", json={"email": email, "password": PASSWORD}).status_code == 200
    return client


def _member() -> TestClient:
    _reset()
    return _client_for("member@example.com")


def _owner() -> TestClient:
    _reset()
    return _client_for("owner@example.com", role="admin")


# ── 站长配置 ────────────────────────────────────────────────────────────


def test_owner_can_publish_a_download_link() -> None:
    owner = _owner()
    saved = owner.put("/api/admin/extension", json={
        "url": SHARE_URL, "label": "小飞机网盘", "version": "0.18.3", "note": "提取码 zero",
    })
    assert saved.status_code == 200
    assert saved.json() == {
        "configured": True,
        "url": SHARE_URL,
        "label": "小飞机网盘",
        "version": "0.18.3",
        "note": "提取码 zero",
    }
    assert owner.get("/api/admin/extension").json()["url"] == SHARE_URL


def test_clearing_takes_the_button_away() -> None:
    owner = _owner()
    owner.put("/api/admin/extension", json={"url": SHARE_URL, "label": "", "version": "", "note": ""})
    assert owner.delete("/api/admin/extension").json()["configured"] is False
    assert owner.get("/api/extension/package").json() == {"configured": False}


@pytest.mark.parametrize(
    "bad_url",
    [
        "javascript:alert(1)",
        "JavaScript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
        "https://",          # 只有协议，没有主机
        "   ",
        "不是一个地址",
    ],
)
def test_unsafe_or_broken_urls_are_rejected_on_write(bad_url: str) -> None:
    """挡在写入口。放进去再指望读的地方各自小心，迟早会漏。"""
    owner = _owner()
    response = owner.put("/api/admin/extension", json={
        "url": bad_url, "label": "", "version": "", "note": "",
    })
    assert response.status_code == 400, f"这个地址不该被接受：{bad_url}"
    assert owner.get("/api/admin/extension").json()["configured"] is False


def test_a_rejected_edit_leaves_the_previous_link_alone() -> None:
    """改坏一次不能把已经能用的链接弄没了。"""
    owner = _owner()
    owner.put("/api/admin/extension", json={"url": SHARE_URL, "label": "", "version": "", "note": ""})
    owner.put("/api/admin/extension", json={
        "url": "javascript:alert(1)", "label": "", "version": "", "note": "",
    })
    assert owner.get("/api/admin/extension").json()["url"] == SHARE_URL


def test_members_cannot_change_the_link() -> None:
    """会员能改就等于谁都能把下载按钮指到任意地址。"""
    _reset()
    storage.create_user(
        "owner2@example.com", auth.hash_password(PASSWORD), role="admin", status="approved",
        must_change_password=False, bypass_gate=True,
    )
    member = _client_for("member2@example.com")
    for method, kwargs in (
        ("put", {"json": {"url": "https://evil.example.com/x", "label": "", "version": "", "note": ""}}),
        ("delete", {}),
        ("get", {}),
    ):
        response = getattr(member, method)("/api/admin/extension", **kwargs)
        assert response.status_code in {401, 403}, f"{method} 被会员调通了"


# ── 会员侧 ──────────────────────────────────────────────────────────────


def test_members_see_the_link_once_it_is_configured() -> None:
    owner = _owner()
    owner.put("/api/admin/extension", json={
        "url": SHARE_URL, "label": "小飞机网盘", "version": "0.18.3", "note": "提取码 zero",
    })
    member = TestClient(app_module.app)
    storage.create_user(
        "reader@example.com", auth.hash_password(PASSWORD), role="user", status="approved",
        must_change_password=False, bypass_gate=True,
    )
    assert member.post(
        "/api/login", json={"email": "reader@example.com", "password": PASSWORD},
    ).status_code == 200
    assert member.get("/api/extension/package").json() == {
        "configured": True,
        "url": SHARE_URL,
        "label": "小飞机网盘",
        "version": "0.18.3",
        "note": "提取码 zero",
    }


def test_unconfigured_is_reported_not_faked() -> None:
    """没配就明说没配，让页面去解释；不能回一个空 url 让人点了没反应。"""
    member = _member()
    assert member.get("/api/extension/package").json() == {"configured": False}


def test_anonymous_visitors_cannot_read_the_link() -> None:
    """分享链接常带提取码，不能对未登录的人公开。"""
    owner = _owner()
    owner.put("/api/admin/extension", json={"url": SHARE_URL, "label": "", "version": "", "note": ""})
    anonymous = TestClient(app_module.app)
    response = anonymous.get("/api/extension/package", follow_redirects=False)
    assert response.status_code in {302, 303, 401}
    assert SHARE_URL not in response.text


def test_label_falls_back_when_left_empty() -> None:
    owner = _owner()
    owner.put("/api/admin/extension", json={"url": SHARE_URL, "label": "", "version": "", "note": ""})
    assert owner.get("/api/extension/package").json()["label"] == "下载扩展包"


# ── 分享链接 ────────────────────────────────────────────────────────────


def test_share_link_lands_on_the_workbench_dialog() -> None:
    """`/extension` 是发给别人的安装链接：登录后必须落在自动打开弹窗的工作台。"""
    member = _member()
    response = member.get("/extension", follow_redirects=False)
    assert response.status_code == 302
    assert response.headers["location"] == "/?dialog=extension"


def test_share_link_sends_anonymous_visitors_to_login_and_back() -> None:
    """朋友第一次点链接时还没登录，登录后要能自己回到安装入口。"""
    _reset()
    anonymous = TestClient(app_module.app)
    response = anonymous.get("/extension", follow_redirects=False)
    assert response.status_code in {302, 303}
    location = response.headers["location"]
    assert location.startswith("/login")
    assert "/extension" in location
