from html.parser import HTMLParser
from pathlib import Path

# Keep the UI contract test valid after moving or cloning the project.
ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "static/detail.html").read_text(encoding="utf-8")
JS = (ROOT / "static/detail.js").read_text(encoding="utf-8")
CSS = (ROOT / "static/detail.css").read_text(encoding="utf-8")
FOUNDATION_CSS = (ROOT / "static/foundation.css").read_text(encoding="utf-8")
INDEX_HTML = (ROOT / "static/index.html").read_text(encoding="utf-8")
INDEX_CSS = (ROOT / "static/styles.css").read_text(encoding="utf-8")
LOGIN_HTML = (ROOT / "static/login.html").read_text(encoding="utf-8")
LOGIN_CSS = (ROOT / "static/login.css").read_text(encoding="utf-8")
LOGIN_JS = (ROOT / "static/login.js").read_text(encoding="utf-8")
APP_JS = (ROOT / "static/app.js").read_text(encoding="utf-8")
AI_SETTINGS_JS = (ROOT / "static/ai-settings.js").read_text(encoding="utf-8")


class IdParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.attrs = {}

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if values.get("id"):
            self.attrs[values["id"]] = (tag, values)


def ids():
    parser = IdParser()
    parser.feed(HTML)
    return parser.attrs


def test_detail_has_persistent_status_error_and_independent_controls():
    nodes = ids()
    assert nodes["task-status"][1].get("role") == "status"
    assert nodes["page-error"][1].get("role") == "alert"
    assert "generate-summary" in nodes and "disabled" in nodes["generate-summary"][1]
    assert "generate-chapters" in nodes and "disabled" in nodes["generate-chapters"][1]
    assert "disabled" in nodes["question"][1]


def test_detail_title_can_be_renamed_with_keyboard_and_conflict_protection():
    nodes = ids()
    for node_id in ("task-title-edit", "task-title-form", "task-title-input", "task-title-cancel", "task-title-error"):
        assert node_id in nodes
    assert nodes["task-title-input"][1].get("maxlength") == "180"
    assert "function openTaskTitleEditor()" in JS
    assert "function saveTaskTitle(event)" in JS
    assert "expected_title_revision" in JS
    assert "fresh.title_revision!==state.task.title_revision" in JS
    assert "event.key==='Escape'" in JS
    assert ".task-title-form" in CSS and ".title-edit" in CSS


def test_state_matrix_and_empty_segments_gate_all_content_actions():
    assert "function canUseContent(task)" in JS
    assert "task.status==='success'&&Array.isArray(task.segments)&&task.segments.length>0" in JS
    for selector in ("#generate-summary", "#generate-chapters", "#summary-template", "#question"):
        assert selector in JS
    assert "task.status==='failed'" in JS
    assert "任务成功但转录片段为空" in JS


def test_loading_and_failure_clear_previous_task_content():
    assert JS.count("resetTaskContent()") >= 2
    assert "state.task=null" in JS
    assert "renderMarkdown('')" in JS
    assert "renderChapters([])" in JS
    assert "renderSegments([])" in JS
    assert "showPageError(error.message)" in JS


def test_success_restores_persisted_summary_and_ordered_chapters():
    assert "renderMarkdown(task.summary_md||'')" in JS
    assert "renderChapters(task.chapters||[])" in JS
    assert ".sort((a,b)=>Number(a.start||0)-Number(b.start||0))" in JS


def test_ai_note_single_and_range_timestamps_are_clickable_video_evidence():
    assert "function parseTimecode(value)" in JS
    assert "function normalizeTimecode(value)" in JS
    assert "[-–—~～至]" in JS
    assert "btn.dataset.start=String(start)" in JS
    assert "btn.dataset.end=String(end)" in JS
    assert "seek(start)" in JS
    assert "对应片段" in JS
    assert ".ts-link{display:inline-flex" in CSS


def test_local_fallback_is_not_presented_as_ai_notes_or_used_as_mindmap_source():
    assert "state.task.summary_mode==='local_fallback'" in JS
    assert "AI 笔记尚未生成成功" in JS
    assert "task.summary_mode==='local_fallback'?null:notesTree(task)" in JS
    assert "'summary_mode'" in JS


def test_summary_chapters_question_are_gated_and_api_errors_visible():
    assert JS.count("if(!canUseContent(state.task))") >= 2
    assert "generateContent('summary')" in JS
    assert "generateContent('chapters')" in JS
    assert "showPageError(error.message)" in JS
    assert "/questions`" in JS


def test_long_summary_has_refresh_safe_progress_and_inline_failure_recovery():
    nodes = ids()
    for node_id in (
        "summary-job-panel", "summary-job-title", "summary-job-percent",
        "summary-job-progress", "summary-job-detail", "summary-job-retry",
    ):
        assert node_id in nodes
    assert nodes["summary-job-progress"][1].get("role") == "progressbar"
    assert "function refreshSummaryJob()" in JS
    assert "function pollSummaryJob()" in JS
    assert "/summary-job`" in JS
    assert "可以离开或刷新页面，后台会继续处理" in JS
    assert "result.job" in JS and "summaryJobActive()" in JS
    assert ".summary-job-panel[data-status=\"failed\"]" in CSS
    # Summary failures stay inside the AI workspace instead of covering the player/header.
    assert "if(isChapters)showPageError(error.message);else renderSummaryJob" in JS


def test_existing_export_contract_remains_available():
    for fmt in ('data-export="txt"', 'data-export="srt"', 'data-export="vtt"', 'data-export="md"'):
        assert fmt in HTML
    assert "downloadExport(format)" in JS


def test_share_and_export_menus_escape_the_floating_header_clip():
    assert "$('#export-button').addEventListener('click'" in JS
    assert "$('#share-button').addEventListener('click'" in JS
    assert ".topbar{inset:12px auto auto 50%" in CSS
    assert "box-shadow:var(--detail-shadow);overflow:visible" in CSS
    assert "box-shadow:var(--detail-shadow);overflow:hidden" not in CSS


def test_liquid_glass_workspace_keeps_real_product_controls():
    nodes = ids()
    assert nodes["workspace-divider"][1].get("role") == "separator"
    assert nodes["workspace-divider"][1].get("aria-valuemin") == "32"
    assert '<span aria-hidden="true"></span></div>' not in HTML
    assert ".workspace-divider span" not in CSS
    assert nodes["transcript-search"][0] == "input"
    assert nodes["focus-mode"][1].get("aria-pressed") == "false"
    assert "function installDivider()" in JS
    assert "function applyTranscriptFilter()" in JS
    assert "function setFocusMode(enabled, persist = true)" in JS


def test_shared_dual_theme_foundation_and_reduced_motion_are_locked():
    for page in (HTML, INDEX_HTML, LOGIN_HTML):
        assert "/static/foundation.css?v=0.26.0" in page
        assert 'name="color-scheme" content="light dark"' in page
    for token in ("--vt-bg:#f4f3ef", "--vt-accent:#d95f3d", "--vt-radius-lg:16px"):
        assert token in FOUNDATION_CSS
    assert "@media(prefers-color-scheme:dark)" in FOUNDATION_CSS
    assert "--left-pane-size:43%" in CSS
    assert "@media(prefers-reduced-motion:reduce)" in FOUNDATION_CSS
    assert '/static/detail.css?v=0.27.1' in HTML
    assert '/static/ds-fluid-bg.js?v=2' in HTML
    assert "@media(prefers-reduced-transparency:reduce){.detail-ambient-canvas[data-ambient-ready]{opacity:.18}}" in CSS
    assert ':root[data-appearance="glass"] :where(.topbar,.notice-layer,.workspace,.workspace-footer){position:relative' not in CSS
    assert ':root[data-appearance="glass"] .workspace{z-index:1}' in CSS


def test_polished_icon_system_and_long_transcript_disclosure_are_present():
    assert 'class="icon-sprite"' in HTML
    for icon_id in ("icon-arrow-left", "icon-share", "icon-search", "icon-sparkles", "icon-moon"):
        assert f'id="{icon_id}"' in HTML
    assert "paraText.length > 280" in JS
    assert "is-collapsible" in JS
    assert "para-expand" in CSS


def test_flat_workspace_retires_ambient_glass_and_perpetual_login_motion():
    assert "ambient-light" not in HTML and "ambient-light" not in INDEX_HTML


def test_detail_topbar_arrival_keeps_its_center_transform():
    assert "animation:detail-topbar-arrive" in CSS
    assert "@keyframes detail-topbar-arrive" in CSS
    assert "transform:translateX(-50%) translateY(-5px) scale(.994)" in CSS
    assert "transform:translateX(-50%) translateY(0) scale(1)" in CSS
    assert "motion-stage" not in LOGIN_HTML and "aurora" not in LOGIN_HTML
    assert "backdrop-filter" not in CSS
    # 登录页只让紧凑登录舱承载玻璃，产品介绍直接留在动态场景里；
    # 光学反馈不能移动表单，且「减少透明度」必须退回稳定实色。
    assert 'backdrop-filter:blur(28px)' in LOGIN_CSS
    assert 'function installAuthOptics()' in LOGIN_JS
    assert 'data-appearance-settings' not in LOGIN_HTML
    assert '@media(prefers-reduced-transparency:reduce)' in LOGIN_CSS
    # 首页导航改用毛玻璃后这条禁令对 index 放开,但必须换来两个保证:玻璃只在滚动离开
    # 首屏后出现(首屏保持全透明),且"减少透明度"时退回实色,不把可读性押在模糊上。
    assert ".site-header[data-stuck]" in INDEX_CSS
    assert "@media(prefers-reduced-transparency:reduce){\n  .site-header[data-stuck]{-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--home-surface)}\n}" in INDEX_CSS
    assert ".topbar{position:fixed" in CSS and "background:var(--vt-surface)" in CSS


def test_frontier_interactions_remain_semantic_and_bounded():
    assert "function installOpticalChrome()" in JS
    assert "function activateTabWithTransition(" in JS
    assert "document.startViewTransition(apply)" in JS
    assert "function temporalTrace(event)" in JS
    assert "buildLangMenu();updateSearchUI();installDivider();loadTask();" in JS
    assert "installDivider();installOpticalChrome();loadTask();" not in JS
    assert "setTimeout(() => trace.remove(), 520)" not in JS
    assert ".workspace::after" in CSS
    assert "var(--glass-x,52%) var(--glass-y,0%)" in CSS
    assert "shell.dataset.opticHover = '';" in JS
    assert "shell.addEventListener('pointerenter', queuePaint" in JS
    assert "shell.removeAttribute('data-optic-hover')" in JS
    assert "shell.style.removeProperty('--glass-x')" not in JS
    assert ':root[data-appearance="glass"] .topbar:not([data-optic-hover])::after{opacity:0}' in CSS
    assert ':root[data-appearance="glass"] .topbar[data-optic-hover]::after{opacity:.96}' in CSS
    assert ".segments::before" in CSS
    assert ".temporal-trace{position:fixed" in CSS
    assert ".temporal-trace{display:none!important}" in CSS
    assert "@media(max-width:820px),(prefers-reduced-motion:reduce)" in CSS


def test_teacher_chat_and_detailed_two_sided_mindmap_are_real_product_controls():
    nodes = ids()
    for node_id in (
        "conversation-select", "conversation-new", "conversation-export", "conversation-delete",
        "ask-context", "mindmap-canvas", "mindmap-zoom-in", "mindmap-zoom-out", "mindmap-fit",
        "mindmap-view-full", "mindmap-view-titles", "mindmap-toggle-all", "mindmap-minimap",
        "mindmap-detail", "mindmap-seek", "mindmap-ask", "mindmap-fullscreen",
        "mindmap-auto-layout", "mindmap-minimap-toggle", "mindmap-minimap-canvas",
    ):
        assert node_id in nodes
    for contract in (
            "function loadConversations(", "function renderConversationMessages(",
            "function buildMindmapData(", "function fitMindmap(", "function zoomMindmap(",
            "openAskForNode(node)", "function visibleMindmapNodes(", "function renderMindmapMinimap(",
            "function setMindmapFullscreen(", "function startMindmapNodeDrag(",
            "function openMindmapEditor(", "function persistMindmap(", "function autoLayoutMindmap(",
            "function commitMindmapEdit(", "function cancelMindmapEdit(", "MM_DRAG_THRESHOLD",
    ):
        assert contract in JS
    assert "最后一次交流 7 天后清理" in HTML
    assert ".teacher-followups" in CSS and ".mm-card.is-selected" in CSS
    assert "Markdown 对比表不能被略过" in JS
    assert "普通正文同样是知识" in JS
    assert ".mm-canvas-stage" in CSS and ".mm-card-text" in CSS and ".mm-minimap-svg" in CSS
    assert "body.vt-map-fullscreen" in CSS
    assert "全图导航" in HTML and "双击节点就地编辑" in HTML


def test_mindmap_nodes_drag_anywhere_and_edit_in_place():
    """0.14.6：拖动绑在整张卡片上，编辑在节点原地进行，六点手柄和模态编辑器都已删除。"""
    # 拖动入口是卡片本身，不再是那个 22×22 的手柄按钮
    assert "card.addEventListener('pointerdown',event=>startMindmapNodeDrag(event,node,card))" in JS
    assert "mm-drag-handle" not in JS and ".mm-drag-handle" not in CSS
    # 阈值内的位移仍算单击，不该产生位移或写库
    assert "MM_DRAG_THRESHOLD=4" in JS and "Math.hypot(dx,dy)<MM_DRAG_THRESHOLD" in JS
    # 节点坐标不能再被首次自动布局的 width / height 夹住；松手后扩展世界边界并保持视口不跳
    assert "layout.left=start.left+dx/scale" in JS and "layout.top=start.top+dy/scale" in JS
    assert "function reframeMindmapWorld(" in JS and "reframeMindmapWorld(node.id)" in JS
    assert "Math.min(state.mindmap.width-layout.width" not in JS
    assert "#mindmap>.mindmap-minimap" in CSS and "height:126px;max-height:calc(100% - 28px)" in CSS
    # 模态编辑器整套（HTML / CSS / JS）已经不存在
    assert "mindmap-editor" not in HTML and "mindmap-editor" not in CSS and "mindmap-editor" not in JS
    assert "mindmap-node-title" not in HTML and "mindmap-node-text" not in HTML
    # 就地编辑用 contenteditable + 卡片内工具条
    assert "MM_EDIT_MODE" in JS and "el.contentEditable=MM_EDIT_MODE" in JS
    assert ".mm-card.is-editing" in CSS and ".mm-edit-actions" in CSS and ".is-editing-field" in CSS
    # 长度上限沿用原编辑器的 80 / 4000
    assert "MM_TITLE_MAX=80" in JS and "MM_TEXT_MAX=4000" in JS
    assert "detail.js?v=0.25.5" in HTML and "detail.css?v=0.27.1" in HTML


def test_mindmap_stays_in_right_pane_and_timestamp_reveals_video():
    """导图默认不能抢占左栏；导航和时间跳转仍应完整、可见。"""
    assert ".right-content.is-mindmap-active{display:flex;min-width:0;min-height:0;overflow:hidden" in CSS
    assert ".right-content.is-mindmap-active #panel-mindmap{display:flex;flex:1 1 0;min-width:0;min-height:0;width:100%;max-width:100%;height:auto" in CSS
    assert ".right-content.is-mindmap-active #panel-mindmap .mindmap{flex:1 1 0;min-width:0;width:100%;max-width:100%;height:auto;min-height:0;box-sizing:border-box}" in CSS
    assert ".mindmap-controls{flex:1;min-width:0" in CSS
    assert "overflow-x:auto;overflow-y:hidden" in CSS
    assert "const isMindmap = button.dataset.rightTab === 'mindmap';" in JS
    assert "rightContent.classList.toggle('is-mindmap-active', isMindmap)" in JS
    assert "vt-map-wide" not in JS and "vt-map-wide" not in CSS
    # 面板 hidden 时 offsetWidth 为 0；首次显示后必须重新量卡片，再绘制缩略图节点。
    assert "layoutMeasured: false" in JS
    assert "state.mindmap.layoutMeasured=false;" in JS
    assert "if (isMindmap && !state.mindmap.layoutMeasured)" in JS
    assert "paintMindmap({ fit: false });" in JS
    assert "state.mindmap.layoutMeasured = true;" in JS
    assert "subtitlesRendered: false, mindmapRendered: false" in JS
    assert "if (button.dataset.leftTab === 'subtitles') ensureSubtitlesRendered();" in JS
    assert "if (isMindmap) ensureMindmapRendered();" in JS
    assert "body:not(.vt-map-fullscreen) .right-content.is-mindmap-active .mindmap-controls>button:not(#mindmap-fullscreen){display:none}" in CSS
    assert "body:not(.vt-map-fullscreen) .right-content.is-mindmap-active #mindmap>.mindmap-minimap{display:none}" in CSS
    assert "body:not(.vt-map-fullscreen) .right-content.is-mindmap-active #mindmap-fullscreen{display:inline-flex" in CSS
    assert "function revealVideoForTimestampJump()" in JS
    assert "setMindmapFullscreen(false,{fit:false})" in JS
    assert "setFocusMode(false)" in JS and "setPlayerCollapsed(false)" in JS
    assert "function jumpMindmapToVideo(node)" in JS
    assert "if(jump)jumpMindmapToVideo(node);" in JS
    assert "if(node)jumpMindmapToVideo(node);" in JS


def test_ask_workspace_has_one_message_scroller_and_a_non_overlapping_composer():
    """询问 AI 的工具栏、消息历史和输入框必须是稳定的三段式布局。"""
    nodes = ids()
    assert nodes["answer-list"][1].get("role") == "log"
    assert nodes["answer-list"][1].get("aria-label") == "对话内容"
    assert nodes["answer-list"][1].get("tabindex") == "0"
    assert "const isAsk = button.dataset.rightTab === 'ask';" in JS
    assert "rightContent.classList.toggle('is-ask-active', isAsk)" in JS
    assert ".right-content.is-ask-active{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden" in CSS
    assert ".right-content.is-ask-active #panel-ask{display:flex;flex:1 1 0;flex-direction:column;min-width:0;min-height:0" in CSS
    assert ".right-content.is-ask-active #answer-list{flex:1 1 auto;min-height:0;max-width:none;box-sizing:border-box;overflow-y:auto" in CSS
    assert ".right-content.is-ask-active #answer-list.is-empty{overflow-y:hidden;overscroll-behavior:none;scrollbar-gutter:auto" in CSS
    assert ".right-content.is-ask-active #answer-list.is-empty::-webkit-scrollbar{display:none}" in CSS
    assert ".right-content.is-ask-active .ask-form{flex:none;position:relative" in CSS
    assert ".right-content.is-ask-active .ask-form{flex:none;position:relative;width:min(100%,780px);padding:10px 0 max(6px,env(safe-area-inset-bottom));border-top:0;background:transparent}" in CSS
    assert ".right-content.is-ask-active{display:block;overflow:visible;padding:0 16px 24px}" in CSS
    assert "padding-bottom:102px" not in CSS
    assert "list.classList.add('is-empty');list.scrollTop=0" in JS
    assert "list.classList.remove('is-empty')" in JS
    assert "list.scrollTop=list.scrollHeight" in JS
    assert "panel.scrollTop=panel.scrollHeight" not in JS
    assert 'rows="1"' in HTML and 'placeholder="继续问这条视频…"' in HTML
    assert 'class="composer-source"' in HTML and 'class="composer-shortcuts"' in HTML
    assert '.ask-composer{padding:8px 9px 7px 12px' in CSS
    assert 'grid-template-areas:"input send" "meta send"' in CSS
    assert '.composer-hint{grid-area:meta' in CSS
    assert '.ask-send{grid-area:send' in CSS
    assert 'field-sizing:content' in CSS
    assert '/static/detail.css?v=0.27.1' in HTML
    assert '/static/detail.js?v=0.25.5' in HTML


def test_mindmap_fullscreen_has_its_own_height_chain_when_other_view_modes_are_on():
    """全屏导图必须覆盖播放器收起/专注模式叠加时的普通模式几何约束。"""
    assert "body.vt-map-fullscreen .right-content{display:flex;flex:1 1 0;flex-direction:column;height:auto;min-height:0" in CSS
    assert "body.vt-map-fullscreen #panel-mindmap{display:flex;flex:1 1 0;flex-direction:column;height:auto;min-height:0" in CSS
    assert "body.vt-map-fullscreen .mindmap{flex:1 1 0;height:auto;min-height:0}" in CSS
    assert "body.vt-map-fullscreen.vt-focus-mode .workspace{align-self:stretch;height:auto;max-width:none}" in CSS
    # setMindmapFullscreen 只切换全屏 class，不清除用户先前选择的专注/播放器状态。
    fullscreen = JS.split("function setMindmapFullscreen", 1)[1].split("function installMindmapGestures", 1)[0]
    assert "classList.toggle('vt-map-fullscreen'" in fullscreen
    assert "player-collapsed" not in fullscreen and "vt-focus-mode" not in fullscreen


def test_mindmap_fullscreen_overrides_normal_desktop_shell_margins():
    assert ":root[data-appearance] body.vt-map-fullscreen .workspace{" in CSS
    assert "inset:0!important" in CSS
    assert "margin:0!important" in CSS
    assert "height:100dvh" in CSS
    assert ":root[data-appearance] body.vt-map-fullscreen #panel-mindmap{" in CSS


def test_player_uses_full_width_black_well_without_growing_the_video():
    assert "width:calc(100% - 32px)" in CSS
    assert "aspect-ratio:16/9" in CSS
    assert ".player-shell video,.bili-frame,.yt-frame,.player-shell iframe.yt-frame{width:100%;height:100%" in CSS
    assert "background:#000" in CSS


def test_douyin_zero_storage_task_uses_the_official_embedded_player():
    assert "function douyinIdOf(source)" in JS
    assert "const DOUYIN_PLAYER_ORIGIN = 'https://open.douyin.com'" in JS
    assert "${DOUYIN_PLAYER_ORIGIN}/player/video?vid=" in JS
    assert "frame.className='douyin-frame'" in JS
    assert "frame.scrolling='no'" in JS
    assert "frame.referrerPolicy='no-referrer'" in JS
    assert "autoplay; fullscreen; picture-in-picture" in JS
    assert "const loadTimer=setTimeout(failed,10000)" in JS
    assert "const DOUYIN_EMBED_WIDTH = 1280" in JS
    assert "const DOUYIN_EMBED_HEIGHT = 755" in JS
    assert "frame.width=DOUYIN_EMBED_WIDTH;frame.height=DOUYIN_EMBED_HEIGHT" in JS
    assert "new ResizeObserver(sync)" in JS
    assert ".player-shell.douyin-mode{aspect-ratio:1280/755" in CSS
    assert ".douyin-frame{position:absolute" in CSS
    assert "transform:scale(var(--douyin-scale,.5))" in CSS
    # 来源说明条已移除，转录工具栏直接上移到播放器下方，页内 seek 能力不受影响。
    assert 'id="truth-banner"' not in HTML
    assert ".truth-banner" not in CSS and ".truth-copy" not in CSS and ".truth-action" not in CSS
    assert "renderPlayerTruth" not in JS
    assert "视频流始终来自抖音，不经过本地服务" in JS
    assert "douyin:${_dyid}" in JS
    # 转录、字幕、章节和 AI 笔记共用 seek()；抖音分支只能控制当前官方 iframe，不能再打开新页。
    douyin_seek = JS.split("if (state.task && state.task.source_type === 'douyin' && douyin.frame)", 1)[1].split("// 其余无本地媒体的平台任务", 1)[0]
    assert "douyinRequestSeek(seconds)" in douyin_seek
    assert "setMobilePane('transcript', { top: true })" in douyin_seek
    assert "window.open" not in douyin_seek
    assert "跳转当前抖音播放器到" in JS
    assert "vt_nonce" in JS and "crypto.getRandomValues" in JS


def test_player_can_collapse_to_hand_its_height_to_the_transcript():
    nodes = ids()
    assert nodes["toggle-player"][1].get("aria-pressed") == "false"
    assert "function setPlayerCollapsed(" in JS
    # 折叠必须靠高度收到 0，不能 display:none —— 否则 YouTube iframe 被卸载重载，展开后要重新起播
    assert "body.player-collapsed .player-shell{height:0}" in CSS
    assert "vt-player-collapsed" in JS


def test_playhead_feedback_links_segment_paragraph_and_timestamp_accessibly():
    """播放进度只更新真实当前句，跨句才滚动，时间戳同时暴露可访问状态。"""
    assert "function highlightSegment(playheadSeconds = null, { scroll = true } = {})" in JS
    assert "timestamp.setAttribute('aria-current', 'true')" in JS
    assert "timestamp.removeAttribute('aria-current')" in JS
    assert "para.toggleAttribute('data-current', on)" in JS
    assert "--playback-progress" in JS and "--playback-progress" in CSS
    assert "highlightSegment(player.currentTime,{scroll:changed})" in JS
    assert 'timestamp[aria-current="true"]' in CSS


def test_transcript_controls_share_a_compact_responsive_commandbar():
    assert 'class="transcript-commandbar"' in HTML
    # 0.12.5：单行 flex 指挥条。旧版是双列 grid + 720px 容器查询，
    # 而左栏默认宽度约 640px 恒低于该阈值，导致工具条在正常宽度下就固定折成两行（80px）。
    assert ".transcript-commandbar{position:relative;flex:0 0 auto;display:flex" in CSS
    assert "@container transcript-pane (max-width:520px)" in CSS
    assert "@container transcript-pane (max-width:720px)" not in CSS
    assert "grid-template-columns:minmax(260px,.92fr) minmax(0,1.35fr)" not in CSS
    # 翻译进度条不能再独占一行把转录顶下去
    assert ".translate-progress{position:absolute" in CSS
    assert ".translate-progress:empty{display:none}" in CSS


def test_transcript_search_marks_every_hit_and_offers_navigation():
    nodes = ids()
    for node_id in ("search-nav", "search-count", "search-prev", "search-next", "search-clear"):
        assert node_id in nodes, f"缺少搜索导航控件 #{node_id}"
    assert "function markHits(" in JS and "function gotoHit(" in JS
    assert "mark.className = 'vt-hit'" in JS
    assert "mark.vt-hit.is-current" in CSS
    # 命中不再靠隐藏其它段落来体现：过滤只作为 ⋯ 菜单里的可选项
    assert "filter-matches" in nodes
    # 中文输入法组字期间不能触发搜索（否则打「规划」时 guihua 阶段列表会闪）
    assert "compositionstart" in JS and "compositionend" in JS and "search.composing" in JS
    # 命中落在折叠段落里要自动展开，否则 line-clamp 会把它裁掉
    assert ".para.is-collapsible:not(.is-expanded)" in JS
    # 三个 tab 都能搜
    for key in ("subtitles", "chapters"):
        assert f"'{key}'" in JS


def test_translate_language_is_selectable_and_buttons_keep_their_icons():
    nodes = ids()
    assert nodes["translate-lang"][1].get("aria-haspopup") == "menu"
    assert "target_lang:lang" in JS
    assert "vt-translate-lang" in JS
    # 工具按钮里现在是 <svg>：任何用 textContent 存取按钮文案的写法都会把图标冲掉
    assert "btn.textContent='翻译中…'" not in JS
    assert "btn.textContent='分段中…'" not in JS
    assert JS.count("classList.add('is-busy')") >= 2


def test_ai_settings_live_on_home_and_personal_keys_are_account_scoped():
    assert "data-ai-settings" not in HTML
    assert "data-ai-settings" in INDEX_HTML
    assert "const PERSONAL_KEY_PREFIX = 'vt_ai_config:'" in AI_SETTINGS_JS
    assert "`${PERSONAL_KEY_PREFIX}${currentUser.id}`" in AI_SETTINGS_JS
    assert "if (!scopedKey || isAdmin) return null" in AI_SETTINGS_JS
    assert "window.VTAI = { headers, load, open, ready }" in AI_SETTINGS_JS
    assert "await window.VTAI.ready()" in JS


# ---------------------------------------------------------------------------
# v0.12.6 指挥条重做 + 滚动修复
# 这一组锁住 6 个实测出来的缺陷,防止后续改动回退。
# ---------------------------------------------------------------------------

def test_command_bar_has_browse_and_search_modes():
    """0.12.5 把 tabs + 搜索 + 4 个工具全塞进 507px 一行,实测搜索输入框只剩 4px 宽
    (padding 16 + gap 14 + 图标 16 + 导航条 83 = 129,只剩 4),用户看不见自己输入的字。
    改成两态:平时搜索缩成一个图标,激活后整行让给它(实测输入框 437px / 输入后 290px)。"""
    nodes = ids()
    assert nodes["transcript-commandbar"][1].get("data-mode") == "browse"
    assert "search-toggle" in nodes and "search-back" in nodes
    assert '.transcript-commandbar[data-mode="browse"] .transcript-search{display:none}' in CSS
    assert '.transcript-commandbar[data-mode="search"] .content-tabs' in CSS
    # 输入框必须能撑开,不能再被导航条挤没
    assert ".transcript-search input{flex:1 1 auto;width:auto;min-width:80px" in CSS
    assert "function openSearch()" in JS and "function closeSearch()" in JS
    assert "on('#search-toggle','click',openSearch)" in JS


def test_scroll_helper_replaces_broken_smooth_scroll_into_view():
    """左栏 .left-pane 带 container-type:inline-size(响应式指挥条在用),CSS containment 会让
    Chrome 静默吞掉 smooth 版滚动 —— 实测发起后 scrollTop 2.5 秒纹丝不动,而同一元素用
    behavior:'instant' 立刻到位。受影响的是「搜索跳下一处」和「播放时转录跟随」两处。"""
    assert "scrollIntoView({ block: 'center', behavior: 'smooth' })" not in JS
    assert "scrollIntoView({ block: 'nearest', behavior: 'smooth' })" not in JS
    assert "function scrollElementIntoView(" in JS
    assert "scrollElementIntoView(current, { block: 'center' })" in JS
    assert "scrollElementIntoView(activeEl, { block: 'nearest' })" in JS
    # 页面不可见时浏览器完全不触发 rAF,缓动一帧都不会跑,必须直接跳
    assert "document.hidden) { box.scrollTop = to;" in JS


def test_translate_button_shows_target_language_on_its_face():
    """0.12.5 只有一个地球图标,目标语言藏在 title 里,必须悬停才知道点下去会翻成什么。"""
    nodes = ids()
    assert "translate-badge" in nodes
    assert "const LANG_BADGE = {" in JS
    assert "badge.textContent = langBadge(code)" in JS
    assert ".lang-badge{" in CSS


def test_translation_visibility_is_loaded_from_task_and_persisted_separately_from_cache():
    assert "showTranslation: false" in JS
    assert "state.showTranslation=Boolean(task.translation_visible)" in JS
    assert "/translation-visibility" in JS


def test_translation_cache_is_bound_to_target_language_and_language_menu_locks_while_running():
    assert "let cacheMatchesLanguage=state.task.translation_lang===lang;" in JS
    assert "const slice=cacheMatchesLanguage?state.task.translations.slice(start,start+BATCH):[];" in JS
    assert "if(!cacheMatchesLanguage){state.task.translations=Array(total).fill('');cacheMatchesLanguage=true;}" in JS
    assert "state.task.translation_lang=res.target||lang;" in JS
    assert "if(langButton)langButton.disabled=true;" in JS
    assert "Boolean(task.translation_visible)&&task.translation_lang===currentLang()" in JS
    assert "state.task.translation_lang===currentLang()&&Array.isArray(state.task.translations)" in JS
    assert "Boolean(state.task.translation_visible)&&state.task.translation_lang===code" in JS
    assert "const generation=(globalThis.crypto&&crypto.randomUUID)?crypto.randomUUID()" in JS
    assert "translation_generation:generation,begin_translation:!generationStarted" in JS
    assert "generationStarted=true;" in JS


def test_same_language_translation_skip_keeps_the_existing_display_preference():
    assert "if(res.skipped){" in JS
    assert "未调用翻译模型" in JS
    # Do not opt the user into translated-text display until an actual model response exists.
    assert "if(!receivedTranslation&&(res.translations||[]).some((text)=>String(text||'').trim()))" in JS
    assert "if(!state.showTranslation)await setTranslationVisibility(true);" in JS


def test_stale_editors_and_mindmap_snapshots_send_their_source_versions():
    assert "expected_content_revision:sourceRevision" in JS
    assert "expected_summary_signature:sourceSignature" in JS
    assert "source_signature:state.task.mindmap_source_signature" in JS
    assert "expected_mindmap_revision:Number(state.task.mindmap_revision)||0" in JS


def test_old_conversations_are_marked_read_only_after_transcript_revision_changes():
    assert "conversationIsStale(thread)" in JS
    assert "此对话基于旧字幕，仅可查看或导出" in JS
    assert "conversationIsStale(activeConversationThread())" in JS
    assert "' · 旧字幕'" in JS


def test_conversation_switches_and_task_list_refreshes_drop_out_of_order_responses():
    assert "chatListRequest: 0, chatThreadRequest: 0" in JS
    assert "const request=++state.chatThreadRequest" in JS
    assert "request!==state.chatThreadRequest||state.chatThreadId!==threadId" in JS
    assert "const request=++state.chatListRequest" in JS
    assert "request!==state.chatListRequest" in JS
    assert "taskLoadRequest: 0" in APP_JS
    assert "const request = ++state.taskLoadRequest" in APP_JS
    assert "if (request !== state.taskLoadRequest) return false" in APP_JS


def test_detail_preferences_are_scoped_to_the_authenticated_user():
    assert "const me=await api('/api/me',{silent401:true})" in JS
    assert "const scope = state.userId ? `user:${state.userId}` : `task:${state.taskId || 'unknown'}`" in JS
    assert "localStorage.getItem(preferenceKey(base))" in JS
    assert "localStorage.setItem(preferenceKey(base), String(value))" in JS
    assert "discardLegacyPreferences()" in JS
    for legacy_write in (
        "localStorage.setItem(LANG_KEY",
        "localStorage.setItem('vt-detail-focus'",
        "localStorage.setItem('vt-player-collapsed'",
        "localStorage.setItem('vt-detail-left-pane'",
    ):
        assert legacy_write not in JS


def test_segment_edit_immediately_replaces_all_invalidated_local_derivatives():
    for assignment in (
        "state.task.paragraphs=result.paragraphs||[]",
        "state.task.summary_md=result.summary_md||''",
        "state.task.chapters=result.chapters||[]",
        "state.task.mindmap=result.mindmap||{}",
    ):
        assert assignment in JS
    assert "renderChapters(state.task.chapters);renderMarkdown(state.task.summary_md);refreshMindmap();" in JS


def test_filter_matches_lives_in_the_search_bar_not_the_overflow_menu():
    """「仅显示命中段落」只有搜索时才有意义,埋在 ⋯ 二级菜单里没人找得到。"""
    more_menu = HTML.split('id="transcript-more-menu"')[1].split("</div>")[0]
    assert "filter-matches" not in more_menu
    search_nav = HTML.split('id="search-nav"')[1].split("</div>")[0]
    assert "filter-matches" in search_nav


def test_tool_icons_are_grouped_with_separators():
    """4 个 34px 图标等距排开会糊成一片,分不出哪些是一类;组间加间距和竖分隔线。"""
    assert HTML.count('class="tool-group"') == 4
    assert ".tool-group+.tool-group{padding-left:4px;border-left:1px solid var(--vt-border)}" in CSS


def test_cmd_f_opens_in_page_search():
    """0.12.5 没绑 ⌘F,按下去走的是浏览器原生查找 —— 它认不出我们的命中计数,
    也跳不到我们标记的 mark 上。"""
    assert "event.metaKey||event.ctrlKey" in JS
    assert "event.key!=='f'&&event.key!=='F'" in JS
    assert "event.preventDefault();openSearch();" in JS


def test_search_query_survives_leaving_search_mode():
    """退出搜索态时保留查询和高亮,并让搜索图标保持点亮,提示还有筛选生效中。"""
    assert "toggle.dataset.hasQuery = String(has)" in JS
    assert '#search-toggle[data-has-query="true"]{' in CSS


def test_mobile_detail_uses_reachable_workspaces_instead_of_one_long_page():
    assert 'id="mobile-pane-switch"' in HTML
    assert 'data-mobile-pane="transcript"' in HTML
    assert 'data-mobile-pane="ai"' in HTML
    assert ".mobile-pane-switch{display:none}" in CSS
    assert "body.mobile-pane-ai .right-pane{display:flex}" in CSS
    assert "function setMobilePane(next" in JS
    assert "mobilePaneScroll[mobilePane] = workspace.scrollTop" in JS


def test_mindmap_time_jump_restores_the_mobile_video_workspace():
    assert "setMobilePane('transcript',{top:true});seek(node.time,node.segmentIndex)" in JS


def test_bilibili_video_surface_toggles_in_place_without_opening_origin_page():
    """B站画面区应在工作台内暂停/继续，不能把用户送去新的 B站 页面。"""
    assert "const bili = { frame: null, control: null" in JS
    assert "function biliCurrentTime()" in JS
    assert "function biliSetPlayback(seconds, playing)" in JS
    assert "function biliTogglePlayback()" in JS
    assert "function biliMount(shell, bvid)" in JS
    assert "biliSetPlayback(seconds, true)" in JS
    assert "control.className = 'bili-surface-toggle'" in JS
    assert "frame.setAttribute('allow', 'autoplay; fullscreen')" in JS
    assert ".bili-surface-toggle{appearance:none;position:absolute" in CSS
    bili_controls = JS.split("function biliMount(shell, bvid)", 1)[1].split("function seek(seconds", 1)[0]
    assert "window.open" not in bili_controls
