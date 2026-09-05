"""/next 详情页转录工具（T3b：搜索 / 翻译 / 智能分段）的契约测试。

只钉「改错了不会报错、只会悄悄跑偏」的那一类：

  1. 命中标记走 React，不再用 TreeWalker 就地改文本节点（审计 H4）
  2. 逐句装饰器是稳定引用，「当前第几处」不进渲染路径（否则上百段一起重渲染）
  3. 翻译按批增量回填，批次循环里没有任何整棵树重建（审计 H1）
  4. `translation_generation` 并发保护与两项省钱优化原样保留（审计 §3.4）
  5. 译文显隐挂在常驻宿主上，不藏进会消失的菜单（审计 B4）
  6. 搜索保留 debounce / 输入法组字保护 / 两级 Esc / ⌘F / 带快捷键的 aria-label
  7. 反馈只有 Toast + 内联，没有 confirm / prompt / alert（审计 C）
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "frontend" / "src" / "transcript"
TOOLS = SRC / "TranscriptTools.tsx"
SEARCH_HOOK = SRC / "useTranscriptSearch.tsx"
SEARCH_PURE = SRC / "search.ts"
TRANSLATE_HOOK = SRC / "useTranslation.ts"
TRANSLATE_PURE = SRC / "translate.ts"
PANEL = SRC / "TranscriptPanel.tsx"
LEGACY_JS = ROOT / "static" / "detail.js"


def _code(path: Path) -> str:
    """去掉注释。注释里为了说明老代码干了什么会原样引用它，那不是回归。"""
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"(?<![:'\"])//[^\n]*", "", text)


def _t3b_files() -> list[Path]:
    return [TOOLS, SEARCH_HOOK, SEARCH_PURE, TRANSLATE_HOOK, TRANSLATE_PURE, PANEL]


# ── 1. 命中标记走 React ─────────────────────────────────────────────────


def test_hits_are_rendered_by_react_not_by_walking_the_dom() -> None:
    """老实现用 TreeWalker 把命中的文本节点就地换成 <mark>（审计 H4）。

    那些文本节点由 React 管理；换掉之后 React 手里的 fiber 与真实 DOM 对不上，
    下一次重渲染（轮询、译文回填）就会出乱子。
    """
    assert "createTreeWalker" in LEGACY_JS.read_text(encoding="utf-8"), "老实现的做法变了，本测试的前提要重看"
    for path in _t3b_files():
        code = _code(path)
        assert "createTreeWalker" not in code, f"{path.name} 又去走 DOM 打标记了"
        assert "replaceWith" not in code, f"{path.name} 在就地替换 React 管理的节点"
        assert ".innerHTML" not in code, f"{path.name} 用 innerHTML 写命中标记"
    # <mark> 是渲染出来的，data-hit 是它在 DOM 里的身份。
    hook = _code(SEARCH_HOOK)
    assert "<mark" in hook and "data-hit=" in hook


def test_current_hit_is_a_dom_attribute_not_a_react_prop() -> None:
    """「当前是第几处」若进 props，一条 1000 句的转录每按一次 Enter 就重渲染上百段。"""
    hook = _code(SEARCH_HOOK)
    assert 'setAttribute("data-current", "true")' in hook
    assert 'removeAttribute("data-current")' in hook
    # 装饰器只跟搜索词走：依赖数组里只能有 query。
    match = re.search(r"useMemo<SentenceDecorator>\(.*?\}, \[([^\]]*)\]\)", hook, flags=re.S)
    assert match, "找不到逐句装饰器的 useMemo"
    assert [dep.strip() for dep in match.group(1).split(",") if dep.strip()] == ["query"]


def test_search_hits_are_computed_from_text_not_from_painted_dom() -> None:
    """正文用了 content-visibility：视野外的段落不绘制，扫 DOM 会漏掉它们的命中。"""
    pure = _code(SEARCH_PURE)
    assert "export function collectHits" in pure
    assert "document" not in pure, "搜索的纯数据层不许碰 DOM"


# ── 2. 翻译：增量回填与并发保护 ─────────────────────────────────────────


def test_translation_writes_back_one_field_and_never_rebuilds_the_tree() -> None:
    """审计 H1：老实现在 16 条一批的循环里每批都 renderSegments() 一次。"""
    legacy = LEGACY_JS.read_text(encoding="utf-8")
    assert "renderSegments(state.task.segments" in legacy, "老实现的做法变了，本测试的前提要重看"

    code = _code(TRANSLATE_HOOK)
    # 每批只打一个补丁，且补丁里不许出现 segments / paragraphs。
    body = code[code.index("for (const step of"):]
    patch = re.search(r"patchTask\(client, taskId, \{(.*?)\}\);", body, flags=re.S)
    assert patch, "批次循环里找不到增量回填"
    fields = {line.split(":")[0].strip() for line in patch.group(1).splitlines() if ":" in line}
    assert fields == {"translations", "translation_lang", "translation_generation"}, fields
    assert "segments:" not in patch.group(1)
    assert "paragraphs:" not in patch.group(1)


def test_translation_generation_guards_concurrency_on_both_sides() -> None:
    """切语言时上一批还在飞：服务端靠 generation 拒写，客户端靠取消令牌丢弃。"""
    code = _code(TRANSLATE_HOOK)
    assert "newTranslationGeneration()" in code, "每一轮必须有自己的 generation"
    assert "begin: !began" in code, "只有整轮第一批 begin_translation=true"
    # await 之后必须先看取消令牌，再决定写不写。
    assert code.count("if (token.cancelled) return;") >= 3
    after_await = code[code.index("await translateBatch("):]
    cancel_at = after_await.index("if (token.cancelled) return;")
    patch_at = after_await.index("patchTask(")
    assert cancel_at < patch_at, "在检查取消之前就把结果写进了页面"


def test_translation_keeps_the_two_cost_saving_shortcuts() -> None:
    """同语言短路与缓存复用都是省钱的，丢掉不会报错，只会多花模型调用。"""
    code = _code(TRANSLATE_HOOK)
    assert "result.skipped" in code, "同语言短路（服务端 skipped）没有处理"
    pure = _code(TRANSLATE_PURE)
    assert "export function planTranslation" in pure
    assert "cached" in pure, "整批已翻好时要跳过，不能重发"


def test_translation_visibility_is_gated_on_the_language() -> None:
    """切到日语却挂着一整篇英文译文，是老实现处理过、不能丢的一条。"""
    pure = _code(TRANSLATE_PURE)
    assert "export function translationVisible" in pure
    assert "storedLang === selectedLang" in pure
    assert "translationVisible(" in _code(PANEL), "面板必须走这个判定，不能只看 translation_visible"


def test_translation_does_not_override_an_explicit_hide(  ) -> None:
    """审计 K2：老实现拿到首批译文就强制展开，覆盖用户刚做的「隐藏」决定。"""
    code = _code(TRANSLATE_HOOK)
    assert "hiddenByUser" in code
    assert "!hiddenByUser.current" in code


# ── 3. 常驻宿主上的 in-flight 保护（审计 B4）───────────────────────────


def test_translation_visibility_toggle_is_not_inside_a_menu() -> None:
    """老代码给按钮加了 disabled，但按钮随菜单一起消失，保护为零。"""
    code = _code(TOOLS)
    toggle_at = code.index("translation.toggleVisible")
    # 从这颗按钮往前找最近的菜单开闭标记：它不能被 DropdownMenu 包着。
    before = code[:toggle_at]
    # 只数 <DropdownMenu> 本身，不数 <DropdownMenuItem> 这类子项。
    opened = len(re.findall(r"<DropdownMenu[\s>]", before))
    assert opened == before.count("</DropdownMenu>"), "译文显隐按钮长在菜单里了"
    assert "loading={translation.visibilityPending}" in code, "切换中必须真的点不动"


def test_one_shot_actions_go_through_use_async_action() -> None:
    code = _code(TOOLS)
    assert "useAsyncAction(" in code
    assert "loading={smart.pending}" in code, "智能分段要有加载态"
    assert "requestSmartParagraphs(" in code


# ── 4. 搜索交互：老实现里做对了的部分一条都不许退化 ────────────────────


def test_search_keeps_the_debounce_and_the_ime_guard() -> None:
    hook = _code(SEARCH_HOOK)
    assert "SEARCH_DEBOUNCE_MS = 140" in hook, "老实现是 140ms，改动要有理由"
    # 三重判定：标志位 / isComposing / keyCode 229。
    assert "composing.current" in hook
    assert "native.isComposing" in hook
    assert "native.keyCode === 229" in hook
    assert "onCompositionStart" in hook and "onCompositionEnd" in hook
    # 组字期间一个字都不搜。
    assert "if (composing.current) return;" in hook


def test_escape_is_two_levels() -> None:
    """有搜索词先清空并留在搜索态，已经空了才退出。一级 Esc 会让手一抖就丢掉整条搜索。"""
    hook = _code(SEARCH_HOOK)
    match = re.search(
        r'if \(event\.key === "Escape"\) \{(.*?)\n      \}', hook, flags=re.S
    )
    assert match, "找不到 Esc 分支"
    branch = match.group(1)
    assert "if (event.currentTarget.value) clear();" in branch
    assert "else closeSearch();" in branch
    assert "event.stopPropagation();" in branch, "不能冒到全局 Esc 去关别的东西"


def test_enter_and_shift_enter_step_through_hits() -> None:
    hook = _code(SEARCH_HOOK)
    assert "goto(event.shiftKey ? -1 : 1)" in hook


def test_cmd_f_is_taken_over() -> None:
    """浏览器原生查找不认识我们的命中计数，也跳不进折叠段落里被裁掉的行。"""
    hook = _code(SEARCH_HOOK)
    assert 'event.key !== "f" && event.key !== "F"' in hook
    assert "event.preventDefault();" in hook
    assert 'document.addEventListener("keydown"' in hook


def test_every_search_button_states_its_shortcut() -> None:
    tools = _code(TOOLS)
    for label in (
        "在转录里搜索（⌘F）",
        "退出搜索（Esc）",
        "上一处命中（Shift+Enter）",
        "下一处命中（Enter）",
        "清空搜索词（Esc）",
    ):
        assert label in tools, f"少了一个带快捷键的 aria-label：{label}"


def test_hit_navigation_expands_the_collapsed_paragraph() -> None:
    """命中落在折叠段落里时不展开，用户看到「3/18」却什么也没变。"""
    hook = _code(SEARCH_HOOK)
    assert "reveal(currentRow);" in hook
    assert "revealSegment" in _code(PANEL), "转录视图要走 T3a 的 revealSegment"


# ── 5. 全站约定 ────────────────────────────────────────────────────────


def test_no_native_dialogs_anywhere_in_t3b() -> None:
    """老实现的自定义翻译语言用的是 window.prompt（审计 C）。"""
    assert "window.prompt(" in LEGACY_JS.read_text(encoding="utf-8"), "前提要重看"
    for path in _t3b_files():
        code = _code(path)
        for banned in ("window.confirm(", "window.prompt(", "window.alert(", "alert("):
            assert banned not in code, f"{path.name} 用了原生弹窗：{banned}"


def test_custom_language_is_cleaned_the_same_way_as_the_server() -> None:
    """服务端 normalize_target_lang 压成单行并截到 24 字后直接写进 system prompt。"""
    server = (ROOT / "videotranscriber" / "services" / "content.py").read_text(encoding="utf-8")
    assert "def normalize_target_lang" in server
    assert "raw[:24]" in server, "服务端的截断长度变了，前端要跟着改"
    pure = _code(TRANSLATE_PURE)
    assert "slice(0, 24)" in pure


def test_font_sizes_come_from_the_token_scale_only() -> None:
    css = re.sub(r"/\*.*?\*/", "", (SRC / "transcript.module.css").read_text(encoding="utf-8"), flags=re.S)
    for value in re.findall(r"font-size:\s*([^;]+);", css):
        assert value.strip().startswith("var(--fs-"), f"字号没走字阶：{value.strip()}"
