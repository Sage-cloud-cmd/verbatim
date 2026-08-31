"""Static page routes, asset fingerprinting, and static file mounting."""

from __future__ import annotations

import hashlib
import re
from functools import lru_cache

from fastapi import APIRouter, FastAPI, Response
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from videotranscriber.infrastructure.runtime import ROOT


STATIC_DIR = ROOT / "static"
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


def render_page(name: str) -> HTMLResponse:
    """Render an HTML shell with current asset fingerprints and no HTML caching."""
    html = _ASSET_REF.sub(_stamp_asset, (STATIC_DIR / name).read_text("utf-8"))
    return HTMLResponse(html, headers={"Cache-Control": "no-cache"})


class _FingerprintedStatic(StaticFiles):
    """Cache fingerprinted assets permanently while preserving default caching otherwise."""

    def file_response(self, full_path, stat_result, scope, status_code: int = 200) -> Response:
        response = super().file_response(full_path, stat_result, scope, status_code)
        if b"v=" in scope.get("query_string", b""):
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


def mount_static(app: FastAPI) -> None:
    """Mount static files after API and page routes have been registered."""
    app.mount("/static", _FingerprintedStatic(directory=STATIC_DIR), name="static")
