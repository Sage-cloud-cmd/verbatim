"""/next 工作台的视觉与资产契约。

钉的都是「改错了不会报错、只会悄悄跑偏」的那一类：

  1. 亮色状态色是 v3 效果图的定案值，且只在 tokens.css 里出现一次
  2. tokens.css 的两处暗色块必须逐行一致（文件抬头自己写着这条规则，
     但没有任何东西在守它；暗色版正在并行设计，最容易在这里漏改一处）
  3. /next 系列页面用自己的站点图标，**不动** static/favicon.svg —— 那一张
     还在给老页面用，换掉会直接影响线上
  4. 主按钮是墨色面而不是品牌色实填充，而且只有一处实现
  5. 完成通知的偏好键与旧工作台**同一个**，否则两边各存各的、互相看不见
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOKENS = ROOT / "frontend" / "src" / "design" / "tokens.css"
BUILD_DIR = ROOT / "static" / "app"
NEXT_FAVICON = "brand-turn.svg"

# v3 效果图定案的亮色状态色。改这张表等于改视觉定案，必须是有意的。
#
# 唯一一次有意的改动：--state-processing 从 v3 的 #c0793c 深了一档到 #a5642e。
# 理由是实测——那一档琥珀做进度弧时对环轨道只有 2.42:1、做进度条对轨道 2.62:1，
# 都低于图形元素 3:1 的门槛，而轨道再淡下去就看不见了，只能让弧本身深一档。
# 深化后分别是 3.37:1 / 3.67:1，色相不变、四个状态的语义关系不变
#（processing 仍是四个里唯一的暖琥珀，仍比 failed 退后、比 pending 靠前）。
V3_LIGHT_STATE_COLORS = {
    "--state-pending": "#7c858b",
    "--state-pending-ink": "#575f65",
    "--state-pending-bg": "#f1f3f4",
    "--state-processing": "#a5642e",
    "--state-processing-ink": "#8a5416",
    "--state-processing-bg": "#f7ede0",
    "--state-success": "#4c7a5b",
    "--state-success-ink": "#3c6449",
    "--state-success-bg": "#e7efe9",
    "--state-failed": "#b23a31",
    "--state-failed-ink": "#8a2b22",
    "--state-failed-bg": "#fadfd9",
    "--state-failed-solid": "#a8352c",
    "--state-failed-on": "#fff6f3",
    "--state-failed-tint": "#fef6f3",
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


def test_light_state_colors_match_the_confirmed_v3_values() -> None:
    declarations = _declarations(_light_block(TOKENS.read_text(encoding="utf-8")))
    for name, expected in V3_LIGHT_STATE_COLORS.items():
        assert declarations.get(name, "").lower() == expected, name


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
        for value in V3_LIGHT_STATE_COLORS.values():
            assert value not in text.lower(), f"{module.name} 写死了状态色 {value}"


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
    legacy = ROOT / "static" / "favicon.svg"
    assert legacy.is_file()
    # 老页面仍然引用它；/next 换图标不能顺手动这张。
    for name in ("index.html", "login.html", "detail.html", "admin.html"):
        assert '/static/favicon.svg' in (ROOT / "static" / name).read_text(encoding="utf-8")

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


# ── 主按钮：墨色面，且只有一处实现 ────────────────────────────────────────
BUTTON_CSS = ROOT / "frontend" / "src" / "components" / "Button.module.css"
WORKBENCH_CSS = ROOT / "frontend" / "src" / "workbench" / "workbench.module.css"


def _rules(css: str) -> str:
    """去掉注释，只留真正生效的声明。"""
    return re.sub(r"/\*.*?\*/", "", css, flags=re.S)


def _rule_body(css: str, selector: str) -> str:
    match = re.search(re.escape(selector) + r"\s*\{([^}]*)\}", _rules(css))
    assert match, f"找不到规则 {selector}"
    return match.group(1)


def test_primary_button_is_an_ink_surface_not_a_brand_fill() -> None:
    """品牌琥珀底 + 近白字实测 3.40:1，低于正文 4.5 的门槛。

    主按钮必须是墨色面（--text-primary 底 / --text-inverse 字，14.93:1）。
    这两个 token 在暗色下自动互换，所以只钉 token 名，不钉具体色值。
    """
    body = _rule_body(BUTTON_CSS.read_text(encoding="utf-8"), ".primary")
    assert "background: var(--text-primary)" in body, body
    assert "color: var(--text-inverse)" in body, body
    assert "--brand-primary" not in body, "主按钮又回到品牌色实填充了"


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


# ── 完成通知：偏好键必须与旧工作台一致 ────────────────────────────────────
def test_completion_notice_reuses_the_legacy_preference_key() -> None:
    """新旧工作台在同一个域名下共享 localStorage。

    键不一样就会出现「在旧版关掉通知、新版照样弹」——用户会认为开关坏了。
    """
    legacy = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
    legacy_key = re.search(r"NOTIFY_KEY\s*=\s*'([^']+)'", legacy)
    assert legacy_key, "旧工作台的通知偏好键找不到了，先确认它是不是改名了"

    new = (ROOT / "frontend" / "src" / "workbench" / "useCompletionNotice.ts").read_text(
        encoding="utf-8"
    )
    assert f'NOTIFY_KEY = "{legacy_key.group(1)}"' in new, (
        f"新工作台必须沿用旧键 {legacy_key.group(1)}"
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
