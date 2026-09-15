"""/next 详情页转录正文（T3a）的契约测试。

和 T1/T2 那两份一样，只钉「改错了不会报错、只会悄悄跑偏」的那一类：

  1. 阅读分段与服务端 `group_segments_for_reading` **逐字等价**
     —— 两边不一致时，屏幕上 7 段、导出的 txt 9 段，没有任何一处会报错
  2. 句子对键盘和触屏可达：可聚焦、有键盘激活、编辑不只有 dblclick（审计 E1/E2/E3）
  3. 焦点管理是 roving tabindex：上千句不能变成上千个 Tab 停靠点
  4. 段落工具条不靠 hover 显形（审计 D1）
  5. 播放跟随高亮不走 React state（审计 H5），且不绕过 seek 契约
  6. 段落展开态挂在稳定的段落 key 上，不是数组下标（审计 H3）
  7. 级联失效的 14 个字段全部透传
  8. 与详情页同一套视觉纪律：字号取 token、命中区 ≥24px、粗指针放大
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "frontend" / "src" / "transcript"
CSS = SRC / "transcript.module.css"
GROUPING = SRC / "grouping.ts"


def _files() -> list[Path]:
    return sorted(p for p in SRC.rglob("*") if p.suffix in {".ts", ".tsx"})


def _code(path: Path) -> str:
    """去掉注释。注释里为了说明老代码干了什么会原样引用它，那不是回归。"""
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"^\s*//.*$", "", text, flags=re.M)


def _css_rules() -> list[tuple[str, str]]:
    css = re.sub(r"/\*.*?\*/", "", CSS.read_text(encoding="utf-8"), flags=re.S)
    return re.findall(r"([^{}]+)\{([^{}]*)\}", css)


def test_the_transcript_module_exists_and_is_wired_into_the_detail_page() -> None:
    assert SRC.is_dir(), "转录模块不见了"
    page = _code(ROOT / "frontend" / "src" / "detail" / "DetailPage.tsx")
    assert "TranscriptPanel" in page and '"../transcript/TranscriptPanel"' in page
    assert "ComingSoon" not in page.split("transcriptPanel")[-1].split("asidePanel")[0], (
        "转录面板里不该再有「即将上线」占位"
    )


# ── 1. 阅读分段与后端等价 ───────────────────────────────────────────────

_HARNESS = """
import {{ groupSegments }} from {module!r};
import {{ readFileSync }} from "node:fs";
const segments = JSON.parse(readFileSync(process.argv[2], "utf8"));
const paragraphs = groupSegments(segments, null);
process.stdout.write(JSON.stringify(paragraphs.map((p) => p.firstIndex)));
"""


def _fake_segments() -> list[dict[str, object]]:
    """一条节奏不均匀的假转录：有长句、短句、问句、转折词和几段长静默。"""
    tails = ["。", "，", "？", "！", "", "。"]
    bodies = [
        "这里说明一个概念并给出背景",
        "所以我们接下来看第二点",
        "对",
        "举个例子，假设现在有一批数据要处理，先做清洗再做聚合",
        "但是这样会有一个问题",
        "最后总结一下今天讲的三件事",
    ]
    segments: list[dict[str, object]] = []
    clock = 0.0
    for i in range(140):
        # 每 23 句制造一次超过 6 秒的静默（换话题）。
        if i and i % 23 == 0:
            clock += 9.5
        length = 2.0 + (i % 7) * 1.3
        text = bodies[i % len(bodies)] + tails[i % len(tails)]
        segments.append({"start": round(clock, 3), "end": round(clock + length, 3), "text": text})
        clock += length + (0.1 if i % 3 else 0.6)
    return segments


@pytest.mark.skipif(shutil.which("node") is None, reason="需要 node 才能跑前端那一半")
def test_reading_paragraphs_match_the_server_algorithm(tmp_path: Path) -> None:
    """前端的 groupSegments 与后端的 group_segments_for_reading 必须给出同一组断点。

    后端那一份是 TXT 导出用的。两边只要有一处常数不同，用户就会看到
    「屏幕上分成 7 段，导出的 txt 是 9 段」——同一份内容两种断法，
    而且不会有任何一处报错。所以这条测试钉的是**跨语言的行为等价**。
    """
    sys.path.insert(0, str(ROOT))
    from videotranscriber.services.content import group_segments_for_reading

    segments = _fake_segments()

    expected_starts = [round(float(p["start"]), 3) for p in group_segments_for_reading(segments)]

    data = tmp_path / "segments.json"
    data.write_text(json.dumps(segments), encoding="utf-8")
    harness = tmp_path / "harness.ts"
    harness.write_text(_HARNESS.format(module=GROUPING.as_uri()), encoding="utf-8")

    result = subprocess.run(
        ["node", str(harness), str(data)],
        capture_output=True,
        text=True,
        timeout=90,
        cwd=str(tmp_path),
    )
    assert result.returncode == 0, result.stderr
    first_indices = json.loads(result.stdout)
    actual_starts = [round(float(segments[i]["start"]), 3) for i in first_indices]  # type: ignore[arg-type]

    assert actual_starts == expected_starts, (
        "前后端的阅读分段断点不一致："
        f"前端 {len(actual_starts)} 段 / 后端 {len(expected_starts)} 段。"
        "改动 grouping.ts 时必须同步改 services/content.py 的 _PARA_* 与代价函数。"
    )


def test_the_dp_constants_are_copied_verbatim_from_the_server() -> None:
    """常数写错了 DP 依然跑得通，只是断得不一样。"""
    source = GROUPING.read_text(encoding="utf-8")
    server = (ROOT / "videotranscriber" / "services" / "content.py").read_text(encoding="utf-8")
    for name, value in (
        ("TARGET_SECONDS", "45"),
        ("TARGET_WEIGHT", "320"),
        ("HARD_SECONDS", "95"),
        ("HARD_WEIGHT", "650"),
        ("BLOCK_GAP", "6"),
    ):
        assert f"const {name} = {value};" in source, f"{name} 应当是 {value}"
    for value in ("45", "320", "95", "650"):
        assert value in server


def test_ai_paragraph_breaks_win_over_the_local_heuristic() -> None:
    """用户花了一次 AI 调用换来的断法，本地启发式没有资格覆盖它。"""
    source = _code(GROUPING)
    assert "storedParagraphs" in source
    body = source[source.index("export function groupSegments") :]
    assert body.index("stored.length") < body.index("segmentBlock"), (
        "存储的语义断点必须先于本地 DP 被使用"
    )


# ── 2. 键盘与触屏可达（审计 E1/E2/E3）─────────────────────────────────

def test_sentences_are_focusable_and_keyboard_operable() -> None:
    """老实现的 `.sent` 是没有 tabindex 的 <span>（static/detail.js，已删除），
    键盘用户聚焦不到任何一句话。新版必须把每一句变成可聚焦、可操作的元素。
    """
    paragraph = _code(SRC / "Paragraph.tsx")
    assert 'role="button"' in paragraph
    assert "tabIndex={index === cursorIndex ? 0 : -1}" in paragraph
    assert "aria-keyshortcuts" in paragraph, "键盘入口必须对读屏可发现"

    document = _code(SRC / "TranscriptDocument.tsx")
    for key in ('case "Enter"', 'case "F2"', 'case "ArrowDown"', 'case "ArrowUp"'):
        assert key in document, f"缺少键盘入口 {key}"


def test_editing_has_a_visible_entry_for_every_input_method() -> None:
    """老实现进入编辑的唯一入口是 ondblclick（static/detail.js，已删除）：
    键盘进不去，触屏也没有双击语义。三种输入方式都要有看得见的入口。

    看得见的那一个在**面板头的 ⋯ 菜单**里，不在正文里：正文放不下它，放进去
    不是压住最后一行就是给每一段都留一块空白（见 transcript.module.css 抬头
    那段记录）。但入口本身一个都不能少——手指没有双击、也没有 F2。
    """
    paragraph = _code(SRC / "Paragraph.tsx")
    assert "onDoubleClick" in paragraph, "鼠标的老习惯保留"
    tools = _code(SRC / "TranscriptTools.tsx")
    assert "编辑这句" in tools, "触屏要有一个看得见的入口"
    panel = _code(SRC / "TranscriptPanel.tsx")
    assert "setEditingIndex(selection.index)" in panel, "那一项要真的打开编辑器"
    document = _code(SRC / "TranscriptDocument.tsx")
    assert 'case "F2"' in document, "键盘要有一条不依赖鼠标的编辑入口"


#: HTML 元素上的 title 属性。React 组件的 `title` prop（例如 <Dialog title=…>）
#: 是对话框的可见标题，不是悬停提示，因此只按小写标签名匹配。
_HTML_TITLE_ATTR = re.compile(r"<[a-z][a-zA-Z0-9-]*\b[^<>]*\btitle=")


def test_hints_are_rendered_not_hidden_in_a_title_attribute() -> None:
    """title 提示在触屏上根本不存在（审计 E3）。"""
    document = _code(SRC / "TranscriptDocument.tsx")
    assert "keyHint" in document
    for path in _files():
        found = _HTML_TITLE_ATTR.search(_code(path))
        assert found is None, f"{path.name} 又把提示塞进了 title 属性：{found.group(0)!r}"


def test_focus_management_is_a_roving_tabindex() -> None:
    """上千句若都是 Tab 停靠点，和「聚焦不到」一样糟。"""
    paragraph = _code(SRC / "Paragraph.tsx")
    assert "const tab = cursorIndex !== null ? 0 : -1;" in paragraph
    # 段落里现在只剩时间戳这一个控件（动作已经搬到面板底部的操作条），它仍要跟着光标走。
    assert "tabIndex={tab}" in paragraph
    timestamp = _code(ROOT / "frontend" / "src" / "detail" / "Timestamp.tsx")
    assert "tabIndex" in timestamp, "时间戳必须能被外部改成 -1，否则 roving 断在第一格"


# ── 3. 不靠 hover 显形（审计 D1）─────────────────────────────────────────

def test_nothing_in_the_transcript_depends_on_hover_to_become_visible() -> None:
    """老实现 `.segment-tools{opacity:0}` + `.para:hover` —— 触屏永久点不到。

    有意思的是作者在思维导图里已经修对过同一个问题（detail.css 的 ≤1100px
    强制 opacity:1），只是漏了段落工具条这一处。

    ── 判据在 T3 换过一次（换成更严的那一条）──────────────────────────────
    段落工具条现在不再是「静态半透明、hover 提到 1」，而是 **display 开关**：
    静止 display:none，由段落上的状态属性写回 display:flex。所以这里钉两件事：

      1. 全文件仍然没有任何 `opacity: 0`（老缺陷的原形，一个字都不放）；
      2. 把 .tools 显示出来的每一条选择器都必须是**状态驱动**的
         （[data-active] / [data-cursor] / :focus-within），一条 :hover 都不许有。

    第 2 条是新加的，它比原来那句 `assert "opacity: 1" in coarse` 严：
    `.tools{display:none}` + `.paragraph:hover .tools{display:flex}` 能大摇大摆
    地通过老判据（它只看 opacity），却正是审计 D1 那条缺陷本身。
    原来那句同时还有一个弱点——它取的是「第一个 @media (pointer: coarse) 之后
    的全部文本」，文件末尾任何一处 opacity:1 都能让它通过。
    """
    # 老实现是 `.segment-tools{...;opacity:0}` + 一条 :hover 把它调回 1
    #（static/detail.css，已删除）——触屏与键盘因此永远看不到这排按钮。
    for selector, body in _css_rules():
        assert not re.search(r"opacity:\s*0\s*;", body), selector.strip()

    # 动作现在在面板头的 ⋯ 菜单里：菜单本身是点开的，与 hover 无关。
    # 这里钉的是「正文里不许再长出任何靠 hover 才出现的控件」。
    for selector, body in _css_rules():
        if ":hover" in selector and re.search(r"display:\s*(flex|grid|block|inline-flex)", body):
            assert False, f"{selector.strip()} 靠 hover 显形，触屏上永远点不到"

    tools = _code(SRC / "TranscriptTools.tsx")
    assert "onEditCurrent" in tools and "onCopyCurrent" in tools, (
        "两个动作要挂在菜单上，靠 hover 或靠 CSS 显形都会把触屏用户挡在外面"
    )
    document = _code(SRC / "TranscriptDocument.tsx")
    assert "setEngaged(true)" in document, "点一句话（触屏也算）就要成为「当前这一句」"


# ── 4. 播放跟随高亮不走 React state（审计 H5）───────────────────────────

def test_the_playback_highlight_never_touches_react_state() -> None:
    """位置每秒 4 次。走 state 就是上千段转录每秒重渲染 4 次。"""
    highlight = _code(SRC / "useHighlight.ts")
    assert "useState" not in highlight, "播放位置一旦进 state，H5 就原样复活了"
    assert "subscribePosition" in highlight, "必须消费 T2 预留的位置订阅"
    assert "setAttribute" in highlight, "高亮写在 DOM 属性上，React 不参与"

    # 老实现（static/detail.js，已删除）每次 timeupdate 都对 `#segments .sent`
    # 和 `#segments .para` 各做一次全量查询；新版只在下标变化时查一次。


def test_the_commit_counter_is_present_so_the_claim_stays_checkable() -> None:
    """`data-commits` 是「播放跟随不重渲染」这条契约的可观测形式。

    真实浏览器里用 MutationObserver 盯转录子树：播放期间若出现 data-commits
    的变更，就说明有人把播放位置接回了 React。
    """
    assert 'setAttribute("data-commits"' in _code(SRC / "TranscriptDocument.tsx")
    assert 'setAttribute("data-commits"' in _code(SRC / "Paragraph.tsx")


def test_the_transcript_does_not_bypass_the_seek_contract() -> None:
    for path in _files():
        assert "currentTime" not in _code(path), f"{path.name} 绕过了 seek 契约"
    assert "usePlayback" in _code(SRC / "TranscriptPanel.tsx")


# ── 5. 展开态挂在稳定 key 上（审计 H3）──────────────────────────────────

def test_paragraph_expansion_survives_a_rebuild() -> None:
    """老实现把展开态存在 DOM class 上，每次 renderSegments 全部丢掉。"""
    grouping = _code(GROUPING)
    assert "`p${firstIndex}`" in grouping, "段落 key 必须绑在首句下标上"
    panel = _code(SRC / "TranscriptPanel.tsx")
    assert "useState<ReadonlySet<string>>" in panel, "展开态是一组段落 key，不是数组下标"


# ── 6. 级联失效透传 ─────────────────────────────────────────────────────

def test_every_cascaded_field_is_written_back() -> None:
    """漏一个字段不会报错，只会让下一次写操作 409（或留下一份作废的笔记）。"""
    code = _code(SRC / "segmentUpdate.ts")
    for field in (
        "segments",
        "translations",
        "translation_lang",
        "translation_generation",
        "translation_visible",
        "paragraphs",
        "summary_md",
        "chapters",
        "mindmap",
        "updated_at",
        "content_revision",
        "mindmap_revision",
        "mindmap_source_signature",
        "summary_mode",
    ):
        assert field in code, f"级联失效少接了 {field}"

    panel = _code(SRC / "TranscriptPanel.tsx")
    assert "segmentUpdatePatch" in panel and "patchTask" in panel
    assert "latest.current" in panel, "锁值要取此刻的，不是打开编辑器那一刻的"


# ── 7. 反馈与异步纪律 ───────────────────────────────────────────────────

def test_no_native_dialogs_and_no_bare_anchor_downloads() -> None:
    """老实现放弃编辑用的是 `window.confirm('片段有未保存的修改…')`
    （static/detail.js，已删除）。新版一律走内联二次确认。
    """
    for path in _files():
        code = _code(path)
        for forbidden in ("window.confirm", "window.prompt", "window.alert"):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"
        assert 'createElement("a")' not in code


def test_async_actions_go_through_the_shared_gate() -> None:
    """复制与保存都会发起异步操作，必须有 in-flight 保护。"""
    assert "useAsyncAction" in _code(SRC / "TranscriptPanel.tsx")
    assert "useAsyncAction" in _code(SRC / "SegmentEditor.tsx")
    assert "ConfirmAction" in _code(SRC / "SegmentEditor.tsx")


# ── 8. 视觉纪律 ─────────────────────────────────────────────────────────

def test_the_paragraph_column_is_sized_by_the_container_not_by_the_paragraphs() -> None:
    """拖分栏由宽变窄之后正文不回流、右侧被裁。

    根因不在文字排版，在轨道定尺：`.document` 是单列网格，隐式的 auto 轨道会取
    「所有段落 min-content 贡献的最大值」当下限；而段落用了 content-visibility: auto，
    被跳过时它报给轨道的是 contain-intrinsic-size 记住的**上一次真实宽度**。
    左栏宽度是通过 --detail-left-pane 这个自定义属性变的，被跳过的段落不会重新布局，
    于是旧宽度一直挂着。1440×900 实测 58% → 32%：容器内容宽 434px，轨道 447.83px，
    滚动容器横向溢出 30px；把轨道下限钉死为 0 之后轨道 401.55px、溢出 0。

    这条测试钉的就是那个 0。它是 CSS 级断言，不能替代浏览器验证，但能挡住
    「顺手把 grid-template-columns 删掉，反正看起来一样」。
    """
    para = "".join(body for selector, body in _css_rules() if selector.strip() == ".paragraph")
    assert "content-visibility: auto" in para, "前提变了：段落不再用 content-visibility，本测试要重看"
    assert "contain-intrinsic-size" in para, "前提变了：不再给记忆尺寸，本测试要重看"

    doc = "".join(body for selector, body in _css_rules() if selector.strip() == ".document")
    track = re.search(r"grid-template-columns:\s*([^;]+);", doc)
    assert track, ".document 必须显式写列：隐式 auto 轨道会吃段落的 min-content 贡献"
    assert re.match(r"minmax\(\s*0\s*,", track.group(1).strip()), (
        f"列的下限必须是 0，现在是 {track.group(1).strip()}"
    )

    # 段落自己那一列（时间戳 + 正文）本来就守着同一条纪律，别退化。
    inner = re.search(r"grid-template-columns:\s*([^;]+);", para)
    assert inner and "minmax(0" in inner.group(1).replace(" ", "")


def test_font_sizes_come_only_from_the_token_scale() -> None:
    """老 detail.css 的转录区用了 9.5 / 10.5 / 12 / 13 / 13.5 五档。"""
    css = re.sub(r"/\*.*?\*/", "", CSS.read_text(encoding="utf-8"), flags=re.S)
    declared = re.findall(r"font-size:\s*([^;]+);", css)
    assert declared, "transcript.module.css 里一个 font-size 都没有，先确认文件是不是空了"
    allowed = {
        "var(--fs-display)",
        "var(--fs-title)",
        "var(--fs-subject)",
        "var(--fs-body)",
        "var(--fs-support)",
        "var(--fs-meta)",
        "inherit",
    }
    for value in declared:
        assert value.strip() in allowed, f"字号必须取自 token 字阶，出现了 {value.strip()}"


def test_the_transcript_body_is_at_least_13px() -> None:
    """正文下限。老实现的段落工具条 9.5px、展开按钮 10.5px 低于可读下限。"""
    # 同一个选择器在媒体查询里会再出现一次，要合并着看。
    body = "".join(b for selector, b in _css_rules() if selector.strip() == ".text")
    assert "font-size: var(--fs-body)" in body, "正文必须是 14px 那一档"
    tokens = (ROOT / "frontend" / "src" / "design" / "tokens.css").read_text(encoding="utf-8")
    assert "--fs-body: 14px;" in tokens
    assert "--fs-support: 13px;" in tokens


def test_no_hit_area_drops_below_the_24px_floor() -> None:
    css = re.sub(r"/\*.*?\*/", "", CSS.read_text(encoding="utf-8"), flags=re.S)
    for value in re.findall(r"min-(?:height|width):\s*(\d+)px", css):
        assert int(value) >= 24, f"命中区 {value}px 低于 24px 下限"


def test_touch_pointers_get_their_own_branch() -> None:
    css = CSS.read_text(encoding="utf-8")
    assert "@media (pointer: coarse)" in css
    assert "@media (prefers-reduced-motion: reduce)" in css



# ── 9. 边听边读：跟随、命中、按压、折叠、状态记忆 ───────────────────────
#
# 下面这一组钉的是**「改错了不会报错、只会让人说不出哪里难受」**的那一类：
# 少一行监听、锚点从 1/3 变回 nearest、工具条从 absolute 变回 grid-column，
# 三者都不会让任何测试变红，也不会在控制台留下一个字——但每一条都会让
# 「一边听一边读」重新变成「一边听一边跟页面抢滚动条」。

PANEL = SRC / "TranscriptPanel.tsx"
DOCUMENT = SRC / "TranscriptDocument.tsx"
FOLLOW = SRC / "follow.ts"
HIGHLIGHT = SRC / "useHighlight.ts"
SEGMENT_EDITOR = SRC / "SegmentEditor.tsx"


def test_follow_yields_on_any_user_scroll_and_never_takes_the_scrollbar_back() -> None:
    """审计 C：跟随只认 wheel / touchmove，而且 5 秒后自己抢回滚动条。

    实测两条路各有一半是坏的：
      · 拖滚动条既不是 wheel 也不是 touchmove，**526ms** 后跟随就把画面拽走了；
      · 认得出的那条（滚轮）让位 5 秒，5 秒一到一次跳 540px——而用户此刻
        多半正读到一半。

    所以判据换成滚动容器的 `scroll`（拖滚动条、键盘翻页、滚轮、触摸都产生它），
    自滚由 createFollowGate 摘出去；让位之后**不许有任何定时器**把它收回来，
    恢复只有用户自己按「回到播放处」或 `.` 这一条路。
    """
    code = _code(HIGHLIGHT)
    assert '"scroll"' in code, "跟随必须监听滚动容器的 scroll —— 拖滚动条只产生它"
    assert "wheel" not in code and "touchmove" not in code, (
        "wheel / touchmove 听不见拖滚动条与键盘翻页（审计 C）"
    )
    assert "createFollowGate" in code, "自滚要靠 gate 摘出去，不能靠一次性标志"
    assert "FOLLOW_SUSPEND_MS" not in code
    for timer in ("setTimeout", "setInterval"):
        assert timer not in code, f"让位不许被 {timer} 收回来：恢复只能由用户发起"
    assert "setTimeout" not in _code(FOLLOW) and "setInterval" not in _code(FOLLOW)

    panel = _code(PANEL)
    assert "yielded" in panel, "让位是本次会话的状态，要能被面板头看见"
    assert "回到播放处" in PANEL.read_text(encoding="utf-8"), "让位期间必须有一条出口"
    assert 'event.key !== "."' in panel, "`.` 是那颗按钮的键盘同义词"


def test_the_active_sentence_is_anchored_at_the_top_third() -> None:
    """审计 C2：`block:'nearest'` 的定义就是「用最小的位移把元素弄进视野」，

    于是正在播的那一句常年贴着阅读区**下边缘**（实测跟随稳定后落在 95.7%），
    下一句永远在屏幕外——而「边听边读」里读者最需要看到的恰恰是下一句。
    """
    follow = _code(FOLLOW)
    assert "FOLLOW_ANCHOR_RATIO = 1 / 3" in follow, "锚点是阅读区上 1/3"
    assert "FOLLOW_BAND = 0.6" in follow, "落在中间 60% 就一个像素都不动"
    assert "return null" in follow, "「不要动」必须是 followScrollTop 的一种返回"
    highlight = _code(HIGHLIGHT)
    assert "followScrollTop" in highlight
    assert 'block: "nearest"' not in highlight, "nearest 会把活动句一直压在视野边缘"
    assert "anchorRatio" in follow


def test_the_highlight_is_interpolated_between_reports() -> None:
    """审计 H：本地媒体的 timeupdate 只有 4Hz，「这一句真的开始了」到「它亮起来」
    的滞后中位实测 166ms——全部是量化误差，不是算得慢。

    两次上报之间按 `位置 + 已过时间 × 速率` 推一次即可；速率必须由播放器如实
    上报（暂停时是 0），否则暂停之后高亮会自己往前爬。
    """
    highlight = _code(HIGHLIGHT)
    assert highlight.count("requestAnimationFrame(tick)") >= 2, (
        "rAF 要自己续帧：只发一次等于只插值一帧，之后又退回 4Hz 的上报节奏"
    )
    assert "cancelAnimationFrame" in highlight, "组件卸载要停掉这条循环"
    assert "extrapolatePosition" in highlight
    follow = _code(FOLLOW)
    assert "rate <= 0) return seconds" in follow, "暂停（rate=0）时高亮必须停住"
    surface = _code(ROOT / "frontend" / "src" / "player" / "MediaSurface.tsx")
    assert "video.paused ? 0 : video.playbackRate" in surface, "速率要如实上报"
    for event in ("play", "pause", "ratechange", "seeked"):
        assert f'"{event}", publish' in surface, f"{event} 之后要补一次上报"


def test_follow_expands_the_paragraph_it_walks_into() -> None:
    """折叠段里的句子被 max-height 裁掉了：不展开就会「滚到了正确的位置，
    屏幕上却什么都看不见」。搜索路径一直有这一步，跟随路径漏了。
    """
    highlight = _code(HIGHLIGHT)
    assert "onEnter" in highlight
    # 光是留着这个 prop 不算数：真正要守的是「换句的那一刻通知调用方」这一行。
    assert "notifyEnter.current?.(next)" in highlight, (
        "跟随换到新的一句时必须先请调用方展开那一段，再滚"
    )
    assert "notifyEnter.current?.(index.current)" in highlight, (
        "「回到播放处」也要走这一步，否则那一句可能仍被折叠裁着"
    )
    document = _code(DOCUMENT)
    assert "expandOwner" in document and "onExpand(key)" in document
    assert "onEnter: expandOwner" in document, "两端要真的接上"


def test_collapse_is_only_for_the_really_long_paragraphs() -> None:
    """审计 M：折叠沿用老实现的「全文超过 280 字」，在真实转录上等于「全部折叠」
    ——实测 600 句的任务分成 38 段，**38 段全部默认折叠**，正文只露不到四成。

    阅读分段的 DP 本来就是按「读起来多长」切的，切出来的每一段本来就该是
    一口气读完的长度；对它们做折叠，折的是正常段落。改成按句数判，
    并且阈值要说得出所以然（见 grouping.ts 的说明）。
    """
    grouping = _code(GROUPING)
    assert "COLLAPSE_MIN_SENTENCES = 20" in grouping
    assert "export function collapsible" in grouping
    paragraph = _code(SRC / "Paragraph.tsx")
    assert "isCollapsible(paragraph)" in paragraph
    assert "paragraph.length > COLLAPSE_THRESHOLD" not in paragraph, (
        "字数阈值在中英混排下不稳，也正是「全部折叠」的来源"
    )


def test_clicking_a_sentence_moves_nothing_on_the_page() -> None:
    """审计 O：段落工具条原来是 `grid-column: 2` + `display:none → flex`，
    一出现就在正文里多占一行——实测点一句话之后，它下面每一段都往下走 44px。
    而「连着点两三句听一段」正是这一页最高频的动作。

    后来那一版改成浮在段落右下角并给**每一段**常量留出半个工具条的高度：位移是
    没有了，代价换成了阅读密度——真实数据上语义分段会退化成「一句一段」，
    一句 59px 的文字要陪 54px 的空白（375×812 实测每句 135px → 173px）。

    第三版把它做成面板底部一条跟着选中句走的操作条：不遮不裁也不位移，但用户
    的评价是「多余」——阅读时屏幕上多出一条一直跟着你的东西。

    所以现在正文里**一个常驻控件都没有**，动作进了面板头的 ⋯ 菜单：
      · 段落的内边距与段间距不许再按任何控件的高度计算（那就是密度税）；
      · 正文里不许再出现绝对定位或 sticky 的控件。
    """
    # 同一个类名在媒体查询里还会再出现，这里要的是**基础规则**（第一条）。
    def base(name: str) -> str:
        return next(body for selector, body in _css_rules() if selector.strip() == name)

    paragraph_rule = base(".paragraph")
    document_rule = base(".document")
    for rule, name in ((paragraph_rule, ".paragraph"), (document_rule, ".document")):
        assert "--tools-height" not in rule, (
            f"{name} 又按工具条的高度留白了：那是按段数收的密度税"
        )
    assert "padding: var(--space-2) var(--space-2) var(--space-2) var(--space-3)" in paragraph_rule
    assert "gap: var(--space-2)" in document_rule


def test_a_pressed_sentence_answers_in_the_same_frame() -> None:
    """审计 D：从 pointerdown 到 seeking 是 37ms、到画面真的动是 41ms，
    而这中间屏幕上什么都没发生——手指还没抬起来，用户已经在怀疑「没点中」。
    """
    css = re.sub(r"/\*.*?\*/", "", CSS.read_text(encoding="utf-8"), flags=re.S)
    active = re.search(r"\.sentence:active\s*\{([^}]*)\}", css)
    assert active, "句子缺少按压态"
    assert "background" in active.group(1)
    assert "transition" not in active.group(1), "按压反馈加过渡等于又晚一帧"


def test_the_dead_pixels_inside_the_body_text_are_caught() -> None:
    """审计 N：按 6×3px 网格取样 11220 个点，**57% 落空**——落点是行末那一小截、
    句子之间的字距、以及段落自己的内边距。用户的体感是「有时候点一下会跳，
    有时候没反应」，而他并不知道自己点的是「行末的空白」。

    两件事一起解决：行高里的空白由 `.sentence` 的 padding-block 吃满
    （行内元素的 padding 不改变行盒高度，所以分行不受影响），
    剩下的由 `<p>` 接住换算成最近的一句。
    """
    css = re.sub(r"/\*.*?\*/", "", CSS.read_text(encoding="utf-8"), flags=re.S)
    sentence = re.search(r"\.sentence\s*\{([^}]*)\}", css)
    assert sentence and "padding-block" in sentence.group(1), (
        "行高里的空白要被句子自己吃满，否则那 46% 的行距永远点不中"
    )
    paragraph = _code(SRC / "Paragraph.tsx")
    assert 'data-hit-fallback="sentence"' in paragraph, "兜底要有可观测的形式"
    assert "sentenceAtPoint" in paragraph
    assert "closest(\"[data-seg]\")" in paragraph, "点在句子上时不要跳两次"


def test_a_save_conflict_keeps_the_draft_and_offers_a_retry() -> None:
    """审计 AD：服务端说「请刷新后重试」，照做没用——再点一次保存还是 409，
    因为本地的 content_revision 从来没更新过；而真的刷新会把正在写的字丢掉。
    那条提示是个死胡同：唯一的出路会毁掉自己的输入。
    """
    panel = _code(PANEL)
    assert "caught.status === 409" in panel
    assert "fetchTask(current.id)" in panel, "冲突时要替用户重拉一次 revision"
    assert "SegmentConflictError" in panel
    editor = SEGMENT_EDITOR.read_text(encoding="utf-8")
    assert "用我的内容再试" in editor, "草稿必须留着，并且有一颗按钮能直接再试"
    assert "这句在别处改过，已载入新版本" in editor
    assert "isSegmentConflict" in _code(SEGMENT_EDITOR), "冲突不能再走通用 toast"


def test_closing_the_editor_gives_the_focus_back_to_the_sentence() -> None:
    """审计 G3：F2 打开 → Esc 关掉 → activeElement 变成 `<body>`。

    此后 ↑/↓ 换句、Enter 跳转、F2 再编辑全部落空（那套键绑在句子上），
    键盘用户按一次 Esc 就掉出了整条阅读动线。
    """
    document = _code(DOCUMENT)
    assert "previousEditing" in document
    assert "focusSegment(from)" in document
    assert "active !== document.body" in document, (
        "焦点已经被别的控件接走时不要抢回来，那是另一种打断"
    )
