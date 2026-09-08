from __future__ import annotations

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
EXTENSION = ROOT / "extension"
FRONT = ROOT / "frontend" / "src"
# 工作台里那句「扩展只取页面自己的独立音频轨」的边界说明。旧首页把它写在
# static/index.html 里（已删除），新工作台放在扩展弹窗的常量里。
EXTENSION_COPY = (FRONT / "dialogs" / "extensionState.ts").read_text(encoding="utf-8")


def test_manifest_observes_xiaoe_detail_in_main_world_without_cookie_permissions():
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    assert "https://*.h5.xet.pomoho.com/*" in manifest["host_permissions"]
    injected = next(item for item in manifest["content_scripts"] if "xiaoe-inject.js" in item.get("js", []))
    isolated = next(item for item in manifest["content_scripts"] if "xiaoe-content.js" in item.get("js", []))
    assert injected["run_at"] == "document_start" and injected["world"] == "MAIN"
    assert isolated["run_at"] == "document_start" and isolated["js"] == ["xiaoe-content.js"]
    assert "css" not in isolated and "panel.js" not in isolated["js"]
    assert not ({"cookies", "tabCapture", "offscreen"} & set(manifest["permissions"]))


def test_xiaoe_main_world_bridge_publishes_only_bounded_audio_and_session_video_metadata():
    script = (EXTENSION / "xiaoe-inject.js").read_text(encoding="utf-8")
    for required in (
        "video.detail_info.get", "getPlayUrl", "video_audio_url", "resource_id", "video_length",
        "encrypt-k-vod.xet.tech", "VT_XIAOE_MEDIA", "VT_XIAOE_REQUEST",
        ".m3u8", "/drm/", "findVideoUrl",
    ):
        assert required in script
    for forbidden in ("document.cookie", "localStorage", "video_urls", "info.play_sign"):
        assert forbidden not in script


def test_xiaoe_isolated_bridge_never_receives_token_or_downloads_media():
    content = (EXTENSION / "xiaoe-content.js").read_text(encoding="utf-8")
    background = (EXTENSION / "background.js").read_text(encoding="utf-8")
    assert "VT_XIAOE_EXTRACT" in content and "VT_IMPORT_XIAOE_AUDIO" in content
    assert "VT_XIAOE_OPEN_TASK" in content
    assert "fetch(" not in content and "XMLHttpRequest" not in content
    assert "X-Import-Token" not in content and "importToken" not in content
    assert "/api/tasks/xiaoe-audio-import" in background and "X-Import-Token" in background
    assert "normaliseXiaoePayload" in background and "encrypt-k-vod.xet.tech" in background
    assert "xiaoePlayback:" in background and "chrome.storage.local" in background
    # 画面签名按它自报的过期时刻存活,并且过期条目必须能被主动清走。
    assert "xiaoePlaybackExpiry" in background and "pruneXiaoePlaybackCache" in background
    assert "XIAOE_PLAYBACK_MAX_TTL_MS" in background
    assert "video_url: payload.videoUrl" not in background
    for removed in ("VT_XIAOE_CAPTURE_CHUNK", "MediaRecorder", "/api/tasks/xiaoe-capture"):
        assert removed not in content + background
    for removed_ui_dependency in ("displayStatus", "vtShowMessage", "vtShowSegments", "vtResetPanel"):
        assert removed_ui_dependency not in content


def test_popup_and_workbench_expose_direct_xiaoe_audio_import():
    popup = (EXTENSION / "popup.js").read_text(encoding="utf-8")
    background = (EXTENSION / "background.js").read_text(encoding="utf-8")
    pair = (EXTENSION / "pair.js").read_text(encoding="utf-8")
    assert "VT_XIAOE_EXTRACT" in popup and "VT_XIAOE_RECORD" not in popup
    assert "VT_XIAOE_RESULT" in pair
    assert "独立音频轨" in popup
    assert "小鹅通旧任务也要重新读取一次当前页面的短期 HLS" in popup
    assert "VT_XIAOE_OPEN_TASK" in background and "async function openXiaoeTask" in background
    assert "扩展不读取或上传 Cookie" in EXTENSION_COPY and "独立音频轨" in EXTENSION_COPY
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    local = next(item for item in manifest["content_scripts"] if "pair.js" in item.get("js", []))
    assert "xiaoe-workbench.js" in local["js"]
    # 详情页这一侧:同一份 hls.js(带 SRI)、同一个桥协议名。
    hls = (FRONT / "player" / "hls.ts").read_text(encoding="utf-8")
    assert "hls.js@1.6.13" in hls and "sha384-" in hls
    assert 'XIAOE_BRIDGE_SOURCE = "vt-xiaoe-workbench-v1"' in (
        FRONT / "player" / "sources.ts"
    ).read_text(encoding="utf-8")
    assert "实时录制" not in (ROOT / "videotranscriber/web/application.py").read_text(encoding="utf-8")


def test_xiaoe_playback_refresh_is_user_triggered_and_never_reaches_the_backend():
    """画面续签只重开课程页取新签名,不调用工作台任何接口,也不做后台轮询。"""
    background = (EXTENSION / "background.js").read_text(encoding="utf-8")
    workbench = (EXTENSION / "xiaoe-workbench.js").read_text(encoding="utf-8")
    playback = (FRONT / "player" / "useXiaoePlayback.ts").read_text(encoding="utf-8")
    bar = (FRONT / "player" / "XiaoeBar.tsx").read_text(encoding="utf-8")

    assert "VT_XIAOE_REFRESH_PLAYBACK" in background
    assert "startXiaoePlaybackRefresh" in background and "completeXiaoePlaybackRefresh" in background
    # 续签目标只能是小鹅通视频页,详情页不能把扩展当成打开任意网页的跳板。
    assert "xiaoeRefreshTarget" in background and "isXiaoeVideoUrl" in background
    # 续签有超时与标签页清理,不会永远转圈或留下垃圾页。
    assert "vt-xiaoe-refresh:" in background and "REFRESH_TIMEOUT" in background
    assert "REFRESH_TAB_CLOSED" in background

    assert "VT_XIAOE_REFRESH_REQUEST" in workbench and "VT_XIAOE_PLAYBACK_REFRESHED" in workbench
    assert "expiresAt" in workbench

    # 详情页给出可见入口与前台/静默选择,并且是用户点击触发。
    assert "恢复视频画面" in bar and "静默恢复" in bar
    assert "onClick={requestRefresh}" in bar
    assert "VT_XIAOE_REFRESH_REQUEST" in playback
    assert 'mode: silent ? "background" : "foreground"' in playback
    assert "vt-xiaoe-silent-refresh" in (
        FRONT / "detail" / "preferences.ts"
    ).read_text(encoding="utf-8")
    # 不得出现自动轮询续签:续签只能由点击发起,也不许绕过契约层调后端。
    assert "setInterval" not in playback
    assert "fetch(" not in playback and 'api("' not in playback
