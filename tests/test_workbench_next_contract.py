"""/next 工作台的视觉与资产契约。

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
