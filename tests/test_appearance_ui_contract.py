from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
FOUNDATION = (ROOT / "static/foundation.css").read_text(encoding="utf-8")
SCRIPT = (ROOT / "static/appearance.js").read_text(encoding="utf-8")
APP_SCRIPT = (ROOT / "static/app.js").read_text(encoding="utf-8")
WORKSPACE_STYLES = (ROOT / "static/styles.css").read_text(encoding="utf-8")
PAGES = {
    name: (ROOT / f"static/{name}.html").read_text(encoding="utf-8")
    for name in ("index", "detail", "login")
}


def test_appearance_guard_is_shared_but_login_keeps_focus_on_authentication():
    for page in PAGES.values():
        assert 'data-appearance="glass" data-theme="system"' in page
        assert "localStorage.getItem('vt-appearance')" in page
        assert "localStorage.getItem('vt-theme')" in page
        assert '/static/appearance.js?v=0.19.0.2' in page
    for name in ("index", "detail"):
        assert "data-appearance-settings" in PAGES[name]
    assert "data-appearance-settings" not in PAGES["login"]


def test_material_and_color_preferences_are_independent_and_persistent():
    for value in ("'glass'", "'calm'", "'system'", "'light'", "'dark'"):
        assert value in SCRIPT
    assert "const APPEARANCE_KEY = 'vt-appearance'" in SCRIPT
    assert "const THEME_KEY = 'vt-theme'" in SCRIPT
    assert "root.dataset.appearance = nextAppearance" in SCRIPT
    assert "root.dataset.theme = nextTheme" in SCRIPT
    assert "localStorage.setItem" in SCRIPT


def test_dialog_is_accessible_and_supports_keyboard_dismissal():
    assert 'role="dialog" aria-modal="true"' in SCRIPT
    assert 'aria-labelledby="appearance-title"' in SCRIPT
    assert "event.key === 'Escape'" in SCRIPT
    assert "event.key === 'Tab'" in SCRIPT
    assert "returnFocus.focus()" in SCRIPT
    assert "aria-pressed" in SCRIPT
    assert "window.addEventListener('storage'" in SCRIPT


def test_glass_is_a_scoped_web_approximation_with_safe_fallbacks():
    assert 'data-appearance="glass"' in FOUNDATION
    assert "Liquid Glass web approximation" in FOUNDATION
    assert "backdrop-filter:var(--vt-glass-blur)" in FOUNDATION
    assert "@supports not ((backdrop-filter:blur(1px))" in FOUNDATION
    assert "@media(prefers-reduced-transparency:reduce)" in FOUNDATION
    assert "@media(prefers-reduced-motion:reduce)" in FOUNDATION
    # Expensive blur is not assigned to repeated transcript or mind-map nodes.
    assert ".segment" not in FOUNDATION
    assert ".mindmap-node" not in FOUNDATION


def test_explicit_theme_can_override_system_dark_mode():
    assert ':root:not([data-theme="light"])' in FOUNDATION
    assert ':root[data-theme="light"]{color-scheme:light}' in FOUNDATION
    assert ':root[data-theme="dark"]{' in FOUNDATION


def test_pointer_optics_are_scoped_and_have_accessibility_fallbacks():
    assert "const opticShellSelector = '.sidebar,.continue-card,.import-card,.create-guide'" in SCRIPT
    assert "requestAnimationFrame" in SCRIPT
    assert "--vt-light-x" in SCRIPT and "--vt-light-y" in SCRIPT
    assert "shell.dataset.opticHover = ''" in SCRIPT
    assert "shell.removeAttribute('data-optic-hover')" in SCRIPT
    assert "cancelAnimationFrame(opticFrame)" in SCRIPT
    assert "[data-optic-hover]" in WORKSPACE_STYLES
    assert ":not([data-optic-hover])" in WORKSPACE_STYLES
    assert "prefers-reduced-motion: reduce" in SCRIPT
    assert "prefers-reduced-transparency: reduce" in SCRIPT
    assert "(hover: hover) and (pointer: fine)" in SCRIPT


def test_workspace_view_transition_is_progressive_and_motion_safe():
    assert "document.startViewTransition" in APP_SCRIPT
    assert "document.visibilityState === 'visible'" in APP_SCRIPT
    assert "prefers-reduced-motion: reduce" in APP_SCRIPT
    assert "view-transition-name:vt-workspace-view" in WORKSPACE_STYLES
    assert "::view-transition-old(vt-workspace-view)" in WORKSPACE_STYLES
    assert "::view-transition-new(vt-workspace-view)" in WORKSPACE_STYLES
