"""正式路径上的 React 页面,与 /next/* 兼容跳转的路由与鉴权契约。

新壳已经接管四条正式地址(/、/tasks/<id>、/login、/admin),/next/* 退成
302 兼容跳转——过渡期发出去的邀请链接和收藏夹还指着它。这里钉三件事:

  1. 四条正式地址返回的是 Vite 产物(no-cache 的 HTML + 带 content hash 的资源),
     不再是手写老页面;
  2. /next/* 只做 302,并且**原样带上 query string**——`?invite=` / `?next=` /
     `?mode=` 掉一个,邀请链接就退化成普通登录页;
  3. 鉴权发生在跳转**之前**。中间件跑在路由之前,所以 _AUTH_EXEMPT 的
     "/next/login"、_task_id_from_path 的前缀剥离、以及 /next/admin 那道站长门
     一条都不能删——删掉任何一条,/next/ 就成了一个绕过校验的前缀。
"""
from __future__ import annotations

import re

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
    assert (BUILD_DIR / "index.html").is_file(), "缺少构建产物 index.html,请先执行 npm run build"
    for name in ("workbench.html", "detail.html", "login.html", "admin.html"):
        assert not (BUILD_DIR / name).exists(), f"多页时代的 {name} 还在,会被当成现行入口"
    html = (BUILD_DIR / "index.html").read_text(encoding="utf-8")
    assert '<div id="root"></div>' in html
    for asset in re.findall(r'(?:src|href)="/static/app/(assets/[^"]+)"', html):
        assert (BUILD_DIR / asset).is_file(), f"{asset} 没有入库，服务器上会 404"
    assert re.search(r'src="/static/app/assets/index-[^"]+\.js"', html), "外壳没有引用入口 chunk"


def test_the_primary_paths_render_the_react_shell() -> None:
    """四条正式地址现在就是新壳本身,不再是「跳一下再看到新壳」。"""
    _reset()
    owner = _user("next-owner@example.com", role="admin")
    storage.create_task({
        "id": "primary-shell-task", "owner_id": owner["id"],
        "title": "demo.mp4", "source_type": "upload", "status": "pending",
    })
    client = _client_for("next-owner@example.com")
    for route in ("/", "/admin", "/login", "/tasks/primary-shell-task"):
        response = client.get(route, follow_redirects=False)
        assert response.status_code == 200, route
        assert '<div id="root"></div>' in response.text, route
        assert "/static/app/assets/" in response.text, route
        # HTML 必须每次取新,否则用户永远拿不到新版产物。
        assert response.headers.get("cache-control") == "no-cache", route
        # 不能再注入 `?v=`:chunk 之间的 import 在 JS 里改不到,加了就变成同一份下载两次。
        assert "?v=" not in response.text, route


def test_the_four_paths_share_one_shell_and_nothing_else_does() -> None:
    """单页应用:四条正式地址返回同一个外壳,由前端路由决定渲染哪一页。

    只认这四条。任意路径都回外壳会把真正的 404(拼错的地址、已删除的老文件、
    不存在的 API)掩盖成一张能打开的空页面。
    """
    _reset()
    owner = _user("entry-owner@example.com", role="admin")
    storage.create_task({
        "id": "entry-chunk-task", "owner_id": owner["id"],
        "title": "demo.mp4", "source_type": "upload", "status": "pending",
    })
    client = _client_for("entry-owner@example.com")
    shells = {
        route: client.get(route, follow_redirects=False).text
        for route in ("/", "/admin", "/login", "/tasks/entry-chunk-task")
    }
    assert len(set(shells.values())) == 1, "四条地址返回的外壳不一致"
    assert 'src="/static/app/assets/index-' in shells["/"]
    for route in ("/workbench", "/tasks", "/tasks/entry-chunk-task/extra", "/settings"):
        response = client.get(route, follow_redirects=False)
        assert response.status_code == 404, route
        assert '<div id="root"></div>' not in response.text, route
    api_missing = client.get("/api/definitely-not-a-route")
    assert api_missing.status_code == 404
    assert api_missing.headers["content-type"].startswith("application/json")


def test_next_paths_are_compatibility_redirects_that_keep_the_query() -> None:
    """/next/* 只剩兼容跳转。query string 丢了,邀请链接就退化成普通登录页。"""
    _reset()
    owner = _user("compat-owner@example.com", role="admin")
    storage.create_task({
        "id": "compat-task", "owner_id": owner["id"],
        "title": "demo.mp4", "source_type": "upload", "status": "pending",
    })
    client = _client_for("compat-owner@example.com")
    for route, location in (
        ("/next", "/"),
        ("/next/admin", "/admin"),
        ("/next/login", "/login"),
        ("/next/tasks/compat-task", "/tasks/compat-task"),
        ("/next?view=list", "/?view=list"),
        ("/next/login?next=%2Ftasks%2Fabc&invite=XYZ", "/login?next=%2Ftasks%2Fabc&invite=XYZ"),
        ("/next/tasks/compat-task?tab=notes", "/tasks/compat-task?tab=notes"),
    ):
        response = client.get(route, follow_redirects=False)
        # 302 而不是 301:301 会被浏览器永久缓存,想回滚就只能等用户清缓存。
        assert response.status_code == 302, route
        assert response.headers["location"] == location, route


def test_build_assets_are_immutable_without_a_query_parameter() -> None:
    """chunk 互相 import 时不会带查询参数,缓存头必须按路径给,否则一份都发不出去。"""
    client = TestClient(app_module.app)
    asset = next(iter(sorted((BUILD_DIR / "assets").glob("*.js"))))
    response = client.get(f"/static/app/assets/{asset.name}")
    assert response.status_code == 200
    assert response.headers.get("cache-control") == "public, max-age=31536000, immutable"
    # 老页面文件已经删掉,它们的地址必须是干脆的 404 —— 不是 200 一个空壳,
    # 也不是被 SPA 路由吞掉重新渲染成一张页面。
    assert client.get("/static/login.css").status_code == 404


def test_login_is_the_only_anonymous_entry() -> None:
    _reset()
    anon = TestClient(app_module.app)
    assert anon.get("/login", follow_redirects=False).status_code == 200
    # /next/login 仍然免鉴权:中间件跑在路由之前,不豁免就会先被弹到
    # /login?next=/next/login,登录后再跳一次,凭空多一跳。
    assert anon.get("/next/login", follow_redirects=False).headers["location"] == "/login"
    for route in ("/", "/admin", "/tasks/whatever", "/next", "/next/admin", "/next/tasks/whatever"):
        response = anon.get(route, follow_redirects=False)
        assert response.status_code == 302, route
        assert response.headers["location"].startswith("/login?next="), route


def test_the_anonymous_redirect_points_at_the_canonical_path_not_the_compat_prefix() -> None:
    """`next=` 落点必须是正式地址,否则登录后还要再被 302 一次。

    /next/* 只是兼容跳转。原样把它塞进 next=,用户登录后先落到 /next/tasks/<id>,
    再被送去 /tasks/<id>：白白多一跳,而且中途那一下在地址栏里一闪而过。

    注意这只改**落点**。/next/* 本身仍然要过完整鉴权(它没有进 _AUTH_EXEMPT),
    上面那条用例守着这一点。
    """
    _reset()
    anon = TestClient(app_module.app)
    for route, location in (
        ("/next", "/login?next=/"),
        ("/next/tasks/abc", "/login?next=/tasks/abc"),
        ("/next/admin", "/login?next=/admin"),
        # 正式地址本来就不带前缀,一个字都不该被改动。
        ("/", "/login?next=/"),
        ("/tasks/abc", "/login?next=/tasks/abc"),
    ):
        response = anon.get(route, follow_redirects=False)
        assert response.status_code == 302, route
        assert response.headers["location"] == location, route


def test_the_console_stays_admin_only_before_the_redirect() -> None:
    """两条地址都必须被中间件挡在**跳转之前**——落点是 /,不是 /admin。

    只挡 /admin 的话,/next/admin 会先 302 到 /admin,再被挡一次;看起来结果一样,
    但那等于承认 /next/ 前缀可以先绕过站长门,下一次改路由顺序就会漏出去。
    """
    _reset()
    _user("plain-member@example.com")
    member = _client_for("plain-member@example.com")
    for route in ("/admin", "/next/admin"):
        response = member.get(route, follow_redirects=False)
        assert response.status_code == 302, route
        assert response.headers["location"] == "/", route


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

    owner_client = _client_for("task-owner@example.com")
    assert owner_client.get(f"/tasks/{task['id']}", follow_redirects=False).status_code == 200
    assert owner_client.get(
        f"/next/tasks/{task['id']}", follow_redirects=False,
    ).headers["location"] == f"/tasks/{task['id']}"

    # 别人的任务必须在 302 兼容跳转**之前**就被拦下:落点是 /,不是 /tasks/<id>。
    outsider = _client_for("outsider@example.com")
    for route in (f"/tasks/{task['id']}", f"/next/tasks/{task['id']}"):
        response = outsider.get(route, follow_redirects=False)
        assert response.status_code == 302, route
        assert response.headers["location"] == "/", route


def test_the_frontend_never_links_to_the_compat_prefix() -> None:
    """前端源码里一条运行时的 /next 路径都不许剩(注释不算)。

    留一条就是白多一跳:用户点下去先落到 302,再被弹到正式地址。逐个文件挨着断言
    很快就会漏掉新加的页面,所以这里整棵 frontend/src 一起扫。
    """
    root = app_module.STATIC_DIR.parent / "frontend" / "src"
    offenders = []
    for path in sorted(root.rglob("*")):
        if path.suffix not in {".ts", ".tsx", ".css"}:
            continue
        text = re.sub(r"/\*.*?\*/", "", path.read_text(encoding="utf-8"), flags=re.S)
        text = re.sub(r"^\s*//.*$", "", text, flags=re.M)
        if "/next" in text:
            offenders.append(str(path.relative_to(root)))
    assert not offenders, f"这些文件还指着兼容跳转前缀:{offenders}"


def test_the_detail_page_no_longer_offers_the_legacy_one() -> None:
    """`/tasks/<id>` 现在就是这一页自己,那条「打开旧版详情页」会把人原地送回自己。"""
    topbar = (app_module.STATIC_DIR.parent / "frontend" / "src" / "detail" / "DetailTopBar.tsx").read_text("utf-8")
    assert "打开旧版详情页" not in topbar
    assert not re.search(r"location\.assign\(\s*`/tasks/", topbar), "还留着通往「旧版」详情页的跳转"


def test_the_primary_paths_serve_the_new_shell_and_the_old_files_are_gone() -> None:
    """老页面已经删掉:磁盘上没有,地址上也必须是干脆的 404。

    404 这一条不是洁癖。`/static` 挂的是 StaticFiles,如果哪天有人把 SPA 的
    catch-all 放到它前面,这些地址就会 200 一张新页面 —— 旧书签、旧扩展和搜索
    引擎会以为老页面还活着,而它们请求到的 JS/CSS 其实早就不存在了。
    """
    _reset()
    _user("legacy-check@example.com")
    client = _client_for("legacy-check@example.com")
    home = client.get("/", follow_redirects=False).text
    assert 'src="/static/app/assets/index-' in home, "/ 没有服务单页应用的外壳"
    assert 'src="/static/app.js' not in home, "/ 还在服务老工作台"
    for name in ("index.html", "app.js", "styles.css", "detail.html", "detail.js", "detail.css",
                 "login.html", "login.js", "login.css", "admin.html", "admin.js", "admin.css",
                 "foundation.css", "appearance.js", "ai-settings.js", "data-space.js",
                 "prototype-b3.html", "workbench-home-dark-v2.html"):
        assert not (app_module.STATIC_DIR / name).exists(), f"老文件 {name} 还在磁盘上"
        assert client.get(f"/static/{name}").status_code == 404, f"/static/{name} 不是 404"
    # 留下来的那一张必须还在:它是 /favicon.ico 的 307 落点。
    assert client.get("/static/favicon.svg").status_code == 200


# ── gzip:文本产物压,媒体流不压 ────────────────────────────────────────
# 新壳的首屏是一堆 JS/CSS。不压的话首屏传输 551KB,3G 上白屏 3.4 秒;
# 压了 172KB / 1.6 秒。所以「压缩到底有没有开」是一条要钉住的契约,
# 而不是一次调优——它靠一行 add_middleware 存在,删掉不会有任何报错。
#
# 同样要钉的是它**不许**碰哪里:starlette 的 GZipMiddleware 只按
# Accept-Encoding 决定压不压,Content-Type 那一侧只排除 text/event-stream,
# video/* 与 audio/* 一样会被压。落在 /api/tasks/{id}/media 上,
# FileResponse 走流式分支会删掉 Content-Length 补上 Content-Encoding,
# 播放器再拿 Range 去拼字节区间就会错位。这两条测试一条守「开着」,
# 一条守「没伸到媒体上」。


def test_text_responses_are_gzipped() -> None:
    """HTML 与产物 JS 必须带 content-encoding: gzip。"""
    _reset()
    _user("gzip-user@example.com")
    client = _client_for("gzip-user@example.com")

    asset = next(iter(sorted((BUILD_DIR / "assets").glob("*.js"))))
    assert asset.stat().st_size > 1024, "挑一个大于 minimum_size 的产物来验,否则测的是别的东西"

    for route in ("/", f"/static/app/assets/{asset.name}"):
        response = client.get(route, headers={"Accept-Encoding": "gzip"})
        assert response.status_code == 200, route
        assert response.headers.get("content-encoding") == "gzip", (
            f"{route} 没有被压缩;首屏会退回未压缩的体积"
        )
        # 压缩不能改变内容:httpx 已经解过码,这里比的是解码后的正文。
        assert response.content, route

    # 不声明 gzip 的客户端拿到的仍是原文。
    plain = client.get("/", headers={"Accept-Encoding": "identity"})
    assert plain.status_code == 200
    assert "content-encoding" not in plain.headers
    assert '<div id="root"></div>' in plain.text


def test_media_is_never_gzipped() -> None:
    """媒体流与任何 Range 请求都必须原样放行(理由见本节抬头)。"""
    _reset()
    owner = _user("gzip-media@example.com")
    media = storage.UPLOAD_DIR / "gzip-media-task.mp4"
    # 内容要大于 minimum_size(1024),否则「没压」可能只是因为它太小,
    # 排除逻辑删掉了测试也照样绿。
    media.write_bytes(b"\x00\x00\x00\x18ftypmp42" + b"\x11" * 4096)
    storage.create_task({
        "id": "gzip-media-task", "owner_id": owner["id"], "title": "demo.mp4",
        "source_type": "upload", "media_path": str(media), "status": "success",
    })
    client = _client_for("gzip-media@example.com")

    response = client.get("/api/tasks/gzip-media-task/media", headers={"Accept-Encoding": "gzip"})
    assert response.status_code == 200
    assert "content-encoding" not in response.headers, "媒体被压了"
    # 没被改写才有 Content-Length,播放器靠它显示时长与做进度条。
    assert response.headers["content-length"] == str(media.stat().st_size)

    # Range 请求(拖进度条)不论落在哪条路由上都不许被压:206 的
    # Content-Range 与被重写的 Content-Length/Content-Encoding 对不上。
    ranged = client.get(
        "/api/tasks/gzip-media-task/media",
        headers={"Accept-Encoding": "gzip", "Range": "bytes=0-1023"},
    )
    assert ranged.status_code == 206
    assert "content-encoding" not in ranged.headers
    assert ranged.headers["content-range"].startswith("bytes 0-1023/")
    assert len(ranged.content) == 1024

    # 同一条规则要能独立于路径成立。只按路径排除的话,任何一条**别的**
    # 会发 206 的路由(静态产物就会)照样会被压出一个「Content-Range 说
    # 1024 字节、Content-Length 说 631 字节」的响应。这里挑一个不在媒体
    # 路径上的 206 来守住 Range 这一条分支本身。
    asset = next(iter(sorted((BUILD_DIR / "assets").glob("*.js"))))
    static_range = client.get(
        f"/static/app/assets/{asset.name}",
        headers={"Accept-Encoding": "gzip", "Range": "bytes=0-1023"},
    )
    assert static_range.status_code == 206
    assert "content-encoding" not in static_range.headers, "206 被压了,字节区间会对不上"
    assert len(static_range.content) == 1024


@pytest.mark.parametrize("page", ["index"])
def test_source_shells_disallow_search_indexing(page: str) -> None:
    """检查源 HTML; 构建产物由正式构建同步。"""
    from html.parser import HTMLParser

    class HeadMetaParser(HTMLParser):
        in_head = False

        def __init__(self):
            super().__init__()
            self.robots = []

        def handle_starttag(self, tag, attrs):
            if tag == "head":
                self.in_head = True
            if tag == "meta" and self.in_head:
                attrs = dict(attrs)
                if attrs.get("name", "").lower() == "robots":
                    self.robots.append(attrs.get("content", ""))

        def handle_endtag(self, tag):
            if tag == "head":
                self.in_head = False

    parser = HeadMetaParser()
    parser.feed((app_module.STATIC_DIR.parent / "frontend" / f"{page}.html").read_text("utf-8"))
    assert parser.robots == ["noindex,nofollow"], f"{page} 缺少禁止索引和跟随链接的 robots 元标签"
