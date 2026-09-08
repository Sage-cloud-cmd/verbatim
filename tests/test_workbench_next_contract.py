"""/next 工作台的视觉、资产与**交互流畅度**契约。

钉的都是「改错了不会报错、只会悄悄跑偏」的那一类：

  1. 亮色状态色是新粗野定案值，且只在 tokens.css 里出现一次；平涂填充两个主题同值
  2. tokens.css 的两处暗色块必须逐行一致，且**一个不漏**地覆盖亮色的每一支
     颜色 token —— 漏掉的那一支会静默回退到亮色值（失败行的白底粉字就是这么来的）
  3. 新页面用自己的站点图标，**不动** static/favicon.svg —— 那一张仍是
     /favicon.ico 的 307 落点
  4. 主按钮的面色只来自 --brand-accent / --brand-on-accent 这一对主题无关的 token，
     组件里没有主题分支，而且全站只有一处实现
  6. 硬投影：tokens.css 里的每一支 --shadow-* 模糊半径都必须是 0
  5. 完成通知的偏好键沿用旧工作台那一个，否则用户在旧版关过的通知会重新弹

文件下半部分（「交互流畅度」一节）钉的是真实浏览器审计量出来的那一批：
乐观更新、可撤销的删除、每条结果通知的出路、等待态是否可信、高频动效的时长、
筛选值的持久化、以及手机上那几处死胡同。它们的共同点同样是**静默**——
退回去之后页面照常渲染，只是每一步都要多等一个来回、多点一下、或者走进
一句正确但走不通的说明。
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOKENS = ROOT / "frontend" / "src" / "design" / "tokens.css"
BUILD_DIR = ROOT / "static" / "app"
NEXT_FAVICON = "brand-turn.svg"

# 旧工作台 static/app.js 的 `NOTIFY_KEY`（那个文件已随「旧页面下线」一批删除，
# 见 git 历史）。它是浏览器 localStorage 里的键名：用户在旧版把「完成时通知我」
# 关掉之后存的就是这个名字，改名等于让那次操作静默失效、通知重新弹出来。
LEGACY_NOTIFY_KEY = "vt-notify-done"

# 新粗野（neo-brutalist）定案的亮色状态色。改这张表等于改视觉定案，必须是有意的。
#
# 这一版把状态色从「深色描边色 + 极浅底」整体换成「平涂饱和填充 + 2px 墨线 +
# 墨字」。两个方向的差别不是调色，而是**谁承担 3:1**：
#   旧：徽章没有描边，可读性全压在填充色本身对页底的对比上，所以四支颜色
#       都得压得很深（#4c7a5b / #b23a31 这种）。
#   新：徽章一律有一圈 2px 墨线（对奶油页底 16.85:1），填充只负责语义，
#       于是可以用饱和度高、明度也高的平涂色（薄荷 / 珊瑚 / 紫 / 灰）。
#       这几支填充对页底只有 1.39–2.56:1 —— **这是有意的**，不是回归。
# 无后缀 / -solid / -on 三支两个主题同值（同一个状态在亮暗下长得一样）；
# -ink / -bg 才分主题，它们是「落在页面底色上」的角色。
BRUTALIST_LIGHT_STATE_COLORS = {
    "--state-pending": "#d9d2c5",
    "--state-pending-ink": "#5c574e",
    "--state-pending-bg": "#ece7dc",
    "--state-processing": "#a78bfa",
    "--state-processing-ink": "#5b3fb8",
    "--state-processing-bg": "#ece4ff",
    "--state-success": "#5fd3c0",
    "--state-success-ink": "#1f6b5d",
    "--state-success-bg": "#dbf3ee",
    "--state-failed": "#ff6b6b",
    "--state-failed-ink": "#9b2c22",
    "--state-failed-bg": "#ffe2df",
    "--state-failed-solid": "#ff6b6b",
    "--state-failed-on": "#151515",
    "--state-failed-tint": "#fff2f0",
}


def _light_block(source: str) -> str:
    """`:root { ... }` 的第一块，即亮色定义。"""
    start = source.index(":root {")
    depth = 0
    for index in range(start, len(source)):
        if source[index] == "{":
            depth += 1
        elif source[index] == "}":
            depth -= 1
            if depth == 0:
                return source[start : index + 1]
    raise AssertionError("tokens.css 里找不到完整的 :root 块")


def _declarations(block: str) -> dict[str, str]:
    return {
        name.strip(): value.strip()
        for name, value in re.findall(r"(--[a-z0-9-]+)\s*:\s*([^;]+);", block)
    }


def test_light_state_colors_match_the_confirmed_values() -> None:
    declarations = _declarations(_light_block(TOKENS.read_text(encoding="utf-8")))
    for name, expected in BRUTALIST_LIGHT_STATE_COLORS.items():
        assert declarations.get(name, "").lower() == expected, name


def test_state_fills_do_not_change_between_themes() -> None:
    """平涂填充（无后缀 / -solid / -on）两个主题必须同值。

    这是新语言里状态色的核心约束：徽章的边界由墨线承担，填充只负责语义，
    所以没有任何理由让同一个状态在暗色下换一支颜色——换了就等于要求用户
    把四种颜色学两遍。会分主题的是 -ink / -bg / -track / -tint / -edge，
    它们落在页面底色上，必须跟着底色翻面。
    """
    source = TOKENS.read_text(encoding="utf-8")
    invariant = ("--state-pending", "--state-processing", "--state-success",
                 "--state-failed", "--state-failed-solid", "--state-failed-on")
    light = _declarations(_light_block(source))
    for block in _dark_blocks(source):
        dark = _declarations(block)
        for name in invariant:
            assert dark[name] == light[name], (name, light[name], dark[name])


def test_failed_state_carries_the_extra_tokens_the_whole_row_needs() -> None:
    """v3 让「整行」而不只是徽章承担警示，所以 failed 比别的状态多几个 token。"""
    declarations = _declarations(_light_block(TOKENS.read_text(encoding="utf-8")))
    for name in ("--state-failed-edge", "--state-failed-glow"):
        assert name in declarations, name
        assert declarations[name].startswith("rgba("), declarations[name]


def test_progress_tick_duration_token_exists() -> None:
    """进度推进的节拍是 v3 唯一保留的常驻动画，时长必须是可改的 token。"""
    declarations = _declarations(_light_block(TOKENS.read_text(encoding="utf-8")))
    assert declarations.get("--dur-tick") == "600ms"


def test_state_colors_are_declared_only_in_tokens_css() -> None:
    """组件里不准写死状态色值，否则暗色版落地时会有漏网之鱼。

    只看真正生效的声明，不看注释：注释里为了说明「为什么不用这个色值」
    是会写出色值本身的，那不是写死。
    """
    for module in (ROOT / "frontend" / "src").rglob("*.module.css"):
        text = re.sub(r"/\*.*?\*/", "", module.read_text(encoding="utf-8"), flags=re.S)
        for value in BRUTALIST_LIGHT_STATE_COLORS.values():
            assert value not in text.lower(), f"{module.name} 写死了状态色 {value}"


def _dark_blocks(source: str) -> tuple[str, str]:
    """两处暗色块的块体（媒体查询里的那一块，以及 [data-theme="dark"] 那一块）。"""
    media = source.index("@media (prefers-color-scheme: dark)")
    manual = source.index(':root[data-theme="dark"] {')
    return (
        source[source.index(':root:not([data-theme="light"]) {', media) : manual],
        source[manual:],
    )


# 颜色类 token 才有明暗之分；space/radius/fs/lh/tr/fw/dur/ease 是主题无关的，
# 只在亮色块里声明一次。
THEMED_CATEGORIES = ("surface", "text", "line", "brand", "state", "shadow")


def _themed_names(block: str) -> list[str]:
    return [
        name
        for name in re.findall(r"(--[a-z0-9-]+)\s*:", block)
        if name.split("-")[2] in THEMED_CATEGORIES
    ]


def test_dark_declares_every_colour_token_the_light_block_has() -> None:
    """漏一个 token，暗色下它就静默回退到亮色值。

    这不是假设：暗色块曾经缺了 10 个 state token（三个 -ink、-solid、-on、
    -tint、-edge、-glow、-processing-track），于是失败的任务行在暗色下
    整行是白底粉字——没有任何报错，只是看起来坏了。
    """
    source = TOKENS.read_text(encoding="utf-8")
    light = _themed_names(_light_block(source))
    for block in _dark_blocks(source):
        dark = _themed_names(block)
        assert set(light) == set(dark), sorted(set(light) ^ set(dark))
        assert light == dark, "顺序也要一致，否则 review 时看不出漏改"


def test_token_names_stay_inside_the_closed_category_list() -> None:
    """抬头写着类别是封闭的。新增角色可以，新增类别不行。"""
    categories = {
        "surface", "text", "line", "brand", "state", "space", "radius",
        "shadow", "fs", "lh", "tr", "fw", "dur", "ease",
    }
    source = TOKENS.read_text(encoding="utf-8")
    for block in (_light_block(source), *_dark_blocks(source)):
        for name in re.findall(r"(--[a-z0-9-]+)\s*:", block):
            assert name.split("-")[2] in categories, name


def test_the_two_dark_blocks_stay_line_identical() -> None:
    """tokens.css 抬头自己写着这条规则：媒体查询块与 [data-theme="dark"] 块必须逐行一致。

    「跟随系统」和「手动选暗色」是两条独立路径，任何一处漏改都会让其中一条
    悄悄退回亮色值，而且只在特定的系统设置下才看得出来。
    """
    source = TOKENS.read_text(encoding="utf-8")
    media = source.index('@media (prefers-color-scheme: dark)')
    manual = source.index(':root[data-theme="dark"] {')
    media_block = source[source.index(':root:not([data-theme="light"]) {', media) : manual]
    manual_block = source[manual:]

    def declarations_in_order(block: str) -> list[tuple[str, str]]:
        return [
            (name.strip(), " ".join(value.split()))
            for name, value in re.findall(r"(--[a-z0-9-]+)\s*:\s*([^;]+);", block)
        ]

    assert declarations_in_order(media_block) == declarations_in_order(manual_block)


def test_next_pages_use_their_own_icon_and_leave_the_legacy_one_alone() -> None:
    # /static/favicon.svg 仍然是 /favicon.ico 的 307 落点（见
    # tests/test_favicon_contract.py），换新页面的图标不能顺手动这张。
    assert (ROOT / "static" / "favicon.svg").is_file()

    icon = BUILD_DIR / NEXT_FAVICON
    assert icon.is_file(), "缺少 /next 的站点图标产物，请先执行 npm run build"
    source = icon.read_text(encoding="utf-8")
    assert source.lstrip().startswith("<svg")
    # 自包含：不引用任何外部资源，可直接作为 <link rel="icon"> 使用。
    # 只看真正的标记，注释里出现 "url()" 这类字样不算。
    markup = re.sub(r"<!--.*?-->", "", source, flags=re.S)
    assert "xlink:href" not in markup
    assert not re.search(r'href="(?!#)', markup), "图标里出现了外部引用"
    assert not re.search(r"url\((?!#)", markup), "图标里出现了外部 url()"

    for name in ("workbench.html", "detail.html", "login.html", "admin.html"):
        html = (BUILD_DIR / name).read_text(encoding="utf-8")
        assert f'href="/static/app/{NEXT_FAVICON}"' in html, name


# ── 主按钮：面色走 token，且只有一处实现 ──────────────────────────────────
BUTTON_CSS = ROOT / "frontend" / "src" / "components" / "Button.module.css"
WORKBENCH_CSS = ROOT / "frontend" / "src" / "workbench" / "workbench.module.css"


def _rules(css: str) -> str:
    """去掉注释，只留真正生效的声明。"""
    return re.sub(r"/\*.*?\*/", "", css, flags=re.S)


def _rule_body(css: str, selector: str) -> str:
    match = re.search(re.escape(selector) + r"\s*\{([^}]*)\}", _rules(css))
    assert match, f"找不到规则 {selector}"
    return match.group(1)


def test_primary_button_face_comes_from_tokens_not_a_theme_branch() -> None:
    """主按钮 = 品牌黄实填充 + 墨字，组件里不准出现 [data-theme] 分支。

    上一版这条规则钉的是「面色经由 --surface-action 这一支 token 分主题」——
    因为那时主按钮亮色是墨面、暗色是琥珀面，组件里必须有一个不写分支的办法。
    新粗野语言把这件事从根上解决了：--brand-accent 与 --brand-on-accent
    **两个主题同值**，所以根本没有主题差异需要藏。规则因此比上一版更紧：
    不只是「不准写分支」，而是「面色 token 本身就不许分主题」
    （由下面的 test_the_accent_face_is_theme_invariant 钉住）。

    仍然禁止直接引用 --text-primary / --brand-primary：前者在暗色下是近白，
    做出来是一块发光的实块；后者是品牌标记那一支（亮墨 / 暗奶油），
    拿它当主按钮面会让两个主题各得到一块和正文同色的方块。
    """
    css = BUTTON_CSS.read_text(encoding="utf-8")
    body = _rule_body(css, ".primary")
    assert "background: var(--brand-accent)" in body, body
    assert "color: var(--brand-on-accent)" in body, body
    assert "--text-primary" not in body, "主按钮又直接吃 --text-primary 了"
    assert "--brand-primary:" not in body and "var(--brand-primary)" not in body, (
        "主按钮又直接吃 --brand-primary 了"
    )
    assert "data-theme" not in _rules(css), "按钮组件里不准写主题分支"


def test_the_accent_face_is_theme_invariant() -> None:
    """品牌黄与它的前景色在三个块里必须是同一个值。

    只要有人给暗色单独调一支「更柔和的黄」，主按钮就重新有了主题差异，
    组件里迟早会长出 [data-theme] 分支——上一版就是这么来的。
    """
    source = TOKENS.read_text(encoding="utf-8")
    light = _declarations(_light_block(source))
    for name in ("--brand-accent", "--brand-accent-hover", "--brand-accent-active",
                 "--brand-on-accent"):
        assert light[name], name
        for block in _dark_blocks(source):
            assert _declarations(block)[name] == light[name], name


def test_the_action_surface_is_ink_in_light_and_cream_in_dark() -> None:
    """--surface-action 是「墨色实填充面」：Tooltip、ink chip 用它，主按钮不用。

    两个方向都要钉住——它是全站唯一一处「面与字整体翻面」的材质，
    亮色墨面配奶油字（16.85:1），暗色奶油面配墨字（15.68:1）。
    写反了不会报错，只会得到一个在暗色下发白刺眼的气泡。
    """
    source = TOKENS.read_text(encoding="utf-8")
    light = _declarations(_light_block(source))
    assert light["--surface-action"] == "var(--text-primary)"
    assert light["--text-on-action"] == "var(--text-inverse)"

    dark = _declarations(_dark_blocks(source)[0])
    assert dark["--surface-action"] == "var(--brand-primary)"
    assert dark["--text-on-action"] == "var(--brand-on-primary)"


def test_quiet_surface_exists_so_ghost_buttons_are_not_invisible() -> None:
    """ghost 按钮原来和卡片同色，只靠一条 1.28:1 的发丝描边被认出来。

    新粗野语言里 ghost 静止时确实没有边也没有影（一屏十几颗按钮全上墨线会
    把版面切成马赛克），换来的补偿是三件：文字用满墨的 --text-primary、
    hover 立刻补 --surface-hover 面 + 2px 墨线、按下再压一层 --surface-quiet。
    --surface-quiet 因此仍然必须存在，而且必须是**半透明**的：同一支 token 要
    铺在卡片、浮层和「转录中」那一行的暖色底上，固定色值在其中任何一处都会
    撞成同色。
    """
    source = TOKENS.read_text(encoding="utf-8")
    for block in (_light_block(source), *_dark_blocks(source)):
        declarations = _declarations(block)
        for name in ("--surface-quiet", "--surface-quiet-hover"):
            assert declarations.get(name, "").startswith("rgba("), (name, block[:40])

    for css in (BUTTON_CSS, WORKBENCH_CSS):
        text = _rules(css.read_text(encoding="utf-8"))
        assert "var(--surface-quiet)" in text, css.name


def test_no_surface_goes_below_the_page_floor_inside_a_panel() -> None:
    """--surface-canvas 是页底色。把它铺进卡片/面板里就是分层往下走，

    亮色下只是「稍微灰一点」，暗色下页底是近黑、面板是深炭，那块面会读成
    挖在面板上的洞。工作台里唯一一处（空态小卡）已经改掉了。
    """
    css = _rules(WORKBENCH_CSS.read_text(encoding="utf-8"))
    page_body = _rule_body(WORKBENCH_CSS.read_text(encoding="utf-8"), ".page")
    assert "var(--surface-canvas)" in page_body, "页面本体仍应该用页底色"
    # .page 之外不准再出现页底色。
    assert css.count("var(--surface-canvas)") == 1, "又有元素把页底色铺进面板里了"


def test_the_workbench_does_not_keep_a_second_primary_button_state_machine() -> None:
    """老毛病：共享组件不够用就地再写一个，于是同一个按钮有两套状态机。

    工作台的 .primaryAction 现在只允许留几何差异（尺寸 / 字号 / 箭头位移），
    底色、前景、hover、active、disabled 一律由 components/Button 提供。
    """
    css = _rules(WORKBENCH_CSS.read_text(encoding="utf-8"))
    body = _rule_body(css, ".primaryAction")
    for forbidden in ("background", "color:", "box-shadow"):
        assert forbidden not in body, f".primaryAction 又自己定义了 {forbidden}"
    # 禁用态、hover 底色这些也不准在这里重来一遍。
    assert ".primaryAction:disabled" not in css
    assert ".primaryAction:hover:not(:disabled) {" not in css


# ── 硬投影：全站零模糊 ────────────────────────────────────────────────────
def test_every_shadow_token_is_a_hard_shadow() -> None:
    """新粗野语言里投影是「偏移出去的实色方块」，不是柔光。

    模糊半径一旦不是 0，那一支 token 就退回上一版的柔光材质，而且是**静默**
    退回——页面照样渲染，只是那颗按钮看起来来自另一套设计系统。
    只检查真正写出几何的那些（`var(--shadow-x)` 这种别名跳过，值在被指向的
    那一支上已经检查过）。
    """
    source = TOKENS.read_text(encoding="utf-8")
    checked = 0
    for block in (_light_block(source), *_dark_blocks(source)):
        for name, value in _declarations(block).items():
            if not name.startswith("--shadow-"):
                continue
            for layer in re.split(r",(?![^(]*\))", value):
                parts = layer.replace("inset", "").split()
                lengths = [p for p in parts if re.fullmatch(r"-?\d+(?:\.\d+)?(?:px)?", p)]
                if len(lengths) < 3:
                    continue  # 别名、或只有 x/y 的两段式（本文件里不存在）
                assert lengths[2] in ("0", "0px"), f"{name} 的模糊半径是 {lengths[2]}"
                checked += 1
    assert checked >= 20, f"只检到 {checked} 层投影，正则大概是失配了"


def test_the_ink_outline_width_is_a_token() -> None:
    """2px 那条线是这套语言的骨架，宽度必须只有一处可改。

    页面 CSS 里散落的 `border: 2px solid` 改起来要全站搜一遍，
    而且没人拦得住有人写成 1px —— 那一处会立刻从别的控件里掉出来。
    """
    declarations = _declarations(_light_block(TOKENS.read_text(encoding="utf-8")))
    assert declarations["--line-width"] == "2px"
    assert declarations["--line-width-thin"] == "1px"


def test_shared_components_draw_their_outline_from_the_width_token() -> None:
    """共享组件是页面照抄的样板，这里写死了下游一定会跟着写死。"""
    components = ROOT / "frontend" / "src" / "components"
    for module in sorted(components.glob("*.module.css")):
        text = _rules(module.read_text(encoding="utf-8"))
        for border in re.findall(r"border(?:-(?!radius)\w+)?:\s*([^;]+);", text):
            if border.strip() in ("none", "0"):
                continue
            assert "px" not in border or "var(--line-width" in border, (
                f"{module.name} 写死了描边宽度：{border.strip()}"
            )


# ── 完成通知：偏好键必须与旧工作台一致 ────────────────────────────────────
def test_completion_notice_reuses_the_legacy_preference_key() -> None:
    """新旧工作台在同一个域名下共享 localStorage。

    键不一样就会出现「在旧版关掉通知、新版照样弹」——用户会认为开关坏了。
    """
    new = (ROOT / "frontend" / "src" / "workbench" / "useCompletionNotice.ts").read_text(
        encoding="utf-8"
    )
    assert f'NOTIFY_KEY = "{LEGACY_NOTIFY_KEY}"' in new, (
        f"新工作台必须沿用旧键 {LEGACY_NOTIFY_KEY}"
    )


def test_completion_notice_never_re_asks_after_the_browser_denied() -> None:
    """被拒绝之后 requestPermission() 不会有任何界面，反复调用只会让开关看起来坏了。

    所以 denied 分支必须在申请之前就返回，并由界面给出可恢复的说明。
    """
    source = (ROOT / "frontend" / "src" / "workbench" / "useCompletionNotice.ts").read_text(
        encoding="utf-8"
    )
    denied_at = source.index('Notification.permission === "denied"')
    request_at = source.index("Notification.requestPermission()")
    assert denied_at < request_at, "denied 的短路分支必须排在申请之前"


# ── 列表接口的隐私边界（从已删除的 test_home_ui_contract.py 移过来）──────
def test_the_task_list_view_never_exposes_private_task_content() -> None:
    """工作台列表只需要元数据。

    这条规则原先由旧首页的契约测试（`tests/test_home_ui_contract.py`）守着，
    旧页面删除后那份文件整体作废，规则本身没有作废：`/api/tasks?view=list`
    是新工作台每 3 秒轮询一次的接口，多带一个字段就等于把转录、AI 笔记、
    译文和思维导图按秒推送给列表页——它一个都用不上。
    """
    from fastapi.testclient import TestClient

    from videotranscriber.web import application as app_module
    from videotranscriber.services import authentication as auth
    from videotranscriber.infrastructure import storage

    # 登录限流按 IP 计数，整套测试共用同一个来源地址（见其他 fixture 的同款处理）。
    app_module._rate_attempts.clear()
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    password = "list-view-contract-123"
    user = storage.create_user(
        "list-view-contract@example.com", auth.hash_password(password), role="user",
        status="approved", must_change_password=False, bypass_gate=True,
    )
    storage.create_task({
        "id": "list-view-task", "owner_id": user["id"], "title": "真实工作台任务",
        "source_type": "bilibili", "source": "https://www.bilibili.com/video/BV1DAgS6SEga",
        "status": "success", "summary_md": "不得进入列表的 AI 笔记",
        "segments": [
            {"start": index, "end": index + 1, "text": f"真实片段 {index}"}
            for index in range(8)
        ],
        "translations": [{"text": "不得进入列表的翻译"}],
        "mindmap": {"label": "不得进入列表的导图"},
    })
    with TestClient(app_module.app) as client:
        assert client.post(
            "/api/login",
            json={"email": "list-view-contract@example.com", "password": password},
        ).status_code == 200
        response = client.get("/api/tasks?view=list")
    assert response.status_code == 200
    item = response.json()[0]
    assert item["id"] == "list-view-task"
    for private in ("segments", "source", "summary_md", "translations", "mindmap", "preview_url"):
        assert private not in item, f"列表视图泄露了 {private}"


# ===========================================================================
# 交互流畅度（真实浏览器审计 j1 / j4 量出来的那一批）
# ===========================================================================
FRONTEND = ROOT / "frontend" / "src"
API_TASKS = FRONTEND / "api" / "tasks.ts"
WB = FRONTEND / "workbench"
COMPOSER = WB / "Composer.tsx"
DELETE_QUEUE = WB / "deleteQueue.ts"
EMPTY_STATE = WB / "EmptyState.tsx"
FILTER_URL = WB / "filterUrl.ts"
MEDIA_DURATION = WB / "mediaDuration.ts"
PLATFORM = WB / "platform.ts"
TASK_LIST = WB / "TaskList.tsx"
TASK_ROW = WB / "TaskRow.tsx"
USE_FLIP = WB / "useFlip.ts"
USE_TASKS = WB / "useTasks.ts"
USE_UPLOAD = WB / "useUpload.ts"
WORKBENCH_PAGE = WB / "WorkbenchPage.tsx"
PASTE_DIALOG = FRONTEND / "dialogs" / "PasteSubtitlesDialog.tsx"


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _code(path: Path) -> str:
    """去掉注释，只留真正会执行的代码。

    这一节里几乎每条断言都在找一个标识符或一句文案，而本仓库的注释又长又
    具体——「原来是 setQueryData」这种句子会让一条已经被删掉的实现继续
    「通过」测试。所以一律先剥注释。
    """
    text = re.sub(r"/\*.*?\*/", "", _read(path), flags=re.S)
    return re.sub(r"(?m)^\s*//.*$", "", text)


def _block(source: str, opener: str) -> str:
    """从 `opener` 开始，按大括号配平取出一段。找不到就断言失败。"""
    start = source.index(opener)
    depth = 0
    seen = False
    for index in range(start, len(source)):
        char = source[index]
        if char == "{":
            depth += 1
            seen = True
        elif char == "}":
            depth -= 1
            if seen and depth == 0:
                return source[start : index + 1]
    raise AssertionError(f"找不到配平的块：{opener!r}")


# ── 1. 乐观更新：界面先动，服务端随后校正 ────────────────────────────────
def test_submitting_puts_the_row_on_screen_without_a_second_round_trip() -> None:
    """提交成功之后那一行必须**立刻**在缓存里，不能等下一次列表请求。

    4G 档实测「按下 → 行出现」387ms，其中后半段完全是在等一份服务端已经
    告诉过我们、我们手上也已经有的数据（`/api/tasks/url` 的响应体就是那条
    任务）。退回 invalidate-only 之后页面照常工作，只是每次提交都要多等一
    个来回——没有任何报错会提醒你。
    """
    helpers = _code(USE_TASKS)
    assert "export function insertTaskAtTop" in helpers
    assert "setQueryData" in _block(helpers, "export function insertTaskAtTop")

    # 只留一行 import 是不够的：要真的**调用**。
    for path in (COMPOSER, USE_UPLOAD):
        source = _code(path)
        assert "insertTaskAtTop(client" in source, f"{path.name} 没有做乐观插入"
        assert "optimisticTask(" in source, f"{path.name} 没有把响应补成可渲染的行"


def test_the_optimistic_insert_can_be_rolled_back() -> None:
    """乐观写入之后的任何一步失败，都要把缓存放回去。

    留着的话屏幕上会有一条服务端并不认识的行，而它会一直活到下一次成功的
    列表请求为止。
    """
    helpers = _code(USE_TASKS)
    assert "export function restoreTasks" in helpers
    assert "restoreTasks(client" in _code(USE_UPLOAD), "上传成功路径没有回滚"


def test_the_row_is_gone_before_the_delete_request_is_sent() -> None:
    """删除同样是乐观的：确认已经点过了，界面没有理由再等一个来回。"""
    page = _code(WORKBENCH_PAGE)
    delete_body = _block(page, "const onDelete = useCallback(")
    assert "removeTaskFromCache" in delete_body


# ── 2. 删除：5 秒撤销窗口 + 卸载兜底 ─────────────────────────────────────
def test_delete_waits_out_an_undo_window_before_it_really_fires() -> None:
    """确认之后不立刻发 DELETE，先给 5 秒撤销。

    确认框把成本压在**每一次**删除上，却只在极少数误点时救得回来；撤销把
    成本压在出错的那一次上。退回「确认即删」之后功能仍然正常，只是那颗
    「撤销」变成了一句谎话——它已经删完了。
    """
    queue = _code(DELETE_QUEUE)
    assert "export const UNDO_WINDOW_MS = 5000" in queue
    for name in ("schedule", "undo", "flush"):
        assert f"{name}(" in queue, name

    page = _code(WORKBENCH_PAGE)
    assert "createDeleteQueue" in page
    delete_body = _block(page, "const onDelete = useCallback(")
    assert "schedule(" in delete_body, "删除没有进延迟队列"
    assert "deleteTask(" not in delete_body, "onDelete 里仍然直接发了 DELETE"
    assert '"撤销"' in delete_body, "toast 上没有那颗「撤销」"
    # 撤销窗口与 toast 的停留时长必须是**同一个**数：toast 还挂着「撤销」而
    # 请求已经发出去了，那颗按钮就是在骗人；反过来撤销就成了没有入口的功能。
    assert "duration: UNDO_WINDOW_MS" in delete_body


def test_a_pending_delete_survives_the_page_going_away() -> None:
    """撤销窗口没走完就关标签页：那条 DELETE 必须仍然发得出去。

    普通 fetch 会随文档一起被取消——屏幕上那一行已经消失、用户也确认过了，
    回来却还在。用 keepalive 而不是 sendBeacon：后者只能发 POST。
    """
    api = _code(API_TASKS)
    beacon = _block(api, "export function deleteTaskBeacon")
    assert "keepalive: true" in beacon
    assert '"DELETE"' in beacon
    assert "sendBeacon" not in api, "sendBeacon 发不出 DELETE"

    page = _code(WORKBENCH_PAGE)
    assert "deleteTaskBeacon" in page
    # beforeunload 在移动端 Safari 上不触发，也不该用来发请求；
    # 注册和注销两处都要是 pagehide，只改一处会留下一个永远解绑不掉的监听。
    assert page.count('addEventListener("pagehide"') == 1, "只有 pagehide 覆盖得住移动端 Safari"
    assert page.count('removeEventListener("pagehide"') == 1
    assert "flush()" in page


# ── 3. 每条结果通知都要有出路 ────────────────────────────────────────────
def test_every_result_toast_offers_a_next_step() -> None:
    """「提示一句然后没了」是审计里出现次数最多的一类死胡同。

    四处结果通知（链接提交成功 / 上传成功 / 重复提交 / 空表单点提交）都必须
    带着它对应的那一颗动作按钮。
    """
    composer = _code(COMPOSER)
    # 提交成功 → 打开任务；重复 → 打开原任务；空表单 → 选择文件
    assert composer.count("action: {") >= 3, "Composer 的结果通知还有不带动作的"
    assert '"打开任务"' in composer
    assert "DUPLICATE_TASK_ACTION" in composer
    assert '{ label: "选择文件"' in composer, "空表单那条提示仍然是死胡同"

    upload = _code(USE_UPLOAD)
    assert "action: {" in upload and '"打开任务"' in upload


def test_the_two_entrances_say_the_same_thing_about_a_duplicate() -> None:
    """同一件事（这条已经有任务了）原来有两种说法。

    一处「已直接复用」、一处「已为你打开原任务」，而两边的行为一模一样。
    用户要挨个试才知道是不是同一回事。
    """
    api = _code(API_TASKS)
    assert "DUPLICATE_TASK_TITLE" in api and "DUPLICATE_TASK_ACTION" in api
    for path in (COMPOSER, PASTE_DIALOG):
        source = _code(path)
        assert "DUPLICATE_TASK_TITLE" in source, path.name
        assert "DUPLICATE_TASK_ACTION" in source, path.name
    # 旧的两句各自写死的文案不许再回来（注释里为了讲清楚这段历史会提到它们，
    # 所以只看真正会渲染出去的代码）。
    for stale in ("已直接打开原任务", "已为你打开原任务"):
        for path in (COMPOSER, PASTE_DIALOG):
            assert stale not in _code(path), f"{path.name} 又写死了「{stale}」"


def test_a_finished_upload_says_the_same_thing_as_a_finished_link() -> None:
    """上传原来说「已开始转录」、链接说「已加入转录队列」，而两者结果相同。"""
    upload = _code(USE_UPLOAD)
    assert '"已加入转录队列"' in upload
    assert "已开始转录" not in upload


def test_a_duplicate_points_at_the_row_that_already_exists() -> None:
    """重复提交时那一条本来就在列表里：滚过去 + 高亮，而不是只弹一句话。

    也不能复用「刚落下」那个动画——那会让人以为又建了一条。
    """
    page = _code(WORKBENCH_PAGE)
    assert '"duplicate"' in page and "setHighlightId" in page
    row = _code(TASK_ROW)
    assert "scrollIntoView" in row
    assert "data-highlight" in row
    css = _rules(_read(WORKBENCH_CSS))
    assert '.task[data-highlight="true"]' in css


# ── 4. 等待态可信 ────────────────────────────────────────────────────────
def test_the_workbench_tells_you_when_nothing_is_running() -> None:
    """「排队中」和「没人来领」在屏幕上原来长得一模一样。

    服务端自己知道差别（/api/health 的 gates 列出缺哪几件），只是过去没人把
    它讲给用户：他会反复刷新、再提交一遍、以为自己链接贴错了。
    """
    api = _code(API_TASKS)
    gates = _block(api, "export function fetchHealthGates")
    assert '"/api/health"' in gates

    tasks = _code(USE_TASKS)
    assert "HEALTH_INTERVAL_MS = 30_000" in tasks, "轮询节拍不是 30 秒"
    health = _block(tasks, "export function useHealthGates")
    assert "refetchInterval: HEALTH_INTERVAL_MS" in health
    # 切走之后每 30 秒问一次只是白费电：横幅是给正在看的人读的。
    assert "refetchIntervalInBackground: false" in health

    page = _code(WORKBENCH_PAGE)
    assert "转录服务未运行，任务会一直排队" in page
    condition = page[page.index("const serviceDown") : page.index("const serviceDown") + 260]
    assert "!health.ok" in condition, "ok:true 的时候也会挂横幅"
    assert "gates.length > 0" in condition
    # 没有任务在等的时候，这条是一句与你无关的运维通知。
    assert "hasActive" in condition


def test_a_queued_row_never_leaves_the_eta_blank() -> None:
    """ETA 算不出来的时候原来是**空白**：一条刚提交的任务只有「排队中」三个字，
    看不出它是在往前走还是卡住了。"""
    row = _code(TASK_ROW)
    assert '"预计时间待估算"' in row
    pending = row[row.index('task.status === "pending"') :][:600]
    assert "queue_eta_seconds" in pending


def test_a_too_long_file_is_stopped_before_it_is_uploaded() -> None:
    """后端只收 60 分钟以内的媒体，而这一条原来要等整个文件传完才知道。

    4G 上一部两小时的录像是十几分钟的等待换一句 400。浏览器读元数据只要
    文件头那几十 KB。
    """
    duration = _code(MEDIA_DURATION)
    # 上限只有一处可改：前端另写一个 3600 就等于埋了一个「哪天后端改了才发现」的雷。
    # （3600 本身在这个文件里还会作为「一小时有多少秒」出现在时长格式化里，
    #  所以只钉判定那一段。）
    assert "MAX_MEDIA_SECONDS" in duration
    verdict = _block(duration, "export function durationVerdict")
    assert "limitSeconds: number = MAX_MEDIA_SECONDS" in duration
    assert "3600" not in verdict, "时长上限被写死在判定里了"

    upload = _code(USE_UPLOAD)
    body = _block(upload, "const startUpload = useCallback(")
    probe_at = body.index("probeDuration")
    assert "durationVerdict" in body
    assert probe_at < body.index("uploadFile("), "预检跑在上传开始之后就没有意义了"
    # 互斥闸必须在任何 await **之前**合上，否则连点两次会同时起两个上传。
    assert body.index("inFlight.current = true") < probe_at


def test_capacity_is_no_longer_polled_at_the_task_list_cadence() -> None:
    """容量原来和任务列表同频（2 秒），请求数一样多，信息只有四个数字。

    没改成「列表变了才刷」是有理由的：active_total 是全站在跑的任务数，
    别人跑完在自己这份列表里一点痕迹都没有，数据驱动会让「队列满、按钮
    禁用」一直挂着不恢复。
    """
    tasks = _code(USE_TASKS)
    assert "export const CAPACITY_INTERVAL_MS = 6000" in tasks
    capacity = _block(tasks, "export function useCapacity")
    assert "CAPACITY_INTERVAL_MS" in capacity
    assert "POLL_INTERVAL_MS" not in capacity, "容量又跟着任务列表的节拍走了"


# ── 5. 布局与动画 ────────────────────────────────────────────────────────
def test_the_block_notice_replaces_the_hint_instead_of_pushing_the_list_down() -> None:
    """容量一满，那块 52px 的提示凭空出现，把整张任务列表往下推（实测 CLS 0.054）。

    现在它长在卡片脚里**替换**那行说明，两者共用同一个最小高度，切换时
    版面一个像素都不动；顺带也解决了「同一件事上下各写一遍」。
    """
    composer = _code(COMPOSER)
    foot = composer[composer.index("styles.composerFoot") :]
    notice_at = foot.index("styles.blockNotice")
    hint_at = foot.index("styles.hint")
    assert notice_at < hint_at, "说明与阻塞提示不再是同一格里的二选一"
    assert ") : (" in foot[notice_at:hint_at], "两者是并列渲染的，会叠成两行"

    css = _rules(_read(WORKBENCH_CSS))
    shared = _block(css, ".blockNotice,\n.hint")
    assert "min-height" in shared, "两者高度不一致，切换时仍然会推动版面"
    assert "margin: 0;" in _block(css, "\n.blockNotice {"), "提示还带着自己的外边距"


def test_high_frequency_motion_is_at_most_the_fast_step() -> None:
    """切筛选、重排列表都是高频动作，而且后面几乎总跟着下一个动作。

    300ms 在这节奏下读起来是「等它滑完」。两处必须落在 --dur-fast 这一档，
    并且彼此对齐——不然一次操作里会先滑药丸再滑列表，读成两次移动。
    """
    flip = _code(USE_FLIP)
    duration = int(re.search(r"const DURATION_MS = (\d+)", flip).group(1))
    assert duration <= 200, f"FLIP 重排 {duration}ms，太慢"

    css = _rules(_read(WORKBENCH_CSS))
    thumb = _block(css, ".segThumb {")
    # 两条属性各自的时长都要量出来：只改一条会让指示块的宽和位置分头到达。
    thumb_ms = [int(value) for value in re.findall(r"\b(\d+)ms\b", thumb)]
    assert len(thumb_ms) == 2, f"指示块的 transition 不再是两条写死的时长：{thumb!r}"
    assert all(value <= 200 for value in thumb_ms), f"指示块 {thumb_ms}ms，太慢"
    # 换一次筛选时两段动画同时跑（药丸滑过去 + 列表 FLIP 重排）。长度不等就会被
    # 读成两次移动，所以这里钉的是「相等」，不只是「各自都够快」。
    assert set(thumb_ms) == {duration}, f"指示块 {thumb_ms}ms 与 FLIP {duration}ms 不等长"
    # --dur-fast（220ms）是全站 token，为这一处放大它会波及其它页面。
    fast = _declarations(_light_block(_read(TOKENS)))["--dur-fast"]
    assert int(fast.removesuffix("ms")) <= 220, f"--dur-fast 被放大到 {fast}"


def test_the_entrance_animation_is_not_cut_short() -> None:
    """入场动画原来只播了 45ms。

    「播不播」是一个布尔，由一个 ref 在拿到第一批数据时算出来，而翻掉那个
    ref 的 effect 不重渲染——于是布尔直到下一次轮询（2 秒后）才变成 false，
    那次重渲染把 data-enter 从行上摘掉，400ms 的动画被截断。
    改成一个冻结下来的 id 集合：轮询回来的更新不再影响首屏那几行。
    """
    page = _code(WORKBENCH_PAGE)
    assert "enterIds.current = new Set(" in page, "首屏那一批 id 没有被冻下来"
    window_ms = int(re.search(r"const ENTER_WINDOW_MS = (\d+)", page).group(1))
    # 400ms（--dur-slow）+ 最后一行的 stagger，摘掉 data-enter 不能早于动画结束。
    assert window_ms >= 700, f"入场窗口只有 {window_ms}ms，动画会被截断"

    task_list = _code(TASK_LIST)
    assert "enterIds?.has(task.id)" in task_list
    assert "playEnter" not in task_list, "那个会被轮询翻掉的布尔又回来了"


def test_submitting_does_not_silently_reset_the_filter() -> None:
    """用户刚把视图收到「失败」上是有意图的（他在处理失败的那几条）。

    一次提交就把它掀掉，等于替他决定该看什么。只有新任务确实不在当前筛选
    里才切，而且要说明为什么。
    """
    page = _code(WORKBENCH_PAGE)
    created = _block(page, "const onCreated = useCallback(")
    assert 'setFilter("all")' in created
    assert 'filter !== "all" && filter !== group' in created, "又变成无条件切回全部了"
    assert "toast.info" in created, "切了筛选却不说为什么"


def test_the_filter_survives_a_refresh() -> None:
    """筛选原来只活在组件 state 里：刷新、按后退、把地址发给别人，回来永远是「全部」。"""
    mapping = _code(FILTER_URL)
    assert "export function parseFilter" in mapping
    assert "export function filterSearch" in mapping

    page = _code(WORKBENCH_PAGE)
    assert "parseFilter(window.location.search)" in page, "初值没有从地址栏读"
    assert "history.replaceState" in page
    # pushState 会让四个筛选值都压进历史栈，真正想回去的那一页要按四下。
    assert "pushState" not in page


# ── 6. 空态、快捷键、焦点 ────────────────────────────────────────────────
def test_the_empty_state_cards_actually_do_something() -> None:
    """三张卡写的就是「这样做」，点下去却什么都不会发生。"""
    empty = _code(EMPTY_STATE)
    assert "<button" in empty and "onAction" in empty
    # 没有动作时退回静止的 div，而不是一个点了没反应的按钮。
    assert "if (!onAction) return <div" in empty

    page = _code(WORKBENCH_PAGE)
    assert "onPickFile" in page and "onOpenExtension" in page and "onFocusInput" in page
    assert 'setDialog("extension")' in page

    css = _rules(_read(WORKBENCH_CSS))
    card = _block(css, ".emptyCard {")
    # <button> 的默认字体/对齐不抹掉，三张卡会变成居中的 13px 系统字。
    assert "font: inherit" in card and "text-align: left" in card


def test_the_keyboard_and_the_clipboard_reach_the_input_directly() -> None:
    """从 B 站复制完链接切回来，最自然的动作是直接按 Cmd+V —— 原来那一下什么都不会发生。"""
    page = _code(WORKBENCH_PAGE)
    assert '"paste"' in page and "composerRef.current?.fill" in page
    assert 'event.key !== "/"' in page, "缺少 / 聚焦输入框的快捷键"
    # 正在打字时 `/` 就是一个斜杠；弹窗开着时焦点属于弹窗。
    assert "isTypingTarget" in page
    assert "dialogOpenRef" in page


def test_the_input_takes_the_focus_when_it_is_the_only_thing_to_do() -> None:
    """页面刚加载、以及一条任务都没有的时候，这一屏唯一能做的事就是新建一条。

    抢焦点只在这两种情况下是对的：列表里已经有东西之后再抢，会把正在读列表
    的人的键盘操作打断。所以条件必须是「还没拿到列表 or 列表是空的」，而不是
    一个无条件的 autoFocus。
    """
    page = _code(WORKBENCH_PAGE)
    assert "autoFocus={tasks === undefined || tasks.length === 0}" in page

    composer = _code(COMPOSER)
    auto = _block(composer, "  useEffect(() => {\n    if (autoFocus)")
    assert "inputRef.current?.focus()" in auto
    # 从 true 掉回 false 不该做任何事：列表第一次拿到数据时会走这一支，
    # 那时用户可能正在输入框里打字。
    assert "if (autoFocus)" in auto


def test_the_input_gets_the_focus_back_after_a_submit() -> None:
    """回车提交时焦点本来就没离开输入框；鼠标点按钮提交之后它留在那颗按钮上，
    下一条链接得先用鼠标点回输入框。两条路径要统一。"""
    composer = _code(COMPOSER)
    success = _block(composer, "      onSuccess: (result) => {")
    assert "inputRef.current?.focus()" in success, "鼠标提交之后焦点没有回到输入框"
    # 放在两个分支之外：重复提交同样是一次「提交完了，接着贴下一条」。
    assert success.rindex("inputRef.current?.focus()") > success.rindex("onCreated(")


def test_focus_lands_somewhere_useful_after_a_destructive_action() -> None:
    """删除之后焦点掉回 <body>，键盘用户要从页首重新 Tab 一遍。

    顺序是「下一行 → 上一行 → 输入框」：连着删几条时焦点停在同一个位置才接得上。
    """
    page = _code(WORKBENCH_PAGE)
    focus = _block(page, "const focusAfterDelete = useCallback(")
    assert "[data-task-id]" in focus
    assert '[data-row-menu="${CSS.escape(targetId)}"]' in focus
    assert "rows[at + 1] ?? rows[at - 1]" in focus, "没有「下一行→上一行」的退让"
    assert "composerRef.current?.focus()" in focus, "删空之后没有兜底落点"

    row = _code(TASK_ROW)
    assert "data-row-menu={task.id}" in row
    # 改名按 Esc 之后输入框立刻卸载，焦点同样会掉回 <body>。
    rename = row[row.index("<RenameForm") : row.index("<RenameForm") + 400]
    assert "focusRowMenu()" in rename


def test_a_row_whose_media_is_gone_offers_the_only_move_that_works() -> None:
    """媒体被清理掉的上传任务，重试永远是 409。

    给它一颗禁用的「重试」再配一句解释，等于让用户面对一个死按钮读说明。
    判定按字段走，不匹配后端那句中文——后端改一个字，字符串匹配就静默失效。
    """
    platform = _code(PLATFORM)
    reupload = _block(platform, "export function needsReupload")
    assert 'task.source_type === "upload"' in reupload
    assert "retryable" in reupload
    assert "已不存在" not in reupload, "又改成匹配后端文案了"

    row = _code(TASK_ROW)
    assert "needsReupload(task)" in row
    assert '"重新上传"' in row or "重新上传" in row


# ── 7. 手机 ──────────────────────────────────────────────────────────────
def test_the_url_field_gets_its_own_row_on_a_phone() -> None:
    """375px 上输入框实测只剩 132px：粘一条 B 站链接进去只看得见四五个字符。

    图标 18 +「选择文件」药丸 97 + 两处间距把 343px 的行吃掉了三分之二。
    """
    css = _rules(_read(WORKBENCH_CSS))
    assert "@media (max-width: 480px)" in css
    phone = _block(css, "@media (max-width: 480px)")
    attach = _block(phone, ".attach {")
    assert "position: absolute" in attach, "「选择文件」没有从字段里挪出来"
    primary = _block(phone, ".primaryAction {")
    # 两颗按钮平分第二行，输入框独占第一行。
    assert "50%" in attach and "50%" in primary


def test_the_dead_end_hints_carry_two_ways_out() -> None:
    """抖音 / YouTube / 小鹅通的说明本身没错，但屏幕上没有任何可以点的东西。

    手机上尤其明显：用户刚从抖音复制完链接切过来，读完之后唯一能做的事是
    把输入框清空。
    """
    platform = _code(PLATFORM)
    assert 'EXTENSION_ACTIONS: DetectedAction[] = ["paste", "file"]' in platform

    composer = _code(COMPOSER)
    notice = composer[composer.index("styles.blockNotice") :][:2000]
    assert '"粘贴字幕"' in notice or "粘贴字幕" in notice
    assert "选择文件" in notice
    assert 'onOpenDialog("paste")' in notice
    # 说明与提示不许重复同一句：出路写在按钮上，句子里就不再写一遍。
    detect_block = _block(platform, "export function detect")
    assert "请用「选择文件」" not in detect_block


def test_a_long_press_on_a_row_does_not_select_its_title() -> None:
    """触屏上长按一行会选中标题并弹出系统菜单，而这一行上真正该发生的事是
    打开详情或者点右侧那两颗按钮。"""
    css = _rules(_read(WORKBENCH_CSS))
    for selector in (".task {", ".taskTitle {"):
        body = _block(css, selector)
        # 标准属性和 -webkit- 前缀都要有：Safari 直到 17 才认不带前缀的那一支，
        # 而正则里 `(?<!-)` 保证「只留了前缀版」不会蒙混过关。
        assert re.search(r"(?<!-)user-select: none", body), selector
        assert "-webkit-user-select: none" in body, selector
        assert "-webkit-touch-callout: none" in body, selector
