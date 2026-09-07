"""/next 详情页思维导图（T6）的契约测试。

只钉「改错了不会报错、只会悄悄跑偏」的那一类：

  1. 树是**前端现场构出来**的，构树必须留在纯模块里（不导入 React），
     而且 id 方案（root / t{n} / b{n} / p{n}）不许改——服务端存的覆盖层按它索引
  2. `local_fallback` 刻意跳过笔记走章节树，这是产品决定不是遗漏
  3. 保存必须**串行**：旧实现连拖三个节点会并发三条 PATCH、共用同一个
     expected_mindmap_revision，后两条必然 409 且被静默吞掉（审计 A11）
  4. 每次写操作都要把 4 个派生字段写回缓存，漏一个下次必然 409
  5. 覆盖层 200 条、标题 80 字、正文 4000 字、dx/dy ±50000 与服务端 schema 逐字一致
  6. 签名不一致时整层丢弃，而不是「尽力保住几条」
  7. 触屏能用：画布 touch-action: none、双指缩放、命中区 ≥24 且有 coarse 分支
  8. 字号只从 tokens 字阶取；没有 @container；没有原生弹窗；
     没有任何东西靠 hover 才显形；降低动效下过渡归零
  9. 旧版跳转分支删干净：DetailPage 不再 location.assign 到 /tasks/<id>，
     Panels.tsx 的 ComingSoon 占位与它的样式一并删掉
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "frontend" / "src" / "mindmap"
CSS_PATH = SRC / "mindmap.module.css"
TREE = SRC / "mindmapTree.ts"
LAYOUT = SRC / "mindmapLayout.ts"
STATE = SRC / "mindmapState.ts"
HOOK = SRC / "useMindmap.ts"
PANEL = SRC / "MindmapPanel.tsx"
CARD = SRC / "MindmapCard.tsx"
DETAIL_PAGE = ROOT / "frontend" / "src" / "detail" / "DetailPage.tsx"
PANELS = ROOT / "frontend" / "src" / "detail" / "Panels.tsx"
DETAIL_CSS = ROOT / "frontend" / "src" / "detail" / "detail.module.css"
API_DETAIL = ROOT / "frontend" / "src" / "api" / "detail.ts"
SCHEMAS = ROOT / "videotranscriber" / "api" / "schemas.py"
CORE_ROUTES = ROOT / "videotranscriber" / "api" / "routes" / "core.py"
LEGACY_JS = ROOT / "static" / "detail.js"

#: 纯模块：不许出现 React、不许碰 DOM。node --test 要能直接加载它们。
PURE = (TREE, LAYOUT, STATE)


def _code(path: Path) -> str:
    """去掉注释，只留真正生效的代码。

    注释里为了说明「老代码干了什么」会原样写出 window.confirm 这类字样，
    那不是回归。判定方式与 test_detail_next_contract.py 一致。
    """
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"^\s*//.*$", "", text, flags=re.M)


def _sources() -> list[Path]:
    return sorted(p for p in SRC.rglob("*") if p.suffix in {".ts", ".tsx"})


def _css() -> str:
    return re.sub(r"/\*.*?\*/", "", CSS_PATH.read_text(encoding="utf-8"), flags=re.S)


def _rules(css: str) -> list[tuple[str, str]]:
    return re.findall(r"([^{}]+)\{([^{}]*)\}", css)


def _has(code: str, *needles: str) -> bool:
    return all(needle in code for needle in needles)


# ── 0. 这一块真的接上了页面 ─────────────────────────────────────────────


def test_the_mindmap_tab_renders_the_real_panel() -> None:
    """占位换成真面板，否则下面所有约束守的是一段没人跑的代码。"""
    assert SRC.is_dir(), "思维导图模块不见了"
    page = _code(DETAIL_PAGE)
    assert "<MindmapPanel" in page, "思维导图这一 tab 还没有接上真面板"
    assert 'from "../mindmap/MindmapPanel"' in page


def test_the_legacy_detail_page_jump_is_gone() -> None:
    """旧版是「点思维导图 → toast → 跳回 /tasks/<id>」。真面板接上之后这条分支
    必须删干净：留着它，下次有人改 tab 逻辑就会把用户重新弹回旧页面。
    """
    page = _code(DETAIL_PAGE)
    assert not re.search(r"location\.assign\(\s*`/tasks/", page), "还在往旧详情页跳"
    assert "思维导图仍在旧版详情页" not in page
    # 旧详情页本身一行不动（它仍然是 /tasks/<id> 的实现）。
    assert "buildMindmapData" in LEGACY_JS.read_text(encoding="utf-8")


def test_the_coming_soon_placeholder_and_its_styles_are_deleted() -> None:
    """右栏三个 tab 全是真面板了。留一个没人引用的占位组件 + 8 条没人引用的
    CSS 规则，等于给下一个人一句「这里可以再画一块假内容」的邀请。
    """
    assert "ComingSoon" not in _code(PANELS)
    # 注释里留了一段「这里曾经是什么」的说明，所以先剥掉注释再看选择器。
    detail_css = re.sub(r"/\*.*?\*/", "", DETAIL_CSS.read_text(encoding="utf-8"), flags=re.S)
    assert ".comingSoon" not in detail_css


# ── 1. 构树：纯模块 + id 方案 ───────────────────────────────────────────


def test_the_tree_is_built_in_pure_modules() -> None:
    """构树、布局、状态判定都要能被 node --test 直接加载。

    这三件事一旦混进组件里，「折叠之后子树还占不占高」「三次快拖发几条请求」
    这类问题就只能靠截图和抓包验——那正是旧实现的处境。
    """
    for path in PURE:
        code = _code(path)
        assert 'from "react"' not in code, f"{path.name} 导入了 React"
        assert "useState" not in code and "useEffect" not in code, f"{path.name} 混进了 hook"
        for forbidden in ("document.", "window.", "offsetWidth", "getBoundingClientRect"):
            assert forbidden not in code, f"{path.name} 直接碰了 DOM（{forbidden}）"


def test_the_node_id_scheme_matches_the_server_side_overlay_keys() -> None:
    """服务端存的覆盖层就是按这套 id 索引的。改一个前缀，用户此前保存的全部
    标题改写和位置偏移立刻对不上——界面看起来一切正常，只是「编辑没了」。
    """
    tree = _code(TREE)
    assert 'id: "root"' in tree
    assert "id: `t${ti}`" in tree, "主干 id 不是 t{n} 了"
    assert "id: `b${bi}`" in tree, "分支 id 不是 b{n} 了"
    assert "id: `p${pi}`" in tree, "要点 id 不是 p{n} 了"
    assert "id: `t${index}`" in tree, "章节降级树的 id 也必须是 t{n}"
    # 旧实现用的是同一套（这是「保持兼容」的对照物，不是复制粘贴的来源）。
    legacy = LEGACY_JS.read_text(encoding="utf-8")
    for token in ("id:`t${ti++}`", "id:`b${bi++}`", "id:`p${pi++}`"):
        assert token in legacy, f"旧实现的 {token} 找不到了，先确认 id 方案是不是变过"

    # 服务端只接受 [A-Za-z0-9_-]{1,64}，上面这套 id 全部落在里面。
    routes = CORE_ROUTES.read_text(encoding="utf-8")
    assert r"[A-Za-z0-9_-]{1,64}" in routes


def test_local_fallback_skips_the_notes_and_uses_chapters() -> None:
    """`local_fallback` 那份 summary_md 是 AI 不可用时服务端生成的机械稿。
    拿它构树只会把低质量输入放大成一屏节点——这是产品决定，不是遗漏。
    """
    tree = _code(TREE)
    assert 'task.summary_mode === "local_fallback" ? null : notesTree(task)' in tree
    # 旧实现同一条规则（test_detail_ui_contract.py 钉着它那一侧）。
    assert "task.summary_mode==='local_fallback'?null:notesTree(task)" in LEGACY_JS.read_text(
        encoding="utf-8"
    )


def test_the_chapter_fallback_is_capped_at_ten() -> None:
    """章节可能有几十个。一层铺满几十张卡等于没有结构。"""
    tree = _code(TREE)
    assert "CHAPTER_LIMIT = 10" in tree
    assert "evenlyPick(chapters, CHAPTER_LIMIT)" in tree


def test_tables_and_paragraphs_are_not_silently_dropped() -> None:
    """三份笔记模板里有两份直接点名要表格。不认它就是一屏竖线糊在正文里；
    普通段落同样是知识，旧旧版把它们静默丢掉了。
    """
    tree = _code(TREE)
    assert 'forcedKind' in tree and '"对比"' in tree, "表格行没有单独成节点"
    assert "isTableDivider" not in tree  # 这块解析是自己的，不复用聊天那份
    assert re.search(r"/\^\\\|\.\*\\\|\$/", tree), "找不到表格行的判据"
    assert "appendText" in tree, "普通段落没有并进所属的主干/分支"


# ── 2. 保存串行化（本批要修的那条已知缺陷）─────────────────────────────


def test_saving_is_serialised_and_never_races() -> None:
    """旧实现每拖完一个节点就发一条 PATCH，而 expected_mindmap_revision 要等
    上一条的响应回来才更新，于是连拖三个节点会并发三条、共用同一个 revision，
    后两条必然 409 且被静默吞掉——用户拖了三下只有第一下真的存进去（审计 A11）。
    """
    state = _code(STATE)
    assert _has(state, "export function queueSave", "export function queueSettle")
    # 有东西在飞就只进 pending 槽，一条请求都不发。
    assert "if (queue.inFlight) {" in state
    assert "send: null" in state

    for path in _sources():
        code = _code(path)
        assert "Promise.all" not in code, f"{path.name} 在并发发请求"
        assert "fetch(" not in code, f"{path.name} 绕过了契约层直接 fetch"
        assert "setInterval" not in code, f"{path.name} 自己起了一个定时器"

    hook = _code(HOOK)
    # 全模块只有这一个地方会真的发 PATCH。
    assert hook.count("updateMindmap(") == 1, "导图的 PATCH 有第二个出口了"
    assert _has(hook, "queueSave(queueRef.current", "queueSettle(queueRef.current")


def test_a_conflict_empties_the_queue_instead_of_retrying_forever() -> None:
    """待发的那一份是基于同一个已经过期的 revision 算的，发出去只会再吃一个 409。"""
    state = _code(STATE)
    block = state[state.index('if (outcome === "conflict")') :][:300]
    assert "needsRefresh: true" in block
    assert "send: null" in block
    hook = _code(HOOK)
    assert _has(hook, "status === 409", 'settle.current("conflict")', "invalidateTask")
    assert "本地未保存的修改已丢弃" in hook, "409 之后必须明说本地那份没了"


def test_every_write_puts_all_four_derivative_fields_back() -> None:
    """响应带回新的锁值。不写回本地，下一次保存必然 409。"""
    hook = _code(HOOK)
    block = hook[hook.index("patchTask(client, taskId, {") :][:600]
    for field in (
        "content_revision: result.content_revision",
        "mindmap_revision: result.mindmap_revision",
        "mindmap_source_signature: result.mindmap_source_signature",
        "summary_mode: result.summary_mode",
    ):
        assert field in block, f"写回时漏了 {field}"


def test_the_optimistic_lock_values_come_from_the_latest_task() -> None:
    """锁值必须现取。旧实现的 bug 正是它取了一份还没更新的任务对象。"""
    hook = _code(HOOK)
    assert "sourceSignature: current.mindmap_source_signature" in hook
    assert "expectedMindmapRevision: current.mindmap_revision" in hook
    api = _code(API_DETAIL)
    assert "expected_mindmap_revision: payload.expectedMindmapRevision" in api
    assert "source_signature: payload.sourceSignature" in api


# ── 3. 与服务端 schema 逐字对齐 ─────────────────────────────────────────


def test_the_overlay_limits_match_the_server_schema() -> None:
    """服务端 schema 变了而前端没跟上，用户会在 200 条那里撞一个没解释的 422。"""
    schemas = SCHEMAS.read_text(encoding="utf-8")
    block = schemas[schemas.index("class MindmapUpdateInput") :]
    block = block[: block.index("\n\n\n")]
    assert block.count("max_length=200") == 2, "服务端的 200 条上限变了"

    node_block = schemas[schemas.index("class MindmapNodeInput") :]
    node_block = node_block[: node_block.index("\n\n\n")]
    assert "max_length=80" in node_block and "min_length=1" in node_block
    assert "max_length=4000" in node_block

    position_block = schemas[schemas.index("class MindmapPositionInput") :]
    position_block = position_block[: position_block.index("\n\n\n")]
    assert "ge=-50000" in position_block and "le=50000" in position_block

    state = _code(STATE)
    assert "OVERLAY_LIMIT = 200" in state
    assert "TITLE_MAX = 80" in state
    assert "TEXT_MAX = 4000" in state
    assert "OFFSET_LIMIT = 50000" in _code(PANEL)


def test_the_two_hundred_cap_is_announced_before_it_bites() -> None:
    """撞上限之前先报数，撞上之后说清后果并挡住新增——而不是让服务端 422。"""
    state = _code(STATE)
    assert "OVERLAY_WARN_AT = 150" in state
    assert "已自定义 ${used}/${OVERLAY_LIMIT}" in state
    assert "export function canAddOverlay" in state
    hook = _code(HOOK)
    assert hook.count("canAddOverlay(") == 2, "节点改写与位置偏移两条路径都要过闸"
    panel = _code(PANEL)
    assert "usage.message" in panel, "上限提示没有显示出来"


def test_the_editor_caps_the_fields_at_the_server_limits() -> None:
    card = _code(CARD)
    assert "maxLength={TITLE_MAX}" in card
    assert "maxLength={TEXT_MAX}" in card
    assert "{label.length}/{TITLE_MAX}" in card, "没有字数计数，用户撞上限前看不到"


def test_a_signature_mismatch_discards_the_whole_overlay() -> None:
    """拿旧笔记的改写去套新树，会把用户改过的标题贴到一个完全无关的节点上。
    丢弃并说一句，比「尽力保住几条」诚实。
    """
    tree = _code(TREE)
    block = tree[tree.index("export function applyOverlay") :]
    assert "if (!matches) {" in block
    assert "discarded: hasAnything" in block
    hook = _code(HOOK)
    assert "STALE_HINT" in hook, "重建之后没有提示"
    state = _code(STATE)
    assert "笔记已更新，导图已按新内容重建" in state


def test_the_in_progress_edit_survives_a_rebuild() -> None:
    """轮询撞上正在编辑：先把已经敲进去的字落成覆盖层再重建（旧 mmFlushEdit）。"""
    hook = _code(HOOK)
    block = hook[hook.index("if (localRef.current.signature === signature) return;") :][:600]
    assert "const draft = draftRef.current;" in block, "重建时没有去读正在编辑的草稿"
    assert "prepareEdit(" in block
    assert "overrides.set(draft.id, prepared.value)" in block, "草稿没有落成覆盖层"
    card = _code(CARD)
    assert "draftRef.current = { id: node.id, label, text }" in card


# ── 4. 触屏与手势 ───────────────────────────────────────────────────────


def test_the_canvas_disables_native_touch_gestures() -> None:
    """旧实现没有 touch-action：触屏上单指一拖就变成整页滚动，双指变成页面缩放，
    导图自己一帧都收不到。
    """
    css = _css()
    canvas = "".join(body for selector, body in _rules(css) if selector.strip() == ".canvas")
    assert "touch-action: none" in canvas
    assert "touch-action" not in LEGACY_JS.read_text(encoding="utf-8"), (
        "旧实现现在也有 touch-action 了？那本条对照要重看"
    )


def test_pinch_to_zoom_exists_and_shares_the_focal_zoom_maths() -> None:
    """滚轮与双指只该有一套缩放算法，否则两条路会慢慢长歪。"""
    panel = _code(PANEL)
    assert "pinchRef" in panel and "pointersRef" in panel
    assert "pointers.size >= 2" in panel, "没有识别第二根手指"
    assert panel.count("zoomAt(") >= 3, "滚轮 / 按钮 / 双指要共用 zoomAt"
    layout = _code(LAYOUT)
    assert "export function zoomAt" in layout


def test_dragging_a_card_needs_a_real_movement() -> None:
    """不到阈值就还是一次普通单击，不动节点、不写库（旧实现同值 4px）。"""
    panel = _code(PANEL)
    assert "DRAG_THRESHOLD = 4" in panel
    assert "MM_DRAG_THRESHOLD=4" in LEGACY_JS.read_text(encoding="utf-8")


# ── 5. 时间跳转：一个契约、一个外观 ─────────────────────────────────────


def test_seek_is_the_only_time_jump_contract_here() -> None:
    for path in _sources():
        code = _code(path)
        assert "currentTime" not in code, f"{path.name} 绕过了 seek 契约"


def test_timestamps_reuse_the_shared_component() -> None:
    """导图卡片是全站第 6 个跳转入口，长相必须与前 5 个完全一致。"""
    card = _code(CARD)
    assert 'from "../detail/Timestamp"' in card
    assert "<Timestamp seconds={node.time} index={node.segmentIndex}" in card
    css = _css()
    for selector, _ in _rules(css):
        assert "timestamp" not in selector.lower(), f"{selector.strip()} 又画了一套时间戳"


def test_jumping_from_the_map_reveals_the_player_first() -> None:
    """知识图常常是全屏或单栏右侧在读，直接 seek 只会让音频在看不见的地方响。"""
    panel = _code(PANEL)
    assert "onBeforeSeek" in panel
    assert "if (fullscreen) setFullscreen(false)" in panel, "全屏下跳时间没有先退出全屏"
    page = _code(DETAIL_PAGE)
    assert "revealForMindmap" in page
    assert "SINGLE_COLUMN_MAX_WIDTH" in page, "单栏下没有切回播放器所在那一栏"


# ── 6. 反馈只有内联，没有原生弹窗 ───────────────────────────────────────


def test_no_native_dialogs() -> None:
    for path in _sources():
        code = _code(path)
        for forbidden in ("window.confirm", "window.prompt", "window.alert"):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"
        assert not re.search(r"(?<![\w.])confirm\s*\(", code), f"{path.name} 调了裸 confirm()"


def test_failures_offer_something_to_do() -> None:
    """409 给「刷新」，网络错误给「重试」。只报一句红字等于把人晾在那儿。"""
    hook = _code(HOOK)
    assert 'action: "refresh"' in hook, "409 之后没有给「刷新」这条出路"
    assert 'action: "retry"' in hook, "网络错误之后没有给「重试」这条出路"
    panel = _code(PANEL)
    assert 'map.notice.action === "refresh"' in panel
    assert 'map.notice.action === "retry"' in panel


# ── 7. 视觉纪律 ─────────────────────────────────────────────────────────


def test_font_sizes_come_only_from_the_token_scale() -> None:
    css = _css()
    declared = re.findall(r"font-size:\s*([^;]+);", css)
    assert declared, "mindmap.module.css 里一个 font-size 都没有，先确认文件是不是空了"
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
    css = _css()
    for value in re.findall(r"min-(?:height|width):\s*(\d+)px", css):
        assert int(value) >= 24, f"命中区 {value}px 低于 24px 下限"


def test_touch_pointers_get_a_bigger_hit_area() -> None:
    raw = CSS_PATH.read_text(encoding="utf-8")
    assert "@media (pointer: coarse)" in raw
    coarse = raw[raw.index("@media (pointer: coarse)") :]
    assert "44px" in coarse


def test_nothing_depends_on_hover_to_become_visible() -> None:
    """老实现的悬停显形在触屏上永久点不到（审计 D1）。这里「编辑」按钮走
    display 切换 + :focus-within，粗指针下常驻。
    """
    css = _css()
    for selector, body in _rules(css):
        assert not re.search(r"opacity:\s*0\s*;", body), f"{selector.strip()} 靠 hover 显形"
    assert ".card:focus-within .edit" in css, "键盘走进卡片时「编辑」也要出现"
    coarse = css[css.index("@media (pointer: coarse)") :]
    assert "display: inline-flex" in coarse, "触屏下「编辑」必须常驻"


def test_no_container_queries() -> None:
    """这一行工具只有一种形态。留一个尺寸容器等于邀请下一个人按宽度改形态。"""
    css = CSS_PATH.read_text(encoding="utf-8")
    assert "@container" not in css
    assert "container-type" not in css


def test_reduced_motion_zeroes_the_transitions() -> None:
    raw = CSS_PATH.read_text(encoding="utf-8")
    assert "@media (prefers-reduced-motion: reduce)" in raw
    block = raw[raw.index("@media (prefers-reduced-motion: reduce)") :]
    assert "transition: none" in block


def test_saturated_fills_stay_on_ration() -> None:
    """整张图上只有根节点与选中态的角标是黄的。一屏四十张卡片全上色等于没有重点。

    落在饱和填充上的描边与文字一律走 --text-on-accent：暗色下的 --line-default
    是奶油，压在黄底上只有 1.19:1。
    """
    css = _css()
    for selector, body in _rules(css):
        if "--brand-accent" not in body:
            continue
        for declared in re.findall(r"border(?:-color)?:\s*([^;]+);", body):
            assert "--text-on-accent" in declared, (
                f"{selector.strip()} 在黄底上用了会消失的描边色：{declared.strip()}"
            )
    # 选中态不是把整张卡染黄（那会和根节点撞成同一类东西）。
    selected = "".join(
        body for selector, body in _rules(css) if selector.strip() == '.card[data-selected="true"]'
    )
    assert "--brand-accent" not in selected
    assert "inset" in selected, "选中态没有那圈内描边"
