"""静态资源缓存契约:HTML 每次取新,资源永久缓存,而「怎么让资源失效」有两套。

页面上的 CSS/JS 版本号曾经是手工维护的:四个 HTML 各自散着 5~8 种互不相同的
号(0.25.1 / 0.26.0 / 0.19.0.2 / 甚至光秃秃的 2)。改了文件却漏改版本号,
用户浏览器就继续用缓存里的旧文件——修好的 bug 在朋友那边没有生效,而且几乎
无从察觉。

现在四条正式地址(/、/login、/admin、/tasks/<id>)服务的都是 Vite 产物,失效
机制换成了**文件名里的 content hash**,所以这些页面**不许**再被注入 `?v=`:
chunk 之间的 import 路径写死在 JS 里,服务端改不到,加了 `?v=` 就变成同一个
chunk 下载两次(HTML 里的 preload 带参数、真正的 import 不带),既浪费带宽又让
其中一份拿不到缓存头。

按内容注入 `?v=` 的那套机制**没有删**:`/favicon.ico` 还在用它,老页面文件也还
在磁盘上(删除清单单独确认)。所以这里两套都钉:
  1. Vite 产物页面:no-cache 的 HTML + 不带 `?v=` + assets/ 按路径拿 immutable;
  2. `?v=` 机制本身:指纹跟内容走(不跟时间戳)、带指纹的请求 immutable、
     不带指纹的请求不许被钉成永久缓存、资源缺失时退化成裸路径。
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from videotranscriber.infrastructure import storage
from videotranscriber.services import authentication as auth
from videotranscriber.web import application as app

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"
PASSWORD = "fingerprint-123"
TASK_ID = "fingerprint-fixture"
# 由服务端渲染的页面。static/demo-*.html 等开发页直接走 StaticFiles,不在此列。
RENDERED_PAGES = ("/", "/login", "/admin", f"/tasks/{TASK_ID}")


def _client() -> TestClient:
    return TestClient(app.app)


@pytest.fixture(autouse=True)
def _no_bootstrap_admin(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)


def _admin_client() -> TestClient:
    """四条页面路由都在鉴权中间件后面,匿名取到的只会是一串 302。"""
    app._rate_attempts.clear()
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    owner = storage.create_user(
        "fingerprint-owner@example.com", auth.hash_password(PASSWORD), role="admin",
        status="approved", must_change_password=False, bypass_gate=True,
    )
    storage.create_task({
        "id": TASK_ID, "owner_id": owner["id"], "title": "demo.mp4",
        "source_type": "upload", "status": "pending",
    })
    client = TestClient(app.app)
    assert client.post(
        "/api/login",
        json={"email": "fingerprint-owner@example.com", "password": PASSWORD},
    ).status_code == 200
    return client


def test_source_html_carries_no_handwritten_version() -> None:
    """老 HTML 还在磁盘上(这一批只接管路由,不删文件),手写版本号仍然不许出现。"""
    for name in ("index.html", "detail.html", "login.html", "admin.html"):
        text = (STATIC / name).read_text(encoding="utf-8")
        handwritten = re.findall(r'(?:href|src)="/static/[^"]*\?v=[^"]*"', text)
        assert not handwritten, f"{name} 里出现手写版本号:{handwritten}"


def test_rendered_pages_are_vite_output_without_query_fingerprints() -> None:
    """四条正式地址服务的是产物,失效靠文件名里的 hash,不许再注入 `?v=`。"""
    client = _admin_client()
    for route in RENDERED_PAGES:
        response = client.get(route, follow_redirects=False)
        assert response.status_code == 200, route
        assert "/static/app/assets/" in response.text, f"{route} 不是 Vite 产物"
        assert "?v=" not in response.text, f"{route} 又被注入了 `?v=`"
        # HTML 必须每次取新:它引着带 hash 的文件名,缓存住就永远换不到新产物。
        assert response.headers.get("cache-control") == "no-cache", route


def test_build_assets_are_immutable_by_path_not_by_query() -> None:
    """chunk 互相 import 时不会带查询参数,缓存头只能按路径给。"""
    client = _client()
    asset = next(iter(sorted((STATIC / "app" / "assets").glob("*.js"))))
    response = client.get(f"/static/app/assets/{asset.name}")
    assert response.status_code == 200
    assert response.headers.get("cache-control") == "public, max-age=31536000, immutable"


def test_fingerprint_follows_content_not_timestamp() -> None:
    """改内容→指纹变;改回来→指纹变回原值(否则 pull 后未改动的文件会白白失效缓存)。

    刻意用一个临时文件而不是仓库里现成的资源:这个用例要连写三次,中途崩溃就会
    把一个被别的用例逐字节断言过的文件留在改坏的状态上。
    """
    name = ".fingerprint-contract-probe.css"
    target = STATIC / name
    assert not target.exists(), f"{name} 是本用例的临时文件,不该已经存在"

    def fingerprint() -> str:
        match = re.fullmatch(rf"/static/{re.escape(name)}\?v=([0-9a-f]{{10}})", app.asset_url(name))
        assert match, app.asset_url(name)
        return match.group(1)

    try:
        target.write_bytes(b"/* a */\n")
        before = fingerprint()
        target.write_bytes(b"/* b */\n")
        assert fingerprint() != before, "改了文件但指纹没变,浏览器会继续用旧缓存"
        target.write_bytes(b"/* a */\n")
        assert fingerprint() == before, "指纹跟着时间戳走了,应当只跟内容走"
    finally:
        target.unlink(missing_ok=True)


def test_cache_headers_still_honour_the_query_fingerprint() -> None:
    """`?v=` 那套机制没有删(favicon 还在用),它的两条边界照旧。"""
    client = _client()
    stamped = client.get(app.asset_url("favicon.svg"))
    assert stamped.headers.get("cache-control") == "public, max-age=31536000, immutable"
    # 不带指纹的请求(手输地址、旧书签)不能被钉成永久缓存。
    assert client.get("/static/favicon.svg").headers.get("cache-control") is None


def test_favicon_redirect_is_fingerprinted() -> None:
    location = _client().get("/favicon.ico", follow_redirects=False).headers["location"]
    assert re.fullmatch(r"/static/favicon\.svg\?v=[0-9a-f]{10}", location), location


def test_missing_asset_degrades_to_plain_path() -> None:
    """资源缺失时原样返回路径,只留一个 404,不额外抛异常把整页打挂。"""
    assert app.asset_url("definitely-not-here.css") == "/static/definitely-not-here.css"
