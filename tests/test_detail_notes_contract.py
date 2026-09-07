"""/next 详情页 AI 笔记（T4）的契约测试。

只钉「改错了不会报错、只会悄悄跑偏」的那一类：

  1. 反馈只有 Toast + 内联：没有 window.confirm / prompt / alert（审计 C）；
     覆盖式操作（重新生成、放弃修改）走 ConfirmAction 的内联二次确认
  2. 编辑保存**两把锁一起发**：字幕版本 + 笔记签名。少一把就是静默覆盖别人的修改
  3. 后台任务的轮询只有一条通路（fetchSummaryJob + TanStack 的 refetchInterval），
     不许再出现 setInterval / setTimeout 那种卸载后还在跑的自转表
  4. 时间跳转只有一个契约（seek）和一个外观（Timestamp）——笔记里的 [mm:ss]
     是全站第 5 个跳转入口，不许在这里另起一套样式
  5. 字号只从 tokens 的 6 级字阶取；命中区 ≥24px 且有 pointer:coarse 分支；
     没有任何东西靠 hover 才显形
  6. 三个模板的值、summary_mode 的取值、轮询节拍与服务端逐字对齐
  7. Markdown 解析真的认表格（两份模板直接点名要它），且回答那一侧没被改坏
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NOTES_SRC = ROOT / "frontend" / "src" / "notes"
NOTES_CSS = NOTES_SRC / "notes.module.css"
STATE = NOTES_SRC / "notesState.ts"
HOOK = NOTES_SRC / "useSummary.ts"
PANEL = NOTES_SRC / "NotesPanel.tsx"
EDITOR = NOTES_SRC / "NotesEditor.tsx"
BODY = NOTES_SRC / "NoteBody.tsx"
MARKDOWN = ROOT / "frontend" / "src" / "chat" / "markdown.ts"
ANSWER = ROOT / "frontend" / "src" / "chat" / "AnswerBody.tsx"
DETAIL_PAGE = ROOT / "frontend" / "src" / "detail" / "DetailPage.tsx"
API_DETAIL = ROOT / "frontend" / "src" / "api" / "detail.ts"
CONTENT_SERVICE = ROOT / "videotranscriber" / "services" / "content.py"
CONTENT_ROUTES = ROOT / "videotranscriber" / "api" / "routes" / "content.py"


def _code(path: Path) -> str:
    """去掉注释，只留真正生效的代码。

    注释里为了说明「老代码干了什么」会原样写出 window.confirm 这类字样，
    那不是回归。判定方式与 test_detail_next_contract.py 一致。
    """
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"^\s*//.*$", "", text, flags=re.M)


def _sources() -> list[Path]:
    return sorted(p for p in NOTES_SRC.rglob("*") if p.suffix in {".ts", ".tsx"})


def _css() -> str:
    return re.sub(r"/\*.*?\*/", "", NOTES_CSS.read_text(encoding="utf-8"), flags=re.S)


def _rules(css: str) -> list[tuple[str, str]]:
    return re.findall(r"([^{}]+)\{([^{}]*)\}", css)


# ── 0. 这一块真的接上了页面 ─────────────────────────────────────────────


def test_the_notes_tab_renders_the_real_panel() -> None:
    """占位换成真面板，否则上面所有约束守的是一段没人跑的代码。"""
    page = _code(DETAIL_PAGE)
    assert "<NotesPanel" in page, "AI 笔记这一 tab 还挂着占位"
    assert 'from "../notes/NotesPanel"' in page
    # 右栏三个 tab 现在全是真面板，最后一个占位（思维导图）已随 T6 删掉。
    # 这一条从「必须留着」翻面成「必须没有」：留一个没人引用的占位组件，
    # 等于给下一个人一句「这里可以再画一块假内容」的邀请。
    panels = _code(ROOT / "frontend" / "src" / "detail" / "Panels.tsx")
    assert "ComingSoon" not in panels, "占位组件还在，右栏已经没有它的用处了"
    detail_css = (ROOT / "frontend" / "src" / "detail" / "detail.module.css").read_text(
        encoding="utf-8"
    )
    # 注释里留了一段「这里曾经是什么」的说明，所以先剥掉注释再看选择器。
    detail_css = re.sub(r"/\*.*?\*/", "", detail_css, flags=re.S)
    assert ".comingSoon" not in detail_css, "占位组件的样式还留着，那是一份改了不生效的假样式"


# ── 1. 反馈：只有 Toast + 内联 ─────────────────────────────────────────


def test_no_native_dialogs_in_the_notes_panel() -> None:
    """老实现在「重新生成会覆盖笔记」这种地方用的是 window.confirm（审计 C）。"""
    for path in _sources():
        code = _code(path)
        for forbidden in ("window.confirm", "window.prompt", "window.alert"):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"
        # 不带 window. 前缀的裸 confirm( 同样是原生弹窗。
        assert not re.search(r"(?<![\w.])confirm\s*\(", code), f"{path.name} 调了裸 confirm()"


def test_overwriting_actions_go_through_the_inline_confirm() -> None:
    """两处会毁掉用户内容的操作：重新生成（覆盖笔记）、放弃修改（丢弃输入）。"""
    panel = _code(PANEL)
    # 认的是**用上了**，不是 import 里出现过这个名字：只 import 不用照样能过。
    assert "<ConfirmAction" in panel, "重新生成没有二次确认，点一下就把笔记覆盖了"
    assert "armedTemplate" in panel, "从菜单选中的模板必须先进待确认态，不能直接开跑"
    assert "onConfirm={() => runGenerate(armedTemplate)}" in panel, (
        "二次确认没有真的接到生成上"
    )

    editor = _code(EDITOR)
    assert "<ConfirmAction" in editor, "放弃修改没有二次确认"
    assert "onConfirm={onCancel}" in editor, "确认之后没有真的放弃"
    assert "dirty" in editor, "没改过字时不该拿一次确认去烦用户"


def test_rate_limiting_disables_the_button_instead_of_retrying() -> None:
    """429 是「排满了」。立刻再点只会再挨一次 429，还多发一个请求。"""
    hook = _code(HOOK)
    assert "RATE_LIMIT_COOLDOWN_MS = 10_000" in hook
    assert "429" in hook
    assert "setCooling(true)" in hook
    panel = _code(PANEL)
    assert "summary.cooling" in panel, "静默期没有反映到按钮上"


def test_generation_is_guarded_against_double_submits() -> None:
    """连点两下就是两个后台任务，第二个还会撞 429。"""
    hook = _code(HOOK)
    assert "useAsyncAction" in hook, "生成与保存都必须走统一的 in-flight 互斥闸"


# ── 2. 编辑保存：两把锁一起发 ───────────────────────────────────────────


def test_saving_a_note_sends_both_optimistic_locks() -> None:
    """服务端验两把：字幕版本对不上说「字幕已变化」，签名对不上说「已在其他页面修改」。

    少发一把不会编译错，只会在并发编辑时静默覆盖别人的修改。
    """
    hook = _code(HOOK)
    call = re.search(r"updateSummary\((.*?)\);", hook, flags=re.S)
    assert call, "找不到保存调用"
    args = call.group(1)
    assert "task.content_revision" in args, "少发了字幕版本这把锁"
    assert "task.mindmap_source_signature" in args, "少发了笔记签名这把锁"

    # 契约层那一侧的字段名必须与服务端逐字一致。
    api = _code(API_DETAIL)
    assert "expected_content_revision: expectedContentRevision" in api
    assert "expected_summary_signature: expectedSummarySignature" in api
    routes = CONTENT_ROUTES.read_text(encoding="utf-8")
    assert "payload.expected_content_revision" in routes
    assert "payload.expected_summary_signature" in routes


def test_the_write_result_is_written_back_into_the_cache() -> None:
    """响应带回新的锁值。不写回本地，下一次保存必然 409。"""
    hook = _code(HOOK)
    for field in ("content_revision:", "mindmap_source_signature:", "summary_mode:"):
        assert hook.count(field) >= 2, f"生成与保存两条路径都要接住 {field}"


def test_a_conflict_keeps_the_editor_and_the_text() -> None:
    """409 时用户刚打的字绝不能被吃掉，另外要给一条能动手的出路。"""
    hook = _code(HOOK)
    assert "setConflict(true)" in hook
    editor = _code(EDITOR)
    assert "conflict" in editor and "onRefresh" in editor
    assert "刷新后再试" in editor
    panel = _code(PANEL)
    # 保存失败（返回 false）时不许关掉编辑器。
    assert re.search(r"if \(ok\) setEditing\(false\)", panel), "保存失败也把编辑器关了"


def test_the_editor_caps_the_length_at_the_server_limit() -> None:
    editor = _code(EDITOR)
    assert "NOTE_MAX_LENGTH = 50000" in editor
    assert "maxLength={NOTE_MAX_LENGTH}" in editor
    assert "50000" in CONTENT_ROUTES.read_text(encoding="utf-8"), "服务端上限变了，前端要跟着改"


# ── 3. 轮询：只有一条通路 ───────────────────────────────────────────────


def test_polling_goes_only_through_the_contract_layer() -> None:
    """老实现那条 `setTimeout(poll, 1500)` 在组件卸载后仍在跑，切走再回来会叠出两条。"""
    for path in _sources():
        code = _code(path)
        assert "setInterval" not in code, f"{path.name} 自己起了一个定时器"
        assert "/summary-job" not in code, f"{path.name} 自己拼了轮询地址"
        assert "fetch(" not in code, f"{path.name} 绕过了契约层直接 fetch"

    hook = _code(HOOK)
    assert "fetchSummaryJob" in hook, "轮询必须走契约层的 fetchSummaryJob"
    assert "refetchInterval" in hook, "节拍交给 TanStack，不要自己排表"
    assert "SUMMARY_POLL_INTERVAL_MS = 1500" in hook
    # 只在 queued/running 时续拍，落定即停。
    assert "isJobActive(query.state.data?.job)" in hook


def test_the_job_is_fetched_once_on_load_so_a_reload_resumes_it() -> None:
    """后台任务的真相在服务端：刷新一次页面，那条任务还在跑。"""
    hook = _code(HOOK)
    assert "useQuery" in hook and "summaryJobKey" in hook
    assert "enabled: Boolean(taskId) && enabled" in hook


def test_finishing_a_background_job_refetches_the_task() -> None:
    """job 对象只带进度，正文在任务里。少这一步用户看到「100%」加一片空白。"""
    hook = _code(HOOK)
    block = hook[hook.index('if (job.status === "success")') :]
    assert "invalidateTask" in block[:400]


# ── 4. 时间跳转：一个契约、一个外观 ─────────────────────────────────────


def test_seek_is_the_only_time_jump_contract_in_the_notes_panel() -> None:
    for path in _sources():
        code = _code(path)
        assert "currentTime" not in code, f"{path.name} 绕过了 seek 契约"


def test_timestamps_reuse_the_shared_component_and_add_no_new_face() -> None:
    """笔记里的 [mm:ss] 是全站第 5 个跳转入口，长相必须与前 4 个完全一致。"""
    body = _code(BODY)
    assert 'from "../detail/Timestamp"' in body
    assert '<Timestamp key={key} seconds={token.start} density="compact">' in body

    css = _css()
    # 这个模块里不许再定义一套时间戳外观。
    for selector, _ in _rules(css):
        assert "timestamp" not in selector.lower(), f"{selector.strip()} 又画了一套时间戳"


def test_the_note_body_never_renders_model_output_as_html() -> None:
    """正文是模型生成的，走 innerHTML 就是把注入面交给模型。"""
    body = _code(BODY)
    assert "dangerouslySetInnerHTML" not in body
    assert ".innerHTML" not in body
    assert 'from "../chat/markdown"' in body, "解析必须复用那一份纯函数，不要再写一个"


# ── 5. 字号 / 命中区 / hover ────────────────────────────────────────────


def test_font_sizes_come_only_from_the_token_scale() -> None:
    """老 detail.css 在 8–12.5px 之间挤了 9 个字号，其中三档肉眼无差别。"""
    css = _css()
    declared = re.findall(r"font-size:\s*([^;]+);", css)
    assert declared, "notes.module.css 里一个 font-size 都没有，先确认文件是不是空了"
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


def test_no_hit_area_drops_below_the_24px_floor() -> None:
    """WCAG 2.5.8 的下限。"""
    css = _css()
    for value in re.findall(r"min-(?:height|width):\s*(\d+)px", css):
        assert int(value) >= 24, f"命中区 {value}px 低于 24px 下限"


def test_touch_pointers_get_a_bigger_hit_area() -> None:
    css = NOTES_CSS.read_text(encoding="utf-8")
    assert "@media (pointer: coarse)" in css
    coarse = css[css.index("@media (pointer: coarse)") :]
    assert "44px" in coarse[:900]


def test_nothing_depends_on_hover_to_become_visible() -> None:
    """老实现的「复制本段」是 opacity:0 + :hover 显形，触屏上永久点不到（审计 D1）。"""
    css = _css()
    for selector, body in _rules(css):
        assert not re.search(r"opacity:\s*0\s*;", body), f"{selector.strip()} 靠 hover 显形"


def test_the_progress_bar_is_announced_to_screen_readers() -> None:
    """进度是这块内容此刻唯一在变的东西，读屏软件必须能读到数值。"""
    panel = _code(PANEL)
    assert 'role="progressbar"' in panel
    assert "aria-valuenow={percent}" in panel
    assert 'aria-valuemin={0}' in panel and "aria-valuemax={100}" in panel
    # 通告条要被朗读；编辑器要有可见标签。
    assert panel.count('role="status"') >= 2
    assert 'htmlFor="note-editor"' in _code(EDITOR)


def test_the_short_rule_matches_the_one_in_the_sibling_panel() -> None:
    """标题下那道短墨杠与 mindmap.module.css 的 .rule 是同一件东西。

    两块内容在右栏同一个位置上下脚替换出现（切 tab），尺寸一变就能看出来。
    （这一条原先比的是 detail.module.css 的 .comingSoonRule；那套占位样式
    已随思维导图接入删掉，比较对象换成同样在右栏里出现的导图面板。）
    """
    css = _css()
    rule = "".join(body for selector, body in _rules(css) if selector.strip() == ".rule")
    assert "width: 56px" in rule and "height: 3px" in rule
    sibling = (ROOT / "frontend" / "src" / "mindmap" / "mindmap.module.css").read_text(
        encoding="utf-8"
    )
    sibling = re.sub(r"/\*.*?\*/", "", sibling, flags=re.S)
    other = "".join(body for selector, body in _rules(sibling) if selector.strip() == ".rule")
    assert "width: 56px" in other and "height: 3px" in other


# ── 6. 与服务端逐字对齐 ─────────────────────────────────────────────────


def test_the_three_templates_match_the_server_keys() -> None:
    """模板值对不上服务端会 400「总结模板无效」，而这在前端一眼看不出来。"""
    service = CONTENT_SERVICE.read_text(encoding="utf-8")
    block = service[service.index("SUMMARY_TEMPLATES = {") :]
    block = block[: block.index("\n}\n")]
    server = re.findall(r'^\s{4}"(\w+)":\s*\{', block, flags=re.M)
    assert server == ["general", "meeting", "study"], server

    state = _code(STATE)
    front = re.findall(r'\{ value: "(\w+)"', state)
    assert front == server, f"前端模板 {front} 与服务端 {server} 不一致"


def test_the_summary_mode_values_match_the_server_classifier() -> None:
    """`local_fallback` 是服务端 classify_notes_summary 的返回值之一。

    拼错了不会报错，只会让本地提纲一直冒充 AI 笔记——那正是服务端加这个字段
    要解决的问题。
    """
    service = CONTENT_SERVICE.read_text(encoding="utf-8")
    classifier = service[service.index("def classify_notes_summary") :]
    classifier = classifier[: classifier.index("\n\n\n")]
    assert '"local_fallback"' in classifier and '"ai_or_edited"' in classifier
    state = _code(STATE)
    assert '"local_fallback"' in state
    panel = _code(PANEL)
    assert "本地临时提纲" in panel, "本地提纲必须如实说明自己不是 AI 笔记"


def test_the_background_threshold_still_belongs_to_the_server() -> None:
    """长短由服务端判（>18000 字符转后台）。前端不许自己算一遍再决定走哪条路。"""
    assert "_NOTES_DIRECT_MAX_CHARS = 18_000" in CONTENT_SERVICE.read_text(encoding="utf-8")
    for path in _sources():
        assert "18000" not in _code(path), f"{path.name} 自己判了长短"
    hook = _code(HOOK)
    assert "isBackgroundSummary(result)" in hook, "走哪条路只看服务端给的是 200 还是 202"


# ── 7. Markdown 表格 ────────────────────────────────────────────────────


def test_the_markdown_parser_understands_tables() -> None:
    """三份模板里有两份**直接点名要表格**，不认它就是一屏竖线糊在正文里。"""
    service = CONTENT_SERVICE.read_text(encoding="utf-8")
    assert "表格" in service, "服务端的 prompt 不再要求表格了，本测试的前提要重看"

    markdown = _code(MARKDOWN)
    assert '{ kind: "table"' in markdown
    assert "function readTable" in markdown
    # 判据必须是「表头 + 分隔行」两行一起看：只看一行会把散文里的竖线误判成表。
    assert "isTableDivider(lines[index + 1])" in markdown


def test_both_renderers_still_handle_every_block_kind() -> None:
    """新增一种 block 而某个渲染器没跟上，那种块会静默消失。"""
    markdown = _code(MARKDOWN)
    kinds = set(re.findall(r'\{ kind: "(\w+)";', markdown))
    assert {"heading", "list", "quote", "table", "para"} <= kinds, kinds
    for path in (BODY, ANSWER):
        code = _code(path)
        for kind in ("heading", "list", "quote", "table", "para"):
            assert f'case "{kind}":' in code or f'case "{kind}": {{' in code, (
                f"{path.name} 没有处理 {kind} 块"
            )


def test_tables_scroll_inside_themselves() -> None:
    """右栏在 375 宽下也绝不许出现横向滚动条：宽表在自己的盒子里滚。"""
    css = _css()
    wrap = "".join(body for selector, body in _rules(css) if selector.strip() == ".tableWrap")
    assert "overflow-x: auto" in wrap
    assert "max-width: 100%" in wrap
