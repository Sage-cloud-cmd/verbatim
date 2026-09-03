"""/next 前缀下 React 重构版页面的路由与鉴权契约。

过渡期新旧页面并存,新壳走的是另一套 URL。鉴权中间件原本按精确路径匹配
("/admin"、"/tasks/<id>"),前缀一变就会整片失效:非管理员能打开新控制台、
任何登录用户能打开别人的任务详情。这里把这三条语义钉死。
"""
from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制(见该文件说明)。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.infrastructure import storage
from videotranscriber.services import authentication as auth
from videotranscriber.web import application as app_module

PASSWORD = "next-shell-123"
BUILD_DIR = app_module.STATIC_DIR / "app"


@pytest.fixture(autouse=True)
def _no_bootstrap_admin(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)


def _reset() -> None:
    # 登录限流按 IP 计数,全套测试跑下来 TestClient 共用同一个来源地址,
    # 不清就会被上一批用例的登录次数挤成 429。
    app_module._rate_attempts.clear()
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")


def _user(email: str, *, role: str = "user") -> dict:
    return storage.create_user(
        email, auth.hash_password(PASSWORD), role=role, status="approved",
        must_change_password=False, bypass_gate=True,
    )


def _client_for(email: str) -> TestClient:
    client = TestClient(app_module.app)
    assert client.post("/api/login", json={"email": email, "password": PASSWORD}).status_code == 200
    return client


def test_build_output_is_present_and_committed() -> None:
    """产物入库是部署前提:服务器上没有 Node,拉不到产物就只有 404。"""
    for name in ("workbench.html", "detail.html", "login.html", "admin.html"):
        assert (BUILD_DIR / name).is_file(), f"缺少构建产物 {name},请先执行 npm run build"
    assert list((BUILD_DIR / "assets").glob("*.js")), "缺少带 content hash 的 JS 产物"


def test_next_pages_render_the_react_shell() -> None:
    _reset()
    _user("next-owner@example.com", role="admin")
    client = _client_for("next-owner@example.com")
    for route in ("/next", "/next/admin", "/next/login"):
        response = client.get(route)
        assert response.status_code == 200, route
        assert '<div id="root"></div>' in response.text, route
        assert "/static/app/assets/" in response.text, route
        # HTML 必须每次取新,否则用户永远拿不到新版产物。
        assert response.headers.get("cache-control") == "no-cache", route
        # 不能再注入 `?v=`:chunk 之间的 import 在 JS 里改不到,加了就变成同一份下载两次。
        assert "?v=" not in response.text, route


def test_build_assets_are_immutable_without_a_query_parameter() -> None:
    """chunk 互相 import 时不会带查询参数,缓存头必须按路径给,否则一份都发不出去。"""
    client = TestClient(app_module.app)
    asset = next(iter(sorted((BUILD_DIR / "assets").glob("*.js"))))
    response = client.get(f"/static/app/assets/{asset.name}")
    assert response.status_code == 200
    assert response.headers.get("cache-control") == "public, max-age=31536000, immutable"
    # 老资源不受影响:没带 `?v=` 就不该被钉成永久缓存。
    assert client.get("/static/login.css").headers.get("cache-control") is None


def test_next_login_is_the_only_anonymous_entry() -> None:
    _reset()
    anon = TestClient(app_module.app)
    assert anon.get("/next/login").status_code == 200
    for route in ("/next", "/next/admin", "/next/tasks/whatever"):
        response = anon.get(route, follow_redirects=False)
        assert response.status_code == 302, route
        assert response.headers["location"].startswith("/login?next="), route


def test_next_console_stays_admin_only() -> None:
    _reset()
    _user("plain-member@example.com")
    member = _client_for("plain-member@example.com")
    assert member.get("/next/admin", follow_redirects=False).status_code == 302
    assert member.get("/admin", follow_redirects=False).status_code == 302


def test_next_detail_keeps_task_ownership_check() -> None:
    """前缀多了一层,_task_id_from_path 仍必须认出任务号,否则归属校验整条失效。"""
    _reset()
    owner = _user("task-owner@example.com")
    _user("outsider@example.com")
    task = storage.create_task({
        "id": "next-detail-task", "owner_id": owner["id"],
        "title": "demo.mp4", "source_type": "upload", "status": "pending",
    })
    assert app_module._task_id_from_path(f"/next/tasks/{task['id']}") == task["id"]

    assert _client_for("task-owner@example.com").get(f"/next/tasks/{task['id']}").status_code == 200
    outsider = _client_for("outsider@example.com")
    assert outsider.get(f"/next/tasks/{task['id']}", follow_redirects=False).status_code == 302


def test_legacy_pages_are_untouched() -> None:
    """新壳是并存,不是替换:老页面必须还是老 HTML。"""
    _reset()
    _user("legacy-check@example.com")
    client = _client_for("legacy-check@example.com")
    assert 'src="/static/app.js' in client.get("/").text
    assert "/static/app/assets/" not in client.get("/").text
