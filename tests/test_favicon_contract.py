from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"
FAVICON_HREF = "/static/favicon.svg"


def test_every_web_shell_declares_the_same_versioned_favicon() -> None:
    declaration = f'<link rel="icon" type="image/svg+xml" sizes="any" href="{FAVICON_HREF}">'
    for name in ("index.html", "login.html", "detail.html", "admin.html"):
        html = (STATIC / name).read_text(encoding="utf-8")
        assert declaration in html, f"{name} 没有声明统一站点图标"


def test_favicon_is_a_self_contained_square_svg_with_the_brand_mark() -> None:
    favicon = STATIC / "favicon.svg"
    root = ET.parse(favicon).getroot()
    assert root.attrib["viewBox"] == "0 0 64 64"
    assert root.tag.endswith("svg")
    assert len(list(root)) >= 2
    source = favicon.read_text(encoding="utf-8")
    assert "href=" not in source and "url(" not in source
    assert source.count('fill="#E9ECE8"') == 5
    assert "#E36F4F" in source


def test_page_and_extension_brand_assets_use_the_voice_trace_mark() -> None:
    manifest = __import__("json").loads((ROOT / "extension" / "manifest.json").read_text(encoding="utf-8"))
    extension_icon = (ROOT / "extension" / "icons" / "icon.svg").read_text(encoding="utf-8")
    assert "#E36F4F" in extension_icon and extension_icon.count('fill="#E9ECE8"') == 5
    for name in ("index.html", "login.html", "detail.html", "admin.html"):
        assert f'<img src="{FAVICON_HREF}" alt="">' in (STATIC / name).read_text(encoding="utf-8")
    assert manifest["icons"]["128"] == "icons/icon-128.png"
    assert manifest["action"]["default_icon"]["16"] == "icons/icon-16.png"
    for size in (16, 32, 48, 128):
        assert (ROOT / "extension" / "icons" / f"icon-{size}.png").is_file()


def test_legacy_favicon_request_is_public_and_redirects_to_the_canonical_asset() -> None:
    """未登录也要能拿到图标,且跟随内容指纹——不再硬编码版本号。

    这里断言真实响应而不是 application.py 里的字符串写法:指纹改造之后,
    重定向目标由 asset_url() 在运行时算出,源码里已经没有字面量可匹配。
    """
    from fastapi.testclient import TestClient

    from videotranscriber.web import application as app

    app_source = (ROOT / "videotranscriber/web/application.py").read_text(encoding="utf-8")
    static_source = (ROOT / "videotranscriber/web/static_site.py").read_text(encoding="utf-8")
    assert '"/favicon.ico"' in app_source.split("_AUTH_EXEMPT", 1)[1].split("}", 1)[0]
    assert '@router.get("/favicon.ico", include_in_schema=False)' in static_source

    response = TestClient(app.app).get("/favicon.ico", follow_redirects=False)
    assert response.status_code == 307
    # 没被鉴权中间件弹去 /login,说明这条路径确实是公开的。
    assert response.headers["location"].startswith(f"{FAVICON_HREF}?v="), response.headers["location"]
