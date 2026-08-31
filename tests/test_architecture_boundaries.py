"""Regression checks for the gradual package migration."""

from __future__ import annotations

from pathlib import Path

from videotranscriber.infrastructure import storage
from videotranscriber.web import application


ROOT = Path(__file__).resolve().parents[1]


def test_root_keeps_only_repo_level_python_configuration() -> None:
    """New business and test modules must live in the package or tests directory."""
    assert {path.name for path in ROOT.glob("*.py")} == {"conftest.py"}


def test_legacy_root_python_modules_are_removed() -> None:
    for name in (
        "app.py",
        "auth.py",
        "bilibili_source.py",
        "douyin_browser_source.py",
        "media_limits.py",
        "media_pipeline.py",
        "platform_urls.py",
        "storage.py",
        "summary_exports.py",
        "transcript_import.py",
        "worker.py",
        "xiaoe_browser_source.py",
    ):
        assert not (ROOT / name).exists(), name


def test_packaged_storage_keeps_project_relative_runtime_paths() -> None:
    assert storage.ROOT == ROOT
    assert application.STATIC_DIR == ROOT / "static"


def test_feature_routers_register_each_http_operation_once() -> None:
    routes = [route for route in application.app.routes if hasattr(route, "methods")]
    keys = [(route.path, tuple(sorted(route.methods or ()))) for route in routes]
    assert len(keys) == len(set(keys))
    for path in (
        "/",
        "/login",
        "/tasks/{task_id}",
        "/api/login",
        "/api/register",
        "/api/admin/users",
        "/api/admin/overview",
        "/api/tasks",
        "/api/health",
    ):
        assert any(route.path == path for route in routes)


def test_application_is_assembly_not_a_feature_controller() -> None:
    """Feature endpoints must remain in API route modules after this migration."""
    source = (ROOT / "videotranscriber/web/application.py").read_text(encoding="utf-8")
    assert "@app.get(\"/api/" not in source
    assert "@app.post(\"/api/" not in source
    assert "@app.patch(\"/api/" not in source
    assert "@app.delete(\"/api/" not in source
    assert "_legacy_" not in source
    feature_handlers = (
        "health", "upload_task", "url_task", "transcript_import", "panel_task",
        "task_summary", "task_translate", "task_paragraphs", "ai_settings_test",
        "task_question", "task_conversations", "task_export", "task_to_obsidian",
    )
    for name in feature_handlers:
        assert f"def {name}(" not in source, name
    routes = ROOT / "videotranscriber/api/routes"
    for module in ("system.py", "core.py", "intake.py", "content.py", "conversations.py"):
        assert (routes / module).is_file(), module
