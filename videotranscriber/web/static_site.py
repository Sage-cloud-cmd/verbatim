"""Static page routes, asset fingerprinting, and static file mounting."""

from __future__ import annotations

import hashlib
import re
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, FastAPI, Request, Response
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


# ── 正式路径:单页应用的外壳 ─────────────────────────────────────────────
# 前端是单页应用(SPA),四条正式地址返回同一个 static/app/index.html,
# 进来之后由前端路由(frontend/src/app/router.tsx)决定渲染哪一页。
# 只认这四条,不做「任意路径都回外壳」的兜底:未知地址照旧 404,不会被空壳掩盖。
# 产物文件名自带 content hash,因此关掉 `?v=` 注入(理由见 render_page 的
# fingerprint 参数),HTML 仍旧是 no-cache,带 hash 的 JS/CSS 永久缓存。
# 鉴权不在这里做:直接打开或刷新时由 application.py 的中间件统一判定;
# 站内切换不经过服务端,由前端路由补上同样的站长门,数据接口仍由服务端把关。
#
# 地址保持不变是硬约束:Chrome 扩展与已发布的 `detail_url` 字段都写死了
# `/tasks/{id}`,所以是新页面搬到老地址,不是把用户迁到新地址。


SPA_SHELL = "app/index.html"


def spa_shell() -> HTMLResponse:
    return render_page(SPA_SHELL, fingerprint=False)


@router.get("/login")
def login_page() -> HTMLResponse:
    return spa_shell()


@router.get("/favicon.ico", include_in_schema=False)
def legacy_favicon() -> RedirectResponse:
    """Keep older browsers and crawlers on the same versioned brand icon."""
    return RedirectResponse(asset_url("favicon.svg"), status_code=307)


@router.get("/admin")
def admin_page() -> HTMLResponse:
    """Return the owner console shell; authorization remains in the app middleware."""
    return spa_shell()


@router.get("/tasks/{task_id}")
def detail_page(task_id: str) -> HTMLResponse:
    return spa_shell()


@router.get("/")
def index() -> HTMLResponse:
    return spa_shell()


# 发给别人的安装入口。它**不是**一个独立页面：安装说明和下载按钮都在工作台的
# 「浏览器扩展」弹窗里，这条路由只负责把人送到那儿并让弹窗自动打开。
#
# 不做成独立页面是因为装完扩展的下一步就是回工作台配对——独立页面会让用户
# 多走一次跳转，而且同一份安装步骤要维护两遍。
#
# 也不进 _AUTH_EXEMPT：未登录访问会被中间件带去 /login?next=/extension，
# 登录后自动回到这里。朋友拿到链接后注册、登录、下载是一条直路。
@router.get("/extension", include_in_schema=False)
def extension_page() -> RedirectResponse:
    return RedirectResponse("/?dialog=extension", status_code=302)


# ── /next/*:过渡期兼容跳转 ─────────────────────────────────────────────
# 重构期间新壳挂在 /next 前缀下,已经有人把 /next/admin、带邀请码的
# /next/login?invite=<码> 收藏或发出去了。这四条只做 302 兼容跳转:
#   * 302 而不是 301——301 会被浏览器永久缓存,想回滚就只能等用户清缓存;
#   * query string 原样带过去——`?next=` / `?invite=` / `?mode=` 丢了,
#     邀请链接就退化成一个普通登录页,登录后的回跳目标也没了。
# 注意鉴权仍在跳转之前发生(中间件跑在路由之前),见 application.py 里
# _AUTH_EXEMPT、_task_id_from_path 与 /next/admin 那道站长门。


def _redirect_keeping_query(request: Request, target: str) -> RedirectResponse:
    query = request.url.query
    return RedirectResponse(f"{target}?{query}" if query else target, status_code=302)


@router.get("/next/login", include_in_schema=False)
def next_login_page(request: Request) -> RedirectResponse:
    return _redirect_keeping_query(request, "/login")


@router.get("/next/admin", include_in_schema=False)
def next_admin_page(request: Request) -> RedirectResponse:
    return _redirect_keeping_query(request, "/admin")


@router.get("/next/tasks/{task_id}", include_in_schema=False)
def next_detail_page(request: Request, task_id: str) -> RedirectResponse:
    return _redirect_keeping_query(request, f"/tasks/{quote(task_id, safe='')}")


@router.get("/next", include_in_schema=False)
def next_index(request: Request) -> RedirectResponse:
    return _redirect_keeping_query(request, "/")


def mount_static(app: FastAPI) -> None:
    """Mount static files after API and page routes have been registered."""
    app.mount("/static", _FingerprintedStatic(directory=STATIC_DIR), name="static")
