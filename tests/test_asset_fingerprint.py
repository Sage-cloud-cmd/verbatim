"""静态资源指纹契约。

页面上的 CSS/JS 版本号曾经是手工维护的:四个 HTML 各自散着 5~8 种互不相同的
号(0.25.1 / 0.26.0 / 0.19.0.2 / 甚至光秃秃的 2)。改了文件却漏改版本号,
用户浏览器就继续用缓存里的旧文件——修好的 bug 在朋友那边没有生效,而且几乎
无从察觉。这里把「服务端按内容注入指纹」这件事钉死,并防止有人再手写回去。
"""
from __future__ import annotations

import os
import re
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient

from videotranscriber.web import application as app

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"
# 由服务端渲染的页面。static/demo-*.html 等开发页直接走 StaticFiles,不在此列。
RENDERED_PAGES = {"/login": "login.html", "/": "index.html", "/admin": "admin.html"}
ASSET_WITH_VERSION = re.compile(r'(?:href|src)="(/static/[^"?]+)\?v=([0-9a-f]{10})"')


def _client() -> TestClient:
    return TestClient(app.app)


def test_source_html_carries_no_handwritten_version() -> None:
    """HTML 源文件里不允许出现手写版本号,否则又回到漏改就失效的老路。"""
    for name in ("index.html", "detail.html", "login.html", "admin.html"):
        text = (STATIC / name).read_text(encoding="utf-8")
        handwritten = re.findall(r'(?:href|src)="/static/[^"]*\?v=[^"]*"', text)
        assert not handwritten, f"{name} 里出现手写版本号:{handwritten}"


def test_rendered_pages_inject_content_fingerprint() -> None:
    client = _client()
    for route in RENDERED_PAGES:
        html = client.get(route).text
        stamped = ASSET_WITH_VERSION.findall(html)
        assert stamped, f"{route} 没有注入任何资源指纹"
        # 页面上引用的每一个 /static 资源都应带指纹,不能漏掉某一个。
        bare = re.findall(r'(?:href|src)="(/static/[^"?]+)"', html)
        assert not bare, f"{route} 存在未加指纹的资源:{bare}"
        for path, fingerprint in stamped:
            assert (STATIC / path[len("/static/"):]).exists(), f"{route} 指向不存在的资源 {path}"
            assert len(fingerprint) == 10


def test_fingerprint_follows_content_not_timestamp() -> None:
    """改内容→指纹变;改回来→指纹变回原值(否则 pull 后未改动的文件会白白失效缓存)。"""
    client = _client()
    target = STATIC / "login.css"
    original = target.read_bytes()

    def fingerprint() -> str:
        match = re.search(r'login\.css\?v=(\w+)', client.get("/login").text)
        assert match
        return match.group(1)

    try:
        before = fingerprint()
        target.write_bytes(original + "\n/* fingerprint contract */\n".encode("utf-8"))
        assert fingerprint() != before, "改了文件但指纹没变,浏览器会继续用旧缓存"
        target.write_bytes(original)
        assert fingerprint() == before, "指纹跟着时间戳走了,应当只跟内容走"
    finally:
        target.write_bytes(original)


def test_cache_headers_let_html_refresh_while_assets_stay_immutable() -> None:
    client = _client()
    response = client.get("/login")
    # HTML 必须每次取新:它拿着旧指纹,后面整套机制都失效。
    assert response.headers.get("cache-control") == "no-cache"

    asset = ASSET_WITH_VERSION.search(response.text)
    assert asset
    stamped = client.get(f"{asset.group(1)}?v={asset.group(2)}")
    assert stamped.headers.get("cache-control") == "public, max-age=31536000, immutable"

    # 不带指纹的请求(手输地址、旧书签)不能被钉成永久缓存。
    assert client.get(asset.group(1)).headers.get("cache-control") is None


def test_favicon_redirect_is_fingerprinted() -> None:
    location = _client().get("/favicon.ico", follow_redirects=False).headers["location"]
    assert re.fullmatch(r"/static/favicon\.svg\?v=[0-9a-f]{10}", location), location


def test_missing_asset_degrades_to_plain_path() -> None:
    """资源缺失时原样返回路径,只留一个 404,不额外抛异常把整页打挂。"""
    assert app.asset_url("definitely-not-here.css") == "/static/definitely-not-here.css"


def test_detail_page_is_rendered_too() -> None:
    """详情页带路径参数,容易在改造中被漏掉。"""
    os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-fingerprint-"))
    html = _client().get("/tasks/whatever").text
    assert ASSET_WITH_VERSION.search(html), "详情页没有注入资源指纹"
