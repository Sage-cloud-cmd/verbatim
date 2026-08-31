from html.parser import HTMLParser
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parents[1]
HTML_PATH = ROOT / "static/prototype-b3.html"
CSS_PATH = ROOT / "static/prototype-b3.css"
JS_PATH = ROOT / "static/prototype-b3.js"
REFERENCE_PATH = ROOT / "static/prototype-b3-reference.png"

HTML = HTML_PATH.read_text(encoding="utf-8")
CSS = CSS_PATH.read_text(encoding="utf-8")
JS = JS_PATH.read_text(encoding="utf-8")


class PrototypeParser(HTMLParser):
    VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}

    def __init__(self):
        super().__init__()
        self.ids = {}
        self.ancestors = {}
        self.visible_text = []
        self._hidden_depth = 0
        self._stack = []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if values.get("id"):
            self.ids[values["id"]] = (tag, values)
            self.ancestors[values["id"]] = [node_id for _, node_id in self._stack if node_id]
        if tag in {"script", "style"}:
            self._hidden_depth += 1
        if tag not in self.VOID_TAGS:
            self._stack.append((tag, values.get("id")))

    def handle_endtag(self, tag):
        if tag in {"script", "style"} and self._hidden_depth:
            self._hidden_depth -= 1
        for index in range(len(self._stack) - 1, -1, -1):
            if self._stack[index][0] == tag:
                del self._stack[index:]
                break

    def handle_data(self, data):
        if not self._hidden_depth:
            self.visible_text.append(data)


def parsed():
    parser = PrototypeParser()
    parser.feed(HTML)
    return parser


def css_hex_token(block, name):
    match = re.search(rf"--{re.escape(name)}:\s*(#[0-9a-fA-F]{{6}})", block)
    assert match, f"missing CSS token: {name}"
    return match.group(1)


def relative_luminance(color):
    channels = [int(color[index:index + 2], 16) / 255 for index in (1, 3, 5)]
    linear = [
        value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4
        for value in channels
    ]
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]


def contrast_ratio(first, second):
    light, dark = sorted(
        (relative_luminance(first), relative_luminance(second)), reverse=True
    )
    return (light + 0.05) / (dark + 0.05)


def test_b3_prototype_assets_are_isolated_and_local():
    for path in (HTML_PATH, CSS_PATH, JS_PATH, REFERENCE_PATH):
        assert path.is_file()
    assert '/static/prototype-b3.css' in HTML
    assert '/static/prototype-b3.js' in HTML
    assert '/static/prototype-b3-reference.png' in HTML
    assert "http://" not in HTML and "https://" not in HTML
    assert "@import" not in CSS


def test_b3_visual_anchor_preserves_confirmed_layout():
    parser = parsed()
    nodes = parser.ids
    assert nodes["prototype-workspace"][0] == "main"
    assert nodes["prototype-transcript-pane"][0] == "section"
    assert nodes["prototype-ai-pane"][0] == "section"
    assert nodes["player-frame"][1].get("aria-label") == "课程视频原型播放器"
    assert nodes["player-toggle"][1].get("aria-expanded") == "true"
    assert "--left-size: 43%" in CSS
    ratio_match = re.search(r"\.player-frame \{.*?aspect-ratio:\s*([0-9.]+)\s*/\s*([0-9.]+)", CSS, re.S)
    assert ratio_match
    ratio = float(ratio_match.group(1)) / float(ratio_match.group(2))
    assert 2.15 <= ratio <= 2.25
    assert "16 / 9" not in CSS
    assert "player-stage" in parser.ancestors["player-toggle"]
    assert "player-frame" not in parser.ancestors["player-toggle"]
    assert "gap: 8px" in CSS.split(".player-stage {", 1)[1].split("}", 1)[0]
    assert ".player-bookmark" in CSS
    assert "--accent: #c44b2f" in CSS


def test_b3_core_controls_have_semantic_state():
    nodes = parsed().ids
    assert nodes["prototype-divider"][1].get("role") == "separator"
    assert nodes["prototype-divider"][1].get("tabindex") == "0"
    assert nodes["prototype-divider"][1].get("aria-valuenow") == "43"
    assert nodes["play-toggle"][1].get("aria-pressed") == "false"
    assert nodes["play-toggle"][1].get("aria-label") == "播放视频"
    assert nodes["collapsed-play-toggle"][1].get("aria-label") == "播放视频"
    assert nodes["fullscreen-toggle"][1].get("aria-label") == "全屏预览"
    assert "volume-toggle" not in nodes
    assert nodes["media-progress"][1].get("aria-label") == "视频进度"
    assert nodes["toast"][1].get("aria-live") == "polite"
    assert nodes["message-list"][1].get("role") == "log"
    assert "required" in nodes["question"][1]


def test_b3_interaction_cycle_is_implemented_without_backend_calls():
    for marker in (
        "function setPlayerExpanded(expanded)",
        "function setPlaying(playing)",
        "function seek(seconds, revealPlayer = false)",
        "function installDivider()",
        "function setupTabs(buttonSelector, panelPrefix, afterActivate)",
        "function setMobilePane(pane)",
        "async function sharePrototype()",
        "function exportMarkdown()",
        "function installSummaryFeedback()",
        "function installQuestionPrototype()",
    ):
        assert marker in JS
    assert "URL.createObjectURL(blob)" in JS
    assert 'type: "text/markdown;charset=utf-8"' in JS
    assert 'button.setAttribute("aria-busy", "true")' in JS
    assert "fetch(" not in JS and "XMLHttpRequest" not in JS
    assert "playerStage.hidden = !state.playerExpanded" in JS
    assert 'button.setAttribute("aria-label", state.playing ? "暂停视频" : "播放视频")' in JS
    assert 'button.textContent = state.playing' not in JS


def test_b3_player_has_one_visible_control_layer():
    parser = parsed()
    text = "".join(parser.visible_text)
    assert HTML.count('class="player-controls"') == 1
    assert "静音" not in text
    assert "volume-toggle" not in HTML and "setMuted" not in JS
    assert "top: -38%" in CSS
    assert "background: rgba(21, 20, 18, .96)" in CSS
    assert "overflow: hidden" in CSS.split(".player-frame {", 1)[1].split("}", 1)[0]


def test_b3_tabs_support_roving_keyboard_focus():
    nodes = parsed().ids
    for node_id in (
        "left-tab-transcript",
        "left-tab-subtitles",
        "left-tab-chapters",
        "ai-tab-notes",
        "ai-tab-ask",
        "ai-tab-map",
    ):
        assert nodes[node_id][1].get("role") == "tab"
    assert 'event.key === "ArrowRight"' in JS
    assert 'event.key === "ArrowLeft"' in JS
    assert 'event.key === "Home"' in JS
    assert 'event.key === "End"' in JS


def test_b3_mobile_and_reduced_motion_contract():
    assert "@media (max-width: 760px)" in CSS
    assert "grid-template-columns: 1fr 1fr" in CSS
    assert "body.mobile-pane-ai .left-pane" in CSS
    assert "body.mobile-pane-ai .right-pane" in CSS
    assert "overflow-x: hidden" in CSS
    assert "@media (prefers-reduced-motion: reduce)" in CSS
    assert "min-height: 100dvh" in CSS
    assert "h-screen" not in CSS


def test_b3_desktop_shell_uses_non_collapsing_viewport_gutter():
    body_match = re.search(r"\nbody \{\n  min-height: 100dvh;(.*?)\n\}", CSS, re.S)
    assert body_match
    body_block = body_match.group(1)
    shell_block = CSS.split(".prototype-shell {", 1)[1].split("}", 1)[0]
    mobile_css = CSS.split("@media (max-width: 760px)", 1)[1]
    assert "padding: 14px" in body_block
    assert "overflow: hidden" in body_block
    assert "width: 100%" in shell_block
    assert "height: calc(100dvh - 28px)" in shell_block
    assert "min-height: min(620px, calc(100dvh - 28px))" in shell_block
    assert "margin: 0" in shell_block
    assert "margin: 14px" not in shell_block
    assert "body {\n    padding: 0" in mobile_css


def test_b3_mobile_primary_touch_targets_are_at_least_40px():
    mobile_css = CSS.split("@media (max-width: 760px)", 1)[1].split(
        "@media (max-width: 420px)", 1
    )[0]
    assert ".topbar-actions .button {\n    min-height: 44px" in mobile_css
    assert ".brand {\n    min-height: 44px" in mobile_css
    assert ".mobile-pane-switch button {\n    min-width: 0;\n    min-height: 44px" in mobile_css
    assert ".player-icon-button {\n    min-width: 40px;\n    min-height: 40px" in mobile_css
    assert ".player-bookmark {\n    min-width: 108px;\n    min-height: 40px" in mobile_css
    assert ".tool-button {\n    flex: 0 0 auto;\n    min-height: 40px" in mobile_css
    assert ".ai-actions select {\n    min-width: 0;\n    height: 44px" in mobile_css
    assert ".ai-actions .button {\n    min-height: 44px" in mobile_css
    assert ".composer .button {\n    min-height: 44px" in mobile_css
    assert ".time-evidence,\n  .action-system > li > button {\n    min-height: 40px" in mobile_css
    assert ".player-controls .media-progress {\n    min-width: 38px;\n    height: 40px" in mobile_css
    assert "input[type=\"range\"]::-webkit-slider-runnable-track {\n  height: 4px" in CSS
    compact_mobile_css = CSS.split("@media (max-width: 420px)", 1)[1]
    assert ".brand {\n    min-width: 44px;\n    justify-content: center" in compact_mobile_css


def test_b3_primary_button_contrast_meets_wcag_aa():
    light_root = CSS.split(":root {", 1)[1].split("}", 1)[0]
    dark_root = CSS.split(':root[data-theme="dark"] {', 1)[1].split("}", 1)[0]
    for root in (light_root, dark_root):
        text = css_hex_token(root, "primary-text")
        assert contrast_ratio(css_hex_token(root, "accent"), text) >= 4.5
        assert contrast_ratio(css_hex_token(root, "accent-hover"), text) >= 4.5


def test_b3_has_complete_light_and_dark_theme_tokens():
    assert ':root[data-theme="dark"]' in CSS
    assert 'color-scheme: dark' in CSS
    assert 'window.localStorage.setItem(THEME_KEY, resolved)' in JS
    assert 'matchMedia("(prefers-color-scheme: dark)")' in JS
    assert 'name="color-scheme" content="light dark"' in HTML


def test_b3_visible_copy_has_no_long_dash_characters():
    text = "".join(parsed().visible_text)
    assert "—" not in text
    assert "–" not in text
