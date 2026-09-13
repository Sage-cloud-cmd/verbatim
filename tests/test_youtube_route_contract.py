from __future__ import annotations

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
FRONT = ROOT / "frontend" / "src"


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
    assert '"imported_transcript": True' in intake
    assert "imported_transcript INTEGER NOT NULL DEFAULT 0" in storage
    # 「能不能重试」由服务端算好交给前端（旧工作台自己判 `!task.imported_transcript`，
    # 那份 static/app.js 已删除）。前端只认服务端给的 retryable + 理由。
    row = (FRONT / "workbench" / "TaskRow.tsx").read_text(encoding="utf-8")
    assert "disabled={!task.retryable || intakeBlocked !== null}" in row
    assert "task.retry_block_reason" in row


def test_home_explains_the_unified_three_platform_entry_and_safe_routes():
    """四平台的统一入口说明必须在工作台里说清楚，且 YouTube 只走扩展。

    旧工作台（static/index.html + app.js，已删除）把这段说明写在「连接扩展」
    弹窗里；新工作台的同一段说明在 dialogs/ExtensionDialog.tsx。
    服务端**不抓** YouTube，所以粘贴 YouTube 链接必须被前端当场挡下并说明原因，
    而不是提交上去等一个 400。
    """
    pair = (ROOT / "extension" / "pair.js").read_text(encoding="utf-8")
    background = (ROOT / "extension" / "background.js").read_text(encoding="utf-8")
    dialog = (FRONT / "dialogs" / "ExtensionDialog.tsx").read_text(encoding="utf-8")
    platform = (FRONT / "workbench" / "platform.ts").read_text(encoding="utf-8")
    tasks_api = (FRONT / "api" / "tasks.ts").read_text(encoding="utf-8")

    assert "YouTube、B 站、抖音与小鹅通的统一导入入口" in dialog
    assert "在视频页点扩展图标，选「转录当前视频」。" in dialog
    # 提交前就判定：YouTube 不能从服务端抓，界面直接给理由。
    assert "YouTube 不能从服务端抓取，请安装 Chrome 扩展后在视频页提交" in platform
    assert r'["youtube", /(^|\.)youtube\.com|(^|\.)youtu\.be/i]' in platform
    # 直接提交那条路只剩 B 站。
    assert '"/api/tasks/url"' in tasks_api
    assert "VT_YOUTUBE_START" in pair and "VT_YOUTUBE_RESULT" in pair
    assert "startYouTubeImport" in background and "active: false" in background
    # 探测接口早就没了，前端不许再去调。
    for path in sorted(FRONT.rglob("*.ts")) + sorted(FRONT.rglob("*.tsx")):
        assert "/api/tasks/url/probe" not in path.read_text(encoding="utf-8"), path.name
