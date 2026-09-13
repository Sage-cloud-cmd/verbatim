from __future__ import annotations

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CONTENT = (ROOT / "extension" / "content.js").read_text(encoding="utf-8")
BACKGROUND = (ROOT / "extension" / "background.js").read_text(encoding="utf-8")
PANEL = (ROOT / "extension" / "panel.js").read_text(encoding="utf-8")


def test_caption_extraction_uses_browser_session_and_three_ordered_levels():
    assert "credentials: 'include'" in CONTENT
    html = CONTENT.index("readTracksFromWatchHtml")
    main_world = CONTENT.index("readTracksFromMainWorld", html + 1)
    transcript_panel = CONTENT.index("readTracksFromTranscriptPanel", main_world + 1)
    assert html < main_world < transcript_panel
    assert "ytInitialPlayerResponse" in CONTENT
    assert "fmt', 'json3'" in CONTENT


def test_track_preference_and_spa_handling_are_present():
    assert "track.kind === 'asr' ? 1 : 0" in CONTENT
    assert "navigator.languages" in CONTENT
    assert "/^zh(?:-|$)/i" in CONTENT
    assert "yt-navigate-finish" in CONTENT


def test_no_subtitle_and_local_import_errors_are_user_facing():
    assert "这个视频没有可读取的字幕，当前版本不会下载视频或音频" in CONTENT
    for code in ("TOKEN_INVALID", "QUEUE_FULL", "WORKBENCH_UNREACHABLE"):
        assert code in BACKGROUND


def test_token_is_sent_only_from_extension_background():
    assert "X-Import-Token" in BACKGROUND
    assert "X-Import-Token" not in CONTENT
    assert "chrome.storage.local" in BACKGROUND


def test_html_parser_uses_the_watch_page_caption_boundary_before_balanced_json_fallback():
    assert "html.indexOf('\"captions\":')" in CONTENT
    assert "html.indexOf(',\"videoDetails\"'" in CONTENT
    assert "readJsonObject" in CONTENT


def test_caption_body_is_limited_to_known_youtube_timedtext_hosts():
    assert "function trustedCaptionUrl" in CONTENT
    assert "url.protocol === 'https:'" in CONTENT
    assert "['www.youtube.com', 'm.youtube.com', 'youtube.com']" in CONTENT


def test_json3_parser_preserves_float_seconds_and_omits_unknown_end():
    assert "Number(event.tStartMs || 0) / 1000" in CONTENT
    assert "Number(event.dDurationMs || 0) / 1000" in CONTENT
    assert "if (duration > 0) segment.end = start + duration" in CONTENT


def test_dom_transcript_is_explicitly_a_last_fallback():
    assert "显示文字记录|show transcript" in CONTENT
    assert "ytd-transcript-segment-renderer" in CONTENT
    assert "Final fallback: visible transcript panel" in CONTENT


def test_import_payload_is_bounded_and_contains_only_transcript_fields():
    assert "const MAX_SEGMENTS = 20000" in CONTENT
    assert "segments: payload.segments" in BACKGROUND
    assert "text: ''" in BACKGROUND
    assert "language: payload.language || 'auto'" in BACKGROUND


def test_selected_caption_track_language_is_preserved_for_import():
    assert "return { segments, language: String(track.languageCode || 'auto') || 'auto' };" in CONTENT
    assert "language = caption.language;" in CONTENT
    assert "language," in CONTENT


def test_popup_recognises_current_video_pages_from_one_three_platform_definition():
    popup = (ROOT / "extension" / "popup.js").read_text(encoding="utf-8")
    platforms = (ROOT / "extension" / "popup-platforms.js").read_text(encoding="utf-8")
    bridge = (ROOT / "extension" / "popup-bridge.js").read_text(encoding="utf-8")
    assert "url.pathname === '/watch'" in platforms
    assert "platform === 'bilibili'" in platforms
    assert "platform === 'douyin'" in platforms
    assert "VT_GET_PAGE_STATE" in bridge
    assert "VT_EXTRACT" in popup


def test_popup_repairs_old_youtube_tabs_and_keeps_a_background_fallback():
    popup_html = (ROOT / "extension" / "popup.html").read_text(encoding="utf-8")
    popup = (ROOT / "extension" / "popup.js").read_text(encoding="utf-8")
    bridge = (ROOT / "extension" / "popup-bridge.js").read_text(encoding="utf-8")
    assert '<script src="popup-bridge.js"></script>' in popup_html
    assert "chrome.scripting.insertCSS" in bridge
    assert "files: ['panel.js']" in bridge and "files: ['content.js']" in bridge
    assert "__VT_PANEL_READY__" in bridge and "__VT_YOUTUBE_CONTENT_READY__" in bridge
    assert "__VT_PANEL_READY__ = true" in PANEL and "__VT_YOUTUBE_CONTENT_READY__ = true" in CONTENT
    assert "activeImportMode = 'background'" in popup
    assert "startBackgroundImport(activePlatform, activeTab.url, 'current')" in popup
    assert "请刷新视频页面后再试" not in popup


def test_popup_accepts_pasted_platform_links_without_clipboard_permission():
    popup_html = (ROOT / "extension" / "popup.html").read_text(encoding="utf-8")
    popup_js = (ROOT / "extension" / "popup.js").read_text(encoding="utf-8")
    platforms = (ROOT / "extension" / "popup-platforms.js").read_text(encoding="utf-8")
    manifest = (ROOT / "extension" / "manifest.json").read_text(encoding="utf-8")
    assert 'id="link-form"' in popup_html and 'id="link-input"' in popup_html
    assert "function vtPopupExtractPlatformURL(value)" in platforms
    for start_type in ("VT_YOUTUBE_START", "VT_BILIBILI_START", "VT_DOUYIN_START"):
        assert start_type in platforms
    assert "YouTube / B 站 / 抖音" in popup_html
    assert "VT_POPUP_STATE" in popup_js and "可以关闭此窗口" in popup_js
    assert "VT_POPUP_CONNECTION" in popup_js
    assert "importToken" not in popup_js
    assert "navigator.clipboard" not in popup_js
    assert "clipboardRead" not in manifest


def test_popup_current_video_action_switches_from_transcribe_to_view():
    """同一个视频已经转过了，弹窗的主操作要从「转录」变成「查看任务」。

    这条规则原先由旧「数据与空间」弹窗的契约测试
    （`tests/test_storage_ui_contract.py`）顺带守着，那份文件因为在模块顶层
    读旧首页而整体作废；规则只与扩展弹窗有关，所以搬到这里。
    """
    popup = (ROOT / "extension" / "popup.js").read_text(encoding="utf-8")
    assert "转录当前视频" in popup
    assert "`查看 ${label} 任务`" in popup
    assert "VT_TASK_LOOKUP" in popup
    assert "VT_TASK_STATUS" in popup
    # 分段任务没有全部完成时不给详情页入口：点进去只会看到半篇转录。
    assert "全部完成后才可进入详情页" in popup
    assert "resultTask && resultTask.status === 'success'" in popup
    assert "section.hidden = true" in popup


def test_options_request_only_the_configured_workbench_origin():
    options = (ROOT / "extension" / "options.js").read_text(encoding="utf-8")
    assert "const origin = `${base}/*`" in options
    assert "chrome.permissions.request({ origins: [origin] })" in options
    assert "workbenchBase: base, importToken: token" in options


def test_panel_drops_task_content_on_navigation_close_and_credential_changes():
    assert "function vtForgetTask" in PANEL
    assert "vtStopPolling();" in PANEL
    assert "detailUrl: ''" in PANEL and "notes: ''" in PANEL and "chapters: []" in PANEL
    assert "root.querySelector('[data-vt=\"close\"]').addEventListener('click', () => vtResetPanel())" in PANEL
    assert "vtResetPanel();" in CONTENT
    assert "chrome.storage.onChanged.addListener" in CONTENT
    assert "follow.checked = vtState.followPlayback" in PANEL
    assert "vtSwitchTab(vtState.tab || 'transcript')" in PANEL
    assert "vtForgetTask(true);" in PANEL.split("function vtShowMessage", 1)[1]


def test_panel_does_not_accept_stale_or_wrong_origin_status_data():
    assert "pollGeneration !== vtState.pollGeneration || taskId !== vtState.taskId || request < vtState.pollApplied" in PANEL
    assert "vtState.pollGeneration += 1" in PANEL
    assert "function vtResolveDetailUrl" in PANEL
    assert "resolved.origin === base.origin" in PANEL
    assert "typeof data.summary_md === 'string' ? data.summary_md : ''" in PANEL
    assert "vtSameChapters(chapters, vtState.chapters)" in PANEL
    for code in ("TOKEN_INVALID", "TOKEN_MISSING", "TASK_NOT_FOUND", "CREDENTIAL_CHANGED"):
        assert code in PANEL
        assert code in BACKGROUND
