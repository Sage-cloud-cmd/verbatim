"""Static page routes, asset fingerprinting, and static file mounting."""

from __future__ import annotations

import hashlib
import re
from functools import lru_cache
from pathlib import Path

from fastapi import APIRouter, FastAPI, Response
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from videotranscriber.infrastructure.runtime import ROOT


STATIC_DIR = ROOT / "static"
# Vite 产物目录。文件名自带 content hash,缓存策略与手写老资源不同,见下方两处说明。
BUILD_DIR = STATIC_DIR / "app"
BUILD_ASSETS_DIR = BUILD_DIR / "assets"
router = APIRouter()


# HTML 里不再手写版本号，服务端会根据文件内容自动注入资源指纹。
_ASSET_REF = re.compile(
    r'(?P<attr>href|src)="(?P<path>/static/[A-Za-z0-9_\-./]+?)(?:\?v=[^"]*)?"'
)


@lru_cache(maxsize=512)
def _asset_fingerprint(rel_path: str, mtime_ns: int) -> str:
    """Return a stable content fingerprint; mtime is only used as the cache key."""
    return hashlib.md5((STATIC_DIR / rel_path).read_bytes()).hexdigest()[:10]


def asset_url(rel_path: str) -> str:
    """Build a fingerprinted static URL, falling back to the original URL if missing."""
    try:
        target = STATIC_DIR / rel_path
        fingerprint = _asset_fingerprint(rel_path, target.stat().st_mtime_ns)
    except OSError:
        return f"/static/{rel_path}"
    return f"/static/{rel_path}?v={fingerprint}"


def _stamp_asset(match: re.Match[str]) -> str:
    path = match.group("path")
    return f'{match.group("attr")}="{asset_url(path[len("/static/"):])}"'


def render_page(name: str, *, fingerprint: bool = True) -> HTMLResponse:
    """Render an HTML shell with no HTML caching; optionally stamp asset fingerprints.

    ``fingerprint`` 只对手写的老页面有意义——它们引用固定文件名,只能靠 `?v=` 失效缓存。
    对 Vite 产物必须关掉:chunk 之间的 import 路径写在 JS 里,服务端改不到,于是同一个
    chunk 会被下载两次(HTML 里的 preload 带 `?v=`、真正的 import 不带),既浪费带宽
    又让其中一份拿不到缓存头。产物文件名本身就是 content hash,不需要再加参数。
    """
    html = (STATIC_DIR / name).read_text("utf-8")
    if fingerprint:
        html = _ASSET_REF.sub(_stamp_asset, html)
    return HTMLResponse(html, headers={"Cache-Control": "no-cache"})


def _is_content_hashed_build_asset(full_path) -> bool:
    """Vite 产物 assets/ 下的文件名自带 content hash,内容一变文件名就变。

    这类文件必须按路径判定而不是按 `?v=` 判定:它们主要由别的 chunk import 进来,
    请求上根本不会带查询参数,靠 `?v=` 就会一个缓存头都发不出去。
    """
    try:
        return Path(full_path).parent == BUILD_ASSETS_DIR
    except TypeError:
        return False


class _FingerprintedStatic(StaticFiles):
    """Cache fingerprinted assets permanently while preserving default caching otherwise."""

    def file_response(self, full_path, stat_result, scope, status_code: int = 200) -> Response:
        response = super().file_response(full_path, stat_result, scope, status_code)
        if b"v=" in scope.get("query_string", b"") or _is_content_hashed_build_asset(full_path):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


@router.get("/login")
def login_page() -> HTMLResponse:
    return render_page("login.html")


@router.get("/favicon.ico", include_in_schema=False)
def legacy_favicon() -> RedirectResponse:
    """Keep older browsers and crawlers on the same versioned brand icon."""
    return RedirectResponse(asset_url("favicon.svg"), status_code=307)


@router.get("/admin")
def admin_page() -> HTMLResponse:
    """Return the owner console shell; authorization remains in the app middleware."""
    return render_page("admin.html")


@router.get("/tasks/{task_id}")
def detail_page(task_id: str) -> HTMLResponse:
    return render_page("detail.html")


@router.get("/")
def index() -> HTMLResponse:
    return render_page("index.html")


# ── /next:React 重构版页面 ──────────────────────────────────────────────
# 过渡期新旧并存:上面 4 条老路由一行不动,新壳统一挂在 /next 前缀下。
# 产物由 Vite 生成在 static/app/,文件名自带 content hash,因此关掉 `?v=` 注入
# (理由见 render_page 的 fingerprint 参数),HTML 仍旧是 no-cache,
# 带 hash 的 JS/CSS 由 _FingerprintedStatic 按路径判定为永久缓存。
# 鉴权不在这里做:和老页面一样,由 application.py 的中间件统一判定。


@router.get("/next/login")
def next_login_page() -> HTMLResponse:
    return render_page("app/login.html", fingerprint=False)


@router.get("/next/admin")
def next_admin_page() -> HTMLResponse:
    """新版站长控制台外壳;权限判定同样留在应用中间件里。"""
    return render_page("app/admin.html", fingerprint=False)


@router.get("/next/tasks/{task_id}")
def next_detail_page(task_id: str) -> HTMLResponse:
    return render_page("app/detail.html", fingerprint=False)


@router.get("/next")
def next_index() -> HTMLResponse:
    return render_page("app/workbench.html", fingerprint=False)


def mount_static(app: FastAPI) -> None:
    """Mount static files after API and page routes have been registered."""
    app.mount("/static", _FingerprintedStatic(directory=STATIC_DIR), name="static")
