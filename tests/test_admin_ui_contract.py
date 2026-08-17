from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ADMIN_HTML = (ROOT / "static" / "admin.html").read_text(encoding="utf-8")
ADMIN_JS = (ROOT / "static" / "admin.js").read_text(encoding="utf-8")
ADMIN_CSS = (ROOT / "static" / "admin.css").read_text(encoding="utf-8")
INDEX_HTML = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
AI_SETTINGS_JS = (ROOT / "static" / "ai-settings.js").read_text(encoding="utf-8")


def test_console_covers_every_agreed_module() -> None:
    for view in ("overview", "users", "access", "audit"):
        assert f'id="view-{view}"' in ADMIN_HTML
        assert f'data-view-target="{view}"' in ADMIN_HTML
    for endpoint in (
        "'/api/admin/overview'", "'/api/admin/users'", "'/api/admin/registration'", "'/api/admin/audit'",
    ):
        assert endpoint in ADMIN_JS
    for action in ("/status", "/reset-password", "/revoke-sessions", "/retention", "/cleanup"):
        assert action in ADMIN_JS


def test_workbench_entry_is_hidden_until_the_account_is_an_admin() -> None:
    assert '<a class="nav-item" href="/admin" data-admin-only hidden>' in INDEX_HTML
    assert "document.querySelectorAll('[data-admin-only]')" in AI_SETTINGS_JS
    assert "node.hidden = !isAdmin" in AI_SETTINGS_JS


def test_destructive_actions_use_inline_second_click_confirmation() -> None:
    assert "再次点击，确认执行" in ADMIN_JS
    assert "armed" in ADMIN_JS
    assert "window.confirm" not in ADMIN_JS
    assert "无法撤销" in ADMIN_JS
    assert ".user-actions .button.armed" in ADMIN_CSS


def test_temporary_password_is_shown_once_and_never_persisted() -> None:
    assert "只显示这一次" in ADMIN_JS
    assert "localStorage" not in ADMIN_JS
    assert "sessionStorage" not in ADMIN_JS
    # 刷新/重载列表都会先丢弃内存里的临时密码。
    assert "revealedPassword = null" in ADMIN_JS


def test_console_states_its_metadata_only_scope_to_the_owner() -> None:
    assert "后台只显示账号元数据" in ADMIN_HTML
    assert "转录、笔记和问答内容都不会在这里出现" in ADMIN_HTML


def test_console_reuses_the_shared_design_foundation_without_new_dependencies() -> None:
    assert 'href="/static/foundation.css?v=0.26.0"' in ADMIN_HTML
    assert 'src="/static/appearance.js?v=0.19.0.2"' in ADMIN_HTML
    assert 'href="/static/admin.css?v=0.27.0"' in ADMIN_HTML
    assert 'src="/static/admin.js?v=0.23.0"' in ADMIN_HTML
    assert "data-appearance-settings" in ADMIN_HTML
    for forbidden in ("http://", "https://", "@import", "cdn"):
        assert forbidden not in ADMIN_CSS


def test_console_keeps_the_narrow_screen_and_reduced_motion_contracts() -> None:
    assert "@media(max-width:860px)" in ADMIN_CSS
    assert "@media(max-width:560px)" in ADMIN_CSS
    assert "@media(prefers-reduced-motion:reduce)" in ADMIN_CSS
    assert 'id="sidebar-scrim"' in ADMIN_HTML
    assert 'aria-controls="sidebar"' in ADMIN_HTML


def test_console_is_not_indexable_and_does_not_ship_task_content_fields() -> None:
    assert '<meta name="robots" content="noindex,nofollow">' in ADMIN_HTML
    # 后台不该引用任何任务内容字段;出现即说明隐私边界被打破。
    for field in ("segments", "summary_md", "chapters", "media_path", "source_url"):
        assert field not in ADMIN_JS


def test_account_changes_also_refresh_the_seat_counter() -> None:
    """删/加账号会改变已用名额。不一起刷新准入设置,「注册与名额」会一直显示旧数字。"""
    refresh_block = ADMIN_JS.split("const message = describe(result || {});", 1)[1].split("} catch", 1)[0]
    for loader in ("loadUsers", "loadOverview", "loadRegistration", "loadAudit"):
        assert loader in refresh_block, f"写操作后没有刷新 {loader}"


def test_audit_details_are_written_in_chinese_not_raw_status_codes() -> None:
    app_py = (ROOT / "app.py").read_text(encoding="utf-8")
    assert '账号状态改为 {payload.status}' not in app_py
    assert '"approved": "批准账号，可以正常使用"' in app_py
