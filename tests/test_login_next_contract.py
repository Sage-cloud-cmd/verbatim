"""/login（React 重构版登录页）的契约测试。

登录页与其它页面有一个区别：它**匿名可达**，而且它处理的是口令。所以这里钉的
不只是「视觉语言别跑偏」，还有几条安全边界：

  1. 口令不进日志、不进存储、不进 URL —— auth/ 与 api/auth.ts 里不许出现
     console.*、localStorage / sessionStorage / document.cookie
  2. `?next=` 只有**一份**消毒实现（authState.ts 的 sanitizeNext），页面组件
     不许自己再写一条正则 —— 两份规则必然漂移，而漂移的结果是开放重定向
  3. 登录相关请求全部 silent401：`api()` 默认在 401 时跳登录页，在登录页上
     那等于「密码打错一次就把自己刷新掉」，服务端唯一那句可操作的提示会消失
  4. 提交只走 useAsyncAction（连点只发一个请求），反馈只有内联那一行，
     没有原生弹窗
  5. 字号只从 6 级字阶取、命中区 ≥24px 且有 pointer:coarse 的放大分支、
     没有靠 hover 才显形的东西
  6. 新页面接管的是 `/login` 这条路由：匿名访问受保护页面时，服务端中间件
     的重定向落点就是它
"""
from __future__ import annotations

import re
from pathlib import Path

from videotranscriber.services import abuse

ROOT = Path(__file__).resolve().parents[1]
AUTH_SRC = ROOT / "frontend" / "src" / "auth"
AUTH_STATE = AUTH_SRC / "authState.ts"
LOGIN_PAGE = AUTH_SRC / "LoginPage.tsx"
LOGIN_CSS = AUTH_SRC / "login.module.css"
API_AUTH = ROOT / "frontend" / "src" / "api" / "auth.ts"
CLIENT = ROOT / "frontend" / "src" / "api" / "client.ts"
ENTRY = ROOT / "frontend" / "src" / "pages" / "login.tsx"
BUILD_DIR = ROOT / "static" / "app"


def _code(path: Path) -> str:
    """去掉注释，只留真正生效的代码。

    注释里为了说明「老代码干了什么」会原样写出 localStorage、window.confirm
    这类字样，那不是回归。
    """
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"^\s*//.*$", "", text, flags=re.M)


def _sources() -> list[Path]:
    files = sorted(p for p in AUTH_SRC.rglob("*") if p.suffix in {".ts", ".tsx"})
    assert files, "frontend/src/auth 下一个源文件都没有，先确认目录是不是搬走了"
    return files


def _css() -> str:
    return re.sub(r"/\*.*?\*/", "", LOGIN_CSS.read_text(encoding="utf-8"), flags=re.S)


# ── 1. 口令边界 ─────────────────────────────────────────────────────────


def test_passwords_never_reach_a_log_or_any_storage() -> None:
    """口令只作为请求体发出去，别的地方一处都不许留。

    console.log 在开发时最容易被顺手加在提交处理器里（那里正好有明文口令），
    而它会一路留到生产：用户的密码会出现在任何人都能打开的开发者工具里。
    """
    for path in [*_sources(), API_AUTH]:
        code = _code(path)
        assert "console." not in code, f"{path.name} 出现了 console.*"
        for forbidden in ("localStorage", "sessionStorage", "document.cookie", "indexedDB"):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"


def test_the_page_keeps_no_state_across_reloads() -> None:
    """主题偏好之外，这一页不许写任何浏览器存储。

    主题是 mount.tsx 在渲染前统一处理的（vt-theme），登录页自己一个键都不写。
    """
    code = "\n".join(_code(path) for path in _sources())
    assert "vt-theme" not in code
    assert "vt-appearance" not in code


def test_credentials_never_go_into_a_url() -> None:
    """口令、邮箱都不许拼进地址栏——那会进浏览器历史、进代理日志。"""
    api = _code(API_AUTH)
    # 唯一被拼进 URL 的是邀请码（GET /api/invite/<code>，服务端就是这么定义的），
    # 而且必须转义。
    encoded = re.findall(r"encodeURIComponent\((\w+)\)", api)
    assert encoded == ["code"], encoded
    for forbidden in ("password", "email"):
        assert f"${{{forbidden}}}" not in api, f"{forbidden} 被拼进了 URL"


# ── 2. next 的消毒只有一份 ──────────────────────────────────────────────


def test_the_next_sanitizer_is_the_one_exported_from_auth_state() -> None:
    """页面组件不许自己再写一条 next 的判定。"""
    assert "export function sanitizeNext" in AUTH_STATE.read_text(encoding="utf-8")
    page = _code(LOGIN_PAGE)
    # 组件只从 authState 拿已经消毒过的结果，自己不碰原始参数。
    assert "readAuthQuery" in page
    assert "URLSearchParams" not in page, "组件自己解析了查询串，消毒会绕过去"
    assert "location.search" not in page.replace("window.location.search", ""), page
    assert re.search(r"/\^\\/", page) is None, "组件里出现了自己的 next 正则"


def test_the_sanitizer_rejects_every_shape_of_off_site_target() -> None:
    """判据本身在这里再钉一遍：单测跑的是 TS，这里跑的是「文本还在不在」。"""
    source = AUTH_STATE.read_text(encoding="utf-8")
    body = source[source.index("export function sanitizeNext") :]
    body = body[: body.index("\n}")]
    for guard in (
        'raw.startsWith("//")',  # 协议相对
        '!raw.startsWith("/")',  # 绝对地址 / 裸主机名
        'raw.includes("\\\\")',  # 反斜杠会被规范化成斜杠
        "\\u0000-\\u0020\\u007f",  # 控制字符会在导航前被剔掉
    ):
        assert guard in body, f"消毒少了一条：{guard}"
    # 新壳已经接管 `/`，默认去处跟着回到站点根路径；写成 `/next` 会把人送进
    # 一条只做 302 的兼容跳转，白白多一跳。
    assert 'DEFAULT_NEXT = "/"' in source, "默认去处必须是工作台所在的站点根路径"


def test_navigation_only_ever_uses_the_sanitized_value() -> None:
    """跳转只准用消毒过的落点或写死的常量，不许出现第三个来源。

    `landing` 不是第三个来源：它是 `loginLanding(query.next, role)` 的结果，
    输入仍然只有 query.next（见下面那条测试）。
    """
    page = _code(LOGIN_PAGE)
    targets = re.findall(r"location\.assign\(([^)]+)\)", page)
    assert targets, "登录成功之后一次跳转都没有？"
    for target in targets:
        assert target in {"landing", "DEFAULT_NEXT", '"/login"'}, target
    assert page.count("const landing = loginLanding(query.next,") == 2, (
        "landing 必须只从 loginLanding(query.next, …) 来"
    )


def test_a_member_is_never_sent_to_the_admin_console() -> None:
    """会员带着 `?next=/admin` 登录时，落点在前端就定死，不去撞那道门。

    老行为是先跳 `/admin`、被中间件 302 回 `/`：用户看见的是「进后台失败了
    一下」，而这一跳完全可以省——登录响应里就带着角色（服务端返回的是
    `/api/me` 的同一份 `_public_user`）。
    """
    state = AUTH_STATE.read_text(encoding="utf-8")
    assert "export function loginLanding" in state
    body = state[state.index("export function loginLanding") :]
    body = body[: body.index("\n}")]
    assert 'role !== "admin"' in body, "落点判定里没有看角色"
    assert "isAdminOnlyPath(next)" in body
    assert "DEFAULT_NEXT" in body, "非站长的落点必须回到工作台"
    # 角色未知时不许降级：那时前端并不比服务端知道得多。
    assert "if (role &&" in body, "role 为 null 时也降级了，站长会被送错地方"

    # 名单里必须有正式地址；兼容跳转前缀**不**在里面，也不该在里面：
    # 服务端写 next= 之前先过 _canonical_next 把前缀摘掉，而 frontend/src 里
    # 一条 /next 字面量都不许留（tests/test_next_shell_routes.py 会扫）。
    admin_only = re.search(r"ADMIN_ONLY_PATHS = new Set\(\[([^\]]*)\]\)", state)
    assert admin_only, "找不到站长专属路径名单"
    assert '"/admin"' in admin_only.group(1)
    app = (ROOT / "videotranscriber" / "web" / "application.py").read_text(encoding="utf-8")
    assert 'if path in {"/admin", "/next/admin"} and user["role"] != "admin"' in app, (
        "服务端那道门变了，前端名单要跟着改"
    )
    assert "def _canonical_next(path: str) -> str:" in app, (
        "next= 不再规范化的话，兼容前缀会漏进来，前端名单就得跟着补"
    )

    # 角色取自登录响应本身，不再额外问一趟 /api/me。
    page = _code(LOGIN_PAGE)
    assert "loginLanding(query.next, result.user?.role ?? null)" in page
    assert "fetchMe" not in page, "为了拿角色又加了一次往返"


# ── 3. 401 与限流 ───────────────────────────────────────────────────────


def test_every_auth_request_is_silent_on_401() -> None:
    """登录页上的 401 跳登录页 = 自己把自己刷掉，错误提示一并消失。"""
    api = _code(API_AUTH)
    calls = re.findall(r"api<[^>]*>\(", api)
    assert len(calls) == 4, f"契约层的端点数变了（{len(calls)}），先确认是有意的"
    assert api.count("silent401: true") == 4, "四条端点都必须 silent401"


def test_the_401_message_comes_from_the_server_not_from_the_page() -> None:
    """服务端对「密码错 / 待审核 / 已拒绝 / 已停用」故意用同一句话。

    前端只要把它写死一次，就等于把这四种情况的措辞控制权从后端拿走了：
    后端哪天区分了，页面还在说旧的那句。
    """
    server = (ROOT / "videotranscriber" / "api" / "routes" / "auth.py").read_text(encoding="utf-8")
    sentence = "邮箱或密码不正确，或账号尚未获准使用"
    assert sentence in server, "服务端那句话改了，先确认这是有意的"
    for path in [*_sources(), API_AUTH]:
        assert sentence not in _code(path), f"{path.name} 把服务端文案写死了"

    # 而 client.ts 必须真的把 401 的 detail 读出来——它原来固定抛「需要登录」，
    # 那样这句话永远到不了页面。
    client = _code(CLIENT)
    block = client[client.index("if (response.status === 401)") :]
    block = block[: block.index("\n  }")]
    assert "readDetail(response" in block, "401 的 detail 被丢掉了"


def test_a_429_disables_the_button_instead_of_only_printing_a_line() -> None:
    """老页面只把限流文案打出来，用户会继续点，把窗口一直续上。"""
    page = _code(LOGIN_PAGE)
    assert "status === 429" in page
    assert "disabled={cooldownLeft > 0}" in page
    # 冷却时长与文案是**状态机**的一部分，只能定义在 authState 里（那里能单测），
    # 页面自己不许再写一个数。
    assert re.search(r"RATE_LIMIT_\w+ = ", page) is None, "页面又自己定义了一份限流常量"
    # 对空白不敏感:这条钉的是「429 喂进了状态机」,不是它排成几行。
    flat = re.sub(r"\s+", " ", page)
    assert re.search(r'reduceRateLimit\(\s*rateLimit,\s*\{\s*type: "limited"', flat), (
        "429 没有喂给限流状态机"
    )
    # 服务端会发 Retry-After(见 services/abuse.py 与 api/client.ts 的 retryAfterMs)。
    # 退回写死 null,倒计时就又变成一个猜出来的秒数。
    assert "error.retryAfterMs" in flat, "429 的等待时长没有取服务端给的 Retry-After"


def test_a_second_429_stops_promising_a_countdown_the_server_will_not_honour() -> None:
    """第一次 10 秒是个停顿；第二次还说 10 秒就是在骗人。

    服务端的窗口是 8 次 / 300 秒（web/application.py 的 `_limited`）。倒数完
    再点仍然 429，界面等于反复承诺一个兑现不了的时刻。所以从第二次起：
    冷却拉长，文案改成不带秒数的那一句。
    """
    state = AUTH_STATE.read_text(encoding="utf-8")
    assert "RATE_LIMIT_COOLDOWN_MS = 10_000" in state, "第一次的行为不该变"
    assert "RATE_LIMIT_REPEAT_COOLDOWN_MS = 60_000" in state

    repeat = re.search(r'RATE_LIMIT_REPEAT_TEXT = "([^"]+)"', state)
    assert repeat, "找不到升级后的文案"
    assert not re.search(r"\d", repeat.group(1)), (
        f"升级后的文案又承诺了一个具体秒数：{repeat.group(1)}"
    )

    reducer = state[state.index("export function reduceRateLimit") :]
    reducer = reducer[: reducer.index("\n}")]
    assert "strikes >= 2" in reducer, "第二次没有升级冷却"
    assert "RATE_LIMIT_MAX_COOLDOWN_MS" in reducer, "服务端给的等待时长没有封顶"

    text = state[state.index("export function rateLimitText") :]
    text = text[: text.index("\n}")]
    assert "strikes >= 2" in text, "第二次没有换文案"

    # 服务端的窗口确实比 10 秒长得多——这条测试的前提。断言行为而不是源码字面量:
    # 换一种写法不该变红,真把窗口改短了必须变红。
    assert abuse.LOGIN_PER_IP.window > 60, (
        f"登录限流窗口只有 {abuse.LOGIN_PER_IP.window} 秒,10 秒冷却反而成了合理承诺,"
        "这条测试的前提不再成立"
    )


def test_the_error_line_never_pushes_the_submit_button_out_from_under_the_finger() -> None:
    """报错行必须排在提交按钮**之后**。

    它原来在按钮上方，一出现就把按钮往下推 32px（1280 宽实测，文案换行更多），
    手指停在原处再按一次，按到的是这条刚长出来的错误行。
    """
    page = _code(LOGIN_PAGE)
    submit = page.index('type="submit"')
    message = page.index("className={styles.message}")
    assert message > submit, "报错行又跑到提交按钮上方去了"
    # 位置变了，播报不能变：错误仍然要打断读屏。
    assert 'role={message.kind === "error" ? "alert" : "status"}' in page

    # 另一半：卡片必须**贴着上方**。只把报错行挪到按钮下面还不够——一张垂直
    # 居中的卡片长高 72px（报错行 56 + 一格间距 16）就会整张往上飘 36px，
    # 按钮照样从手指底下跑掉，只是方向反了。
    css = _css()
    block = re.search(r"\.page\s*\{([^}]*)\}", css)
    assert block, "找不到 .page"
    body = block.group(1)
    assert "place-items: start center" in body, (
        "卡片又做垂直居中了：报错行一出现整张卡会重新居中，按钮还是会移位"
    )
    assert re.search(r"place-items:\s*center", body) is None
    assert re.search(r"align-items:\s*center", body) is None


def test_a_401_says_what_to_do_next_without_leaking_which_case_it_is() -> None:
    """待审核 / 已停用 / 已拒绝的人用**对的**密码也只拿到那一句裁决。

    服务端故意不区分这四种情况（这条边界不动），但只回那一句，后三种人会
    一直重打密码。所以补一句对四种情况都成立、也不泄露状态的引导。
    """
    state = AUTH_STATE.read_text(encoding="utf-8")
    help_text = re.search(r'ACCOUNT_HELP_TEXT = "([^"]+)"', state)
    assert help_text, "找不到那句引导"
    text = help_text.group(1)
    assert "联系站长" in text, "引导必须给出一个真的出口"
    assert "可能" in text, "写成断言就等于把服务端捂住的状态说出去了"

    hint = state[state.index("export function loginErrorHint") :]
    hint = hint[: hint.index("\n}")]
    assert 'mode === "login"' in hint, "注册 / 改密的报错不该跟这句"
    assert "status === 401" in hint, "429 与 400 不该跟这句"

    page = _code(LOGIN_PAGE)
    assert "loginErrorHint(mode, status)" in page
    assert "styles.messageHint" in page, "引导没有被渲染出来"
    assert ".messageHint" in _css(), "引导行没有自己的样式"


# ── 4. 提交路径 ─────────────────────────────────────────────────────────


def test_submit_goes_through_use_async_action() -> None:
    """连点 5 次只能发 1 个请求。老页面靠 submit.disabled，同一帧内挡不住。"""
    page = _code(LOGIN_PAGE)
    assert "useAsyncAction" in page
    assert "submit.run()" in page, "提交必须经过 useAsyncAction 的互斥闸"
    # 直接调 login()/register()/changePassword() 的地方只能在那个 action 体内，
    # 所以整份文件里 await 的次数必须与端点数一致，且没有别的调用点。
    for name in ("login(", "register(", "changePassword(", "endSession("):
        assert page.count(f"await {name}") == 1, f"{name} 被调用了不止一处"


def test_no_bare_fetch_anywhere_in_the_login_page() -> None:
    """所有请求走 api/auth.ts → api/client.ts 这一条路。"""
    for path in _sources():
        code = _code(path)
        assert "fetch(" not in code, f"{path.name} 绕过了契约层"
        assert "XMLHttpRequest" not in code, path.name


def test_native_validation_is_asked_for_explicitly() -> None:
    """表单挂了 noValidate，那就必须自己问一次 reportValidity()，否则空表单也能提交。"""
    page = _code(LOGIN_PAGE)
    assert "noValidate" in page
    assert "form.reportValidity()" in page


def test_password_length_constraints_match_the_server() -> None:
    """DOM 上的 minlength/maxlength 与服务端的 10–200 必须是同一条规则。"""
    server = (ROOT / "videotranscriber" / "services" / "authentication.py").read_text(
        encoding="utf-8"
    )
    assert "len(password) < 10 or len(password) > 200" in server, "服务端的口令长度规则变了"
    page = _code(LOGIN_PAGE)
    assert page.count("minLength={10}") == 3, "三个口令输入框都要带 minlength"
    assert page.count("maxLength={200}") == 3, "三个口令输入框都要带 maxlength"
    # 邀请码不共用这条上限：它有自己的长度（服务端发的是 token_urlsafe(12)）。
    assert "maxLength={64}" in page
    # 邮箱上限 254 来自 domain/email.py 的 MAX_EMAIL_LENGTH。
    email_domain = (ROOT / "videotranscriber" / "domain" / "email.py").read_text(encoding="utf-8")
    assert "MAX_EMAIL_LENGTH = 254" in email_domain
    assert "maxLength={254}" in page


def test_no_native_dialogs() -> None:
    """反馈只有内联那一行。"""
    for path in _sources():
        code = _code(path)
        for forbidden in ("window.confirm", "window.prompt", "window.alert"):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"


def test_the_invite_preview_never_blocks_the_submit() -> None:
    """预览端点限流 10 次 /300 秒；用它当准入判定会在限流后堵死注册。"""
    state = AUTH_STATE.read_text(encoding="utf-8")
    assert "export function inviteBlocksSubmit(): false" in state
    page = _code(LOGIN_PAGE)
    assert "preview.state" not in page.split("disabled={cooldownLeft > 0}")[0].split(
        "<Button"
    )[-1], "提交按钮的禁用条件里混进了预览状态"
    # 网络失败必须是自己的一态，不能被当成「无效」。
    assert '"unknown"' in state and 'type: "failed"' in state


# ── 5. 视觉语言 ─────────────────────────────────────────────────────────


def test_font_sizes_come_only_from_the_token_scale() -> None:
    css = _css()
    declared = re.findall(r"font-size:\s*([^;]+);", css)
    assert declared, "login.module.css 里一个 font-size 都没有，先确认文件是不是空了"
    allowed = {
        "var(--fs-display)",
        "var(--fs-title)",
        "var(--fs-subject)",
        "var(--fs-body)",
        "var(--fs-support)",
        "var(--fs-meta)",
    }
    for value in declared:
        assert value.strip() in allowed, f"字号必须取自 token 字阶，出现了 {value.strip()}"


def test_no_hit_area_drops_below_the_24px_floor() -> None:
    """WCAG 2.5.8 的下限。"""
    css = _css()
    sizes = re.findall(r"min-(?:height|width):\s*(\d+)px", css)
    assert sizes, "一条命中区尺寸都没写"
    for value in sizes:
        assert int(value) >= 24, f"命中区 {value}px 低于 24px 下限"


def test_touch_pointers_get_a_44px_hit_area() -> None:
    css = LOGIN_CSS.read_text(encoding="utf-8")
    assert "@media (pointer: coarse)" in css
    coarse = css[css.index("@media (pointer: coarse)") :]
    assert "44px" in coarse


def test_the_reveal_toggle_is_a_full_44px_target() -> None:
    """显示/隐藏口令是这一页唯一的图标按钮，也是最容易点偏的一个。"""
    css = _css()
    block = re.search(r"\.reveal\s*\{([^}]*)\}", css)
    assert block, "找不到 .reveal"
    assert "width: 44px" in block.group(1)
    assert "min-height: 44px" in block.group(1)


def test_nothing_depends_on_hover_to_become_visible() -> None:
    css = _css()
    for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css):
        assert not re.search(r"opacity:\s*0\s*;", body), f"{selector.strip()} 靠 hover 显形"


def test_the_card_wears_the_shared_neo_brutalist_face() -> None:
    """2px 墨线 + 6px 硬投影 + 440px 上限。改这三条等于换一套视觉语言。"""
    css = _css()
    card = re.search(r"\.card\s*\{([^}]*)\}", css)
    assert card, "找不到 .card"
    body = card.group(1)
    assert "border: var(--line-width) solid var(--line-default)" in body
    assert "box-shadow: var(--shadow-card)" in body
    assert "max-width: 440px" in body


def test_colored_fills_are_outlined_with_the_ink_that_survives_dark_mode() -> None:
    """暗色下 --line-default 是奶油，压在黄底上只有 1.19:1，那圈边等于没画。"""
    css = _css()
    active = re.search(r"\.tabActive,\s*\.tabActive:hover\s*\{([^}]*)\}", css)
    assert active, "找不到选中态的药丸"
    assert "background: var(--brand-accent)" in active.group(1)
    assert "border-color: var(--text-on-accent)" in active.group(1)
    assert "color: var(--text-on-accent)" in active.group(1)


def test_press_offsets_are_declared_so_reduced_motion_can_cancel_them() -> None:
    """global.css 靠 data-press="lift" 在降低动效下取消位移。"""
    page = _code(LOGIN_PAGE)
    movers = re.findall(r"transform: translate\(", _css())
    assert movers, "本页控件都不做按压位移？"
    assert page.count('data-press="lift"') >= 2, "会位移的控件必须自报 data-press"


# ── 6. 入口与契约层 ─────────────────────────────────────────────────────


def test_the_entry_mounts_the_real_page_not_a_notice() -> None:
    entry = _code(ENTRY)
    assert "LoginPage" in entry
    assert "ShellNotice" not in entry, "登录页已经实现，不该再挂占位外壳"
    # /admin 也已经实现，占位外壳整个删掉了：全仓不许再出现它。
    # （留着一个没人引的组件，下一次「先挂个壳」就会从它开始。）
    assert not (ROOT / "frontend" / "src" / "shell").exists(), "占位外壳目录应该已经删除"
    admin_entry = _code(ROOT / "frontend" / "src" / "pages" / "admin.tsx")
    assert "ShellNotice" not in admin_entry
    assert "AdminPage" in admin_entry


def test_login_url_points_at_the_login_route_the_server_also_uses() -> None:
    """401 之后前端跳的地址，必须和中间件那条匿名重定向是同一条。

    两边一旦不同（一边 `/login`、一边 `/next/login`），用户会先落到其中一条，
    再被另一条弹一次；而 `/next/login` 现在只是 302，那就是白白多一跳。
    """
    client = _code(CLIENT)
    block = client[client.index("export function loginUrl") :]
    block = block[: block.index("\n}")]
    assert "`/login?next=" in block
    assert "/next/login" not in block
    app = (ROOT / "videotranscriber" / "web" / "application.py").read_text(encoding="utf-8")
    assert 'f"/login?next={urllib.parse.quote(_canonical_next(path))}"' in app, (
        "中间件那条匿名重定向变了"
    )
    # 落点先过 _canonical_next：/next/* 是兼容跳转，塞进 next= 会让用户
    # 登录后多被 302 一次（见 tests/test_next_shell_routes.py）。
    assert "def _canonical_next(path: str) -> str:" in app


def test_contract_layer_covers_exactly_the_endpoints_the_page_uses() -> None:
    api = _code(API_AUTH)
    for fragment in ("/api/login", "/api/register", "/api/invite/", "/api/change-password"):
        assert fragment in api, f"契约层缺少 {fragment}"
    for name in ("export function login", "export function register",
                 "export function previewInvite", "export function changePassword"):
        assert name in api, name
    # 退出登录复用 api/session.ts 的那一份，不许再抄一遍。
    assert "/api/logout" not in api
    assert "logout as endSession" in _code(LOGIN_PAGE)


def test_every_contract_endpoint_exists_on_the_server() -> None:
    routes = (ROOT / "videotranscriber" / "api" / "routes" / "auth.py").read_text(encoding="utf-8")
    for path in ("/api/login", "/api/register", "/api/invite/{code}",
                 "/api/change-password", "/api/logout", "/api/me"):
        assert f'"{path}"' in routes, f"服务端没有 {path}"


def test_the_login_page_is_still_the_anonymous_entry() -> None:
    """这一页要能匿名打开，否则「登录页要求先登录」。

    `/next/login` 那条豁免也必须留着：它现在只是一条 302 兼容跳转，但**鉴权中间件
    跑在路由之前**——不豁免的话匿名访问 `/next/login` 会先被弹到
    `/login?next=/next/login`，登录成功再跳一次，凭空多一跳。
    """
    app = (ROOT / "videotranscriber" / "web" / "application.py").read_text(encoding="utf-8")
    exempt = app[app.index("_AUTH_EXEMPT = {") : app.index("_rate_lock")]
    assert '"/login"' in exempt
    assert '"/next/login"' in exempt
    assert '"/next"' not in exempt.replace('"/next/login"', ""), "只有登录页匿名可达"


# ── 7. 产物与老页面 ─────────────────────────────────────────────────────


def test_login_build_output_is_committed() -> None:
    html = (BUILD_DIR / "login.html").read_text(encoding="utf-8")
    assert '<div id="root"></div>' in html
    entry = re.search(r'src="/static/app/(assets/login-[^"]+\.js)"', html)
    assert entry, "login.html 没有引用自己的入口 chunk"
    assert (BUILD_DIR / entry.group(1)).is_file(), "入口 chunk 没有入库，服务器上会 404"

