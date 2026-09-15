"""/next 详情页转录工具（T3b：搜索 / 翻译 / 智能分段）的契约测试。

只钉「改错了不会报错、只会悄悄跑偏」的那一类：

  1. 命中标记走 React，不再用 TreeWalker 就地改文本节点（审计 H4）
  2. 逐句装饰器是稳定引用，「当前第几处」不进渲染路径（否则上百段一起重渲染）
  3. 翻译按批增量回填，批次循环里没有任何整棵树重建（审计 H1）
  4. `translation_generation` 并发保护与两项省钱优化原样保留（审计 §3.4）
  5. 译文显隐挂在常驻宿主上，不藏进会消失的菜单（审计 B4）
  6. 搜索保留 debounce / 输入法组字保护 / 两级 Esc / ⌘F / 带快捷键的 aria-label
  7. 反馈只有 Toast + 内联，没有 confirm / prompt / alert（审计 C）
  8. 面板头那一行**任何宽度下都是同一排图标**：没有一条容器查询改它的形状，
     语言角标无条件渲染，快捷键在菜单里（不靠 hover），句数搬去了顶栏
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
    # 老实现（static/detail.js 的 markHits，已删除）用的就是 createTreeWalker。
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
    # 老实现（static/detail.js，已删除）每批都调一次 renderSegments()，
    # 整棵转录树重建 N/16 次。新版每批只打一个增量补丁。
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
    """智能分段搬进了 ⋯ 菜单，但「进行中点不动」这条保护一步都不许少。

    它现在是一个勾选项：勾选态就是「当前已是 AI 分段」，disabled 承担防重复。
    """
    code = _code(TOOLS)
    assert "useAsyncAction(" in code
    assert "requestSmartParagraphs(" in code
    assert "disabled={!usable || smart.pending}" in code, "智能分段进行中必须真的点不动"
    assert "smart.pending ?" in code, "进行中要有一句看得见的说法"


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


# ── 4b. 版面：三行合成一行 ─────────────────────────────────────────────


def test_the_tools_live_in_the_panel_head_not_in_a_second_bar() -> None:
    """原来左栏顶上叠着三行「不是内容」的东西，正文只剩九句话。

    面板头（tab + 计数）、粘在正文上沿的指挥条、以及一行键盘说明——三行说的都是
    同一块内容的事。合并之后正文多出的高度是实打实的：这条测试钉的是「工具确实
    长在面板头里」，而不是又悄悄长回一条独立的工具条。
    """
    panel = _code(PANEL)
    # 加载中的外壳也有一个面板头（只放 tab），要看的是拿到内容之后那一个。
    loaded = panel[panel.index("function LoadedTranscript") :]
    head = loaded[loaded.index("<PanelHead>") : loaded.index("</PanelHead>")]
    assert "<TranscriptTools" in head, "工具必须渲染在面板头里"
    assert "<PanelTabs" in head
    assert "headCount" not in head, "句数已经搬去顶栏了，不该再回到这一行抢宽度"

    css = (SRC / "transcript.module.css").read_text(encoding="utf-8")
    assert ".commandBar" not in css, "那条粘在正文上沿的指挥条不该再有样式留着"
    # 正文**上沿**不许再粘任何东西（那条指挥条就是这么吃掉三行高度的）。
    # 底部那条 .actionBar 是另一回事：它跟着「选中的那一句」走，不占正文上沿，
    # 也不常驻——所以这里只禁 top，不禁 sticky 本身。
    sticky_rules = [
        (selector, body)
        for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", re.sub(r"/\*.*?\*/", "", css, flags=re.S))
        if "position: sticky" in body
    ]
    for selector, body in sticky_rules:
        assert re.search(r"\bbottom:", body), f"{selector.strip()} 粘在了正文上沿"
        assert not re.search(r"\btop:", body), f"{selector.strip()} 粘在了正文上沿"

    # 面板头只有一行：不允许 flex-wrap 把它撑成两行。
    block = css[css.index(".headTools {") :]
    block = block[: block.index("}")]
    assert "flex-wrap" not in block


def test_the_keyboard_hint_stays_reachable_for_screen_readers() -> None:
    """看得见的那一份说明搬进了 ⋯ 菜单，但 aria-describedby 的落点必须还在。

    菜单是给眼睛看的；读屏用户是顺着正文读下来的，不会先去翻一张菜单。
    所以正文里那段 srOnly 文本仍然是**唯一**保证「键盘怎么用」讲得清的地方。
    """
    document = _code(SRC / "TranscriptDocument.tsx")
    assert 'aria-describedby="transcript-keys"' in document
    assert 'id="transcript-keys"' in document

    css = re.sub(r"/\*.*?\*/", "", (SRC / "transcript.module.css").read_text(encoding="utf-8"), flags=re.S)
    rule = re.search(r"(\.srOnly,\s*\.keyHint|\.keyHint,\s*\.srOnly)\s*\{([^}]*)\}", css)
    assert rule, "keyHint 必须与 srOnly 共用同一段实现，别各写一份"
    assert "clip-path: inset(50%)" in rule.group(2)

    # 只列这个平台真做得到的键：能力标志取自 seek 契约，不在这里重判平台。
    tools = _code(TOOLS)
    assert "usePlayback()" in tools
    assert "if (canControl) rows.push" in tools
    assert "if (canNudge) {" in tools


# ── 4c. 这一行只有一种形态 ─────────────────────────────────────────────
#
# 上一版按容器宽度分五档降级（627 / 587 / 550 / 464 / 335px）：句数、「翻译」
# 二字、译文与分段的标签、键盘按钮、语言角标依次消失。左栏本来就是让用户拖的
# （32%–58%），于是拖一次分栏这一行要变五次形状——用户的原话是「每缩小一点就
# 变换个形态，很不流畅，也不跟手」。
#
# 降级本身没写错，错在**这一行不该有第二种形态**：宽度是连续的，形态是离散的，
# 两者一挂钩，手就跟不上。下面这几条钉的就是「只有一种形态」这件事本身。

HEAD_ROW_PARTS = ("headTools", "tool", "toolText", "headTabs", "langBadge")

# 会改变「长什么样、占多宽」的属性。改这几样等于换一种形态。
RESHAPING = ("display", "width", "visibility", "flex", "padding", "margin", "gap", "font-size")


def _transcript_css() -> str:
    """转录样式表，**剥掉注释**。

    注释里为了讲清楚「上一版把这条规则锁在 @container 里」会原样写出
    `@container`，那是说明，不是规则。不剥注释就会把自己的墓志铭当成尸体。
    """
    raw = (SRC / "transcript.module.css").read_text(encoding="utf-8")
    return re.sub(r"/\*.*?\*/", "", raw, flags=re.S)


def _rules(css: str) -> list[tuple[str, str]]:
    return re.findall(r"([^{}]+)\{([^{}]*)\}", css)


def test_no_container_query_reshapes_the_head_row() -> None:
    """容器宽度不许改这一行的形状。

    钉的不是「一条容器查询都不许有」——段落版式将来要用是它的自由——而是
    「面板头那一行的形状与容器宽度无关」。拖分栏时容器宽度是连续变化的，
    凡是按阈值切换的形态都会在拖动中途「啪」地跳一下。
    """
    raw = (SRC / "transcript.module.css").read_text(encoding="utf-8")
    assert "@container" in raw, (
        "文件里连注释都不再提 @container 了。这条测试的做法是「先剥注释再看规则」，"
        "注释没了说明有人动过那段说明，先确认做法是不是也换了"
    )
    css = _transcript_css()
    for head, block in re.findall(r"@container([^{]*)\{(.*?)\n\}", css, flags=re.S):
        for selectors, body in _rules(block):
            hit = set(re.findall(r"\.([A-Za-z][\w-]*)", selectors)) & set(HEAD_ROW_PARTS)
            if not hit:
                continue
            for prop in RESHAPING:
                assert not re.search(rf"(^|;|\s){prop}\s*:", body), (
                    f"@container{head.strip()} 又按容器宽度改 {sorted(hit)} 的 {prop} 了"
                )


def test_the_head_row_is_one_row_of_icons_and_nothing_else() -> None:
    """全名由 aria-label 与 Tooltip 承担，一个像素都不占。

    分档降级的那几个「可以被扔掉的标签」跟着降级链一起没了：它们存在的唯一
    理由就是「宽的时候显示、窄的时候藏」，而那正是这次要修掉的东西。
    """
    code = _code(TOOLS)
    css = _transcript_css()
    for gone in ("toolText", "translateWord", "keysButton", "headCount"):
        assert f"styles.{gone}" not in code, f"{gone} 又回到这一行上了"
        assert f".{gone}" not in css, f"{gone} 的样式还留着，等着有人再把它用起来"


def test_the_language_badge_is_rendered_unconditionally() -> None:
    """角标说的是「点下去会翻成什么」「已经翻了几句」——那是状态，不是标签。

    翻译按钮的两种形态（待翻译、翻译中）各有一枚，且都不许被条件包起来：
    「🌐 中 ▾」读得出「翻译成中文」，「🌐 ▾」读不出。
    """
    code = _code(TOOLS)
    # 三种形态，不是两种：**空操作态**是本次新增的（审计 V）——目标语言与转录
    # 本身相同时，那颗按钮不再发一次注定什么也不做的请求，而是直接打开语言菜单。
    # 它同样要带角标：读者要看的正是「现在选的是哪一种语言」。
    assert code.count("<span className={styles.langBadge}") == 3, (
        "翻译按钮的三种形态（待翻译、翻译中、空操作）各要有一枚角标"
    )
    assert not re.search(r"(\?|&&)\s*\(?\s*<span className=\{styles\.langBadge\}", code), (
        "角标被条件包住了：它是状态，任何时候都得在"
    )
    assert "{badge}" in code, "待翻译那一枚要显示目标语言"
    assert "translation.progress?.done" in code, "翻译中那一枚要显示 12/80"


def test_the_shortcuts_are_in_the_menu_not_in_a_hover_bubble() -> None:
    """键盘说明原先挂在一颗按钮的 hover 气泡上，触屏根本没有 hover。

    那份说明在触屏上从来就没出现过。进菜单是严格更好的：鼠标、键盘、手指
    三种人都够得着，而且不占版面。
    """
    code = _code(TOOLS)
    at = code.index("<KeyboardKeys")
    before = code[:at]
    opened = len(re.findall(r"<DropdownMenu[\s>]", before))
    assert opened == before.count("</DropdownMenu>") + 1, "快捷键不在一张打开着的菜单里"
    assert before.count("<Tooltip") == before.count("</Tooltip>"), (
        "快捷键又回到 hover 气泡里了——触屏上那等于没有"
    )


def test_search_mode_hides_the_tabs_at_every_width() -> None:
    """开搜索是用户自己按下去的一次表态，不是版面按宽度替他做的决定。

    上一版把这条规则锁在 `@container (max-width: 600px)` 里：宽窗口下按搜索
    得到「tab 与搜索框挤在一起」，窄窗口下得到「tab 消失」——同一个键两种结果。
    """
    css = _transcript_css()
    match = re.search(r"\.searchOpen\s+\.headTabs\s*\{([^}]*)\}", css)
    assert match, "找不到「搜索态藏 tab」这条规则"
    assert "display: none" in match.group(1)
    # 必须长在文件顶层。判据：这条规则之前的花括号是配平的——只要它被任何
    # @media / @container 包着，前面就会多出一个没闭合的 {。
    before = css[: match.start()]
    assert before.count("{") == before.count("}"), (
        "这条规则被包进了某个 @media / @container：同一个键又要有两种结果了"
    )


def test_the_segment_count_lives_in_the_top_bar() -> None:
    """「64 句」是这条任务的事实，不是这块内容的控件。

    它原先钉在面板头上，于是每次拖分栏都要跟这一行的控件抢宽度，而它一个像素
    的操作都不承担。搬进顶栏那条「已完成 · 本地文件 · 8 分钟 · 64 句」之后，
    面板头只剩操作，一行到底不必再为它让位。
    """
    top = _code(ROOT / "frontend" / "src" / "detail" / "DetailTopBar.tsx")
    assert "{task.segments.length} 句" in top, "顶栏副标题里找不到句数"
    panel = _code(PANEL)
    assert "句</" not in panel.replace("逐句</", ""), "句数又长回面板头了"


def test_every_icon_only_tool_carries_a_tooltip_and_a_name() -> None:
    """图标按钮的全名要同时给两拨人：读屏走 aria-label，鼠标走 Tooltip。

    两处刻意用**同一个**表达式，不写两遍字面量——写两遍就会有一天只改一处。
    """
    code = _code(TOOLS)
    for tip, aria in (
        ("content={searchLabel}", "aria-label={searchLabel}"),
        ("content={`翻译成${label}`}", "aria-label={`翻译成${label}`}"),
        ("content={stopLabel}", "aria-label={stopLabel}"),
        (
            'content={translation.visible ? "隐藏译文" : "显示译文"}',
            'aria-label={translation.visible ? "隐藏译文" : "显示译文"}',
        ),
    ):
        assert tip in code, f"少了一个提示气泡：{tip}"
        assert aria in code, f"少了一个可及名字：{aria}"
    # 一颗都不许漏：每颗 iconOnly 按钮往后 400 字符内必须出现 aria-label。
    # 菜单触发器只给 aria-label 不套 Tooltip（两层 Radix 的 asChild 会互相吃掉
    # props），所以这里问的是「有没有名字」，不是「有没有气泡」。
    for match in re.finditer(r"\biconOnly\b", code):
        window = code[match.start() : match.start() + 400]
        assert "aria-label" in window, f"有一颗 iconOnly 按钮没有名字：{window[:120]!r}"


def test_the_paragraph_mode_shows_its_state_inside_the_menu() -> None:
    """「当前用的是 AI 分段还是本地分段」是一句状态，不能只靠一个 6px 的小圆点。

    做成勾选项之后这句状态由 aria-checked 说，读屏与色盲用户拿到的信息一样，
    而且不占版面。
    """
    code = _code(TOOLS)
    assert "<DropdownMenuCheckboxItem" in code
    assert "checked={aiParagraphs}" in code, "勾选态就是「当前已是 AI 分段」"
    assert "当前：AI 语义分段" in code and "当前：本地算法分段" in code


# ── 5. 全站约定 ────────────────────────────────────────────────────────


def test_no_native_dialogs_anywhere_in_t3b() -> None:
    """老实现的自定义翻译语言用的是 window.prompt（static/detail.js，已删除；审计 C）。"""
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


def test_the_translate_button_is_never_a_no_op_in_the_default_state() -> None:
    """审计 V：一条中文转录 + 默认目标语言 zh，点「翻译」会真的发一次
    `POST /api/tasks/{id}/translate`，2.5 秒后回一句「转录本身就是简体中文，
    没有调用翻译模型」。

    也就是说：**这一页最常见的那一种状态下，那颗按钮是一颗空操作按钮**——
    用户按下去、等了两秒半、被告知什么也没发生。改成直接打开语言菜单，
    把他送到真正该做的那一步。
    """
    pure = _code(TRANSLATE_PURE)
    assert "export function sameLanguage" in pure
    assert '"zh"' in pure and "hant" in pure, (
        "简繁之间是真的要翻的，不能算作同一种语言"
    )
    code = _code(TOOLS)
    assert "sameLanguage(task.language, lang)" in code
    assert "noop ? (" in code, "空操作态要有自己的一支，而不是照旧发请求"
    body = TOOLS.read_text(encoding="utf-8")
    assert "选择要翻译成的语言" in body, "无障碍名要说清这一颗此刻做什么"
    assert "这条转录本身就是" in body, "菜单里要解释为什么它变了"
    # 两个触发器共用同一份菜单内容：各写一份就会出现「换语言的入口有两种内容」。
    assert code.count("languageMenu}") == 2 and "const languageMenu = (" in code


def test_the_follow_switch_is_a_long_term_setting_not_the_yield_state() -> None:
    """跟随有两件事，混成一件就会互相踩：

      让位     「我现在在自己翻，别动我」——按一下「回到播放处」就结束（会话内）
      长期开关 「我从来不要页面自己滚」——写进偏好，跨会话有效

    合成一个之后，用户滚一次就等于永久关掉了跟随，而他只是想往回看一眼。
    """
    code = _code(TOOLS)
    assert "followEnabled" in code and "onFollowEnabled" in code
    assert "DropdownMenuCheckboxItem" in code
    body = TOOLS.read_text(encoding="utf-8")
    assert "跟随播放滚动" in body
    panel = _code(PANEL)
    assert "followEnabled && !yielded" in panel, "两件事要相与，而不是共用一个变量"
    assert "setYielded(false)" in panel, "「回到播放处」结束的是让位，不是那个偏好"
