from __future__ import annotations

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
JS = (ROOT / "static" / "data-space.js").read_text(encoding="utf-8")
CSS = (ROOT / "static" / "styles.css").read_text(encoding="utf-8")
APP_JS = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
POPUP_JS = (ROOT / "extension" / "popup.js").read_text(encoding="utf-8")


def test_data_space_dialog_exposes_usage_retention_and_both_cleanup_modes() -> None:
    assert 'data-space-settings' in HTML
    assert 'name="retention-days" value="7"' in HTML
    assert 'name="retention-days" value="14"' in HTML
    assert 'id="cleanup-expired"' in HTML
    assert 'id="cleanup-finished"' in HTML
    assert 'src="/static/data-space.js?v=0.22.2"' in HTML
    assert "'/api/storage'" in JS
    assert "'/api/storage/cleanup'" in JS
    assert "JSON.stringify({ mode })" in JS


def test_data_space_dialog_has_an_opaque_surface_and_neutral_scrim() -> None:
    assert ".data-space-overlay{position:fixed" in CSS
    assert "background:rgba(4,10,18,.64)" in CSS
    assert "color-mix(in srgb,var(--vt-text-strong) 38%,transparent)" not in CSS
    assert "color-mix(in srgb,var(--vt-surface-raised) 97%,var(--vt-accent) 3%)" in CSS


def test_finished_cleanup_uses_inline_second_click_confirmation() -> None:
    assert "cleanupArmed = true" in JS
    assert "再次点击，确认删除" in JS
    assert "window.confirm" not in JS
    assert "进行中的任务会保留" in JS


def test_cleanup_refreshes_library_without_reloading_the_page() -> None:
    assert "new CustomEvent('vt:tasks-changed')" in JS
    assert "window.addEventListener('vt:tasks-changed', () => loadTasks(true))" in APP_JS
    assert "location.reload" not in JS


def test_popup_current_video_action_switches_from_transcribe_to_view() -> None:
    assert "转录当前视频" in POPUP_JS
    assert "`查看 ${label} 任务`" in POPUP_JS
    assert "VT_TASK_LOOKUP" in POPUP_JS
    assert "VT_TASK_STATUS" in POPUP_JS
    assert "全部完成后才可进入详情页" in POPUP_JS
    assert "resultTask && resultTask.status === 'success'" in POPUP_JS
    assert "section.hidden = true" in POPUP_JS
