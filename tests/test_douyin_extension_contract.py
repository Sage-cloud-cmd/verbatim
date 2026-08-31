from __future__ import annotations

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
EXTENSION = ROOT / "extension"


def test_manifest_loads_douyin_observer_at_document_start_without_cookie_or_capture_permissions():
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    permissions = set(manifest["permissions"])
    assert permissions == {"storage", "scripting", "activeTab", "alarms"}
    assert not ({"cookies", "tabCapture", "offscreen"} & permissions)
    assert "https://www.douyin.com/*" in manifest["host_permissions"]
    assert "https://open.douyin.com/*" in manifest["host_permissions"]
    main = next(item for item in manifest["content_scripts"] if "douyin-inject.js" in item.get("js", []))
    assert main["run_at"] == "document_start" and main["world"] == "MAIN"


def test_official_player_bridge_is_narrow_scoped_and_never_reads_media_or_session_data():
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    bridge_entry = next(item for item in manifest["content_scripts"] if "douyin-player-bridge.js" in item.get("js", []))
    assert bridge_entry["matches"] == ["https://open.douyin.com/player/video*"]
    assert bridge_entry["run_at"] == "document_start"
    assert bridge_entry["all_frames"] is True and bridge_entry["world"] == "MAIN"

    bridge = (EXTENSION / "douyin-player-bridge.js").read_text(encoding="utf-8")
    assert "event.source !== window.parent" in bridge
    assert "isWorkbenchOrigin(event.origin)" in bridge
    assert "message.nonce !== nonce" in bridge and "message.videoId !== videoId" in bridge
    assert "globalDyPlayerInstance" in bridge and "player.seek(target)" in bridge
    for forbidden in ("document.cookie", "currentSrc", "audio_url", "url_list", "fetch(", "XMLHttpRequest"):
        assert forbidden not in bridge


def test_douyin_observer_only_exports_trimmed_audio_metadata():
    script = (EXTENSION / "douyin-inject.js").read_text(encoding="utf-8")
    assert "bit_rate_audio" in script and "audio_meta" in script
    assert "aweme_detail" in script and "VT_DOUYIN_MEDIA" in script
    assert "document.cookie" not in script and "Cookie" not in script
    assert "window.postMessage" in script


def test_background_uses_new_audio_import_endpoint_and_never_uses_old_download_stack():
    background = (EXTENSION / "background.js").read_text(encoding="utf-8")
    combined = "\n".join((ROOT / name).read_text(encoding="utf-8") for name in (
        "videotranscriber/web/application.py", "videotranscriber/services/transcription.py", "requirements.txt", "start_local.sh",
    ))
    assert "/api/tasks/douyin-audio-import" in background
    assert "audio_url" in background and "X-Import-Token" in background
    for forbidden in ("platform_downloader", "yt-dlp", "yt_dlp", "cookiesfrombrowser"):
        assert forbidden not in combined
    assert not (ROOT / "platform_downloader.py").exists()


def test_home_routes_douyin_share_text_through_extension_bridge():
    home = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
    pair = (EXTENSION / "pair.js").read_text(encoding="utf-8")
    assert "createBrowserPlatformTask('douyin', requestedURL)" in home
    assert "VT_DOUYIN_START" in pair and "VT_DOUYIN_RESULT" in pair
    assert "VT_DOUYIN_ATTENTION" in pair
    assert "不下载视频，也不读取或上传 Cookie" in home
