from __future__ import annotations

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_legacy_server_side_youtube_source_and_dependencies_are_absent():
    assert not (ROOT / "youtube_source.py").exists()
    combined = "\n".join((ROOT / name).read_text(encoding="utf-8") for name in (
        "videotranscriber/web/application.py", "videotranscriber/services/transcription.py", "requirements.txt", "start_local.sh", ".env.local.example",
    ))
    for forbidden in ("youtube_transcript_api", "SUPADATA_API_KEY", "_process_youtube", "cookiesfrombrowser"):
        assert forbidden not in combined


def test_extension_declares_only_minimum_first_stage_permissions():
    manifest = json.loads((ROOT / "extension" / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["manifest_version"] == 3
    assert set(manifest["permissions"]) == {"storage", "scripting", "activeTab", "alarms"}
    assert "cookies" not in manifest["permissions"]
    assert "https://www.youtube.com/*" in manifest["host_permissions"]
    assert "http://127.0.0.1:8765/*" in manifest["host_permissions"]


def test_extension_artifacts_are_complete_and_loadable_as_an_unpacked_bundle():
    required = {"manifest.json", "content.js", "inject.js", "douyin-content.js", "douyin-inject.js", "douyin-player-bridge.js", "background.js", "options.html", "options.js", "popup.html", "popup.js", "popup-platforms.js", "popup-bridge.js", "panel.css", "panel.js", "ui.css", "README.md"}
    assert required <= {path.name for path in (ROOT / "extension").iterdir()}


def test_background_uses_main_world_only_as_a_player_response_fallback():
    background = (ROOT / "extension" / "background.js").read_text(encoding="utf-8")
    assert "VT_READ_MAIN_PLAYER" in background
    assert "world: 'MAIN'" in background
    assert "window.ytInitialPlayerResponse" in background


def test_transcript_import_marks_its_tasks_so_retry_can_be_safely_disabled():
    intake = (ROOT / "videotranscriber/api/routes/intake.py").read_text(encoding="utf-8")
    storage = (ROOT / "videotranscriber/infrastructure/storage.py").read_text(encoding="utf-8")
    home = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
    assert '"imported_transcript": True' in intake
    assert "imported_transcript INTEGER NOT NULL DEFAULT 0" in storage
    assert "!task.imported_transcript" in home


def test_home_explains_the_unified_three_platform_entry_and_safe_routes():
    html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
    script = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
    pair = (ROOT / "extension" / "pair.js").read_text(encoding="utf-8")
    background = (ROOT / "extension" / "background.js").read_text(encoding="utf-8")
    # 说明文案随「连接扩展」一起搬进了设置弹窗，并补上小鹅通；
    # 第 3 步也从「在上方粘贴链接」改成更准确的「在视频页点扩展图标」。
    assert "YouTube、B 站、抖音与小鹅通的统一导入入口" in html
    assert "在 YouTube、B 站、抖音或小鹅通的视频页点扩展图标，选「转录当前视频」" in html
    assert "createBrowserPlatformTask('youtube', requestedURL)" in script
    assert "api('/api/tasks/url'" in script
    assert "VT_YOUTUBE_START" in pair and "VT_YOUTUBE_RESULT" in pair
    assert "startYouTubeImport" in background and "active: false" in background
    assert 'id="youtube-probe"' not in html
    assert "/api/tasks/url/probe" not in script
