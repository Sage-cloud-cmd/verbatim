from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-bili-pytest-"))

import pytest

from videotranscriber.integrations import bilibili as bili


def test_is_bilibili_url_matches_only_whitelisted_hosts():
    assert bili.is_bilibili_url("https://www.bilibili.com/video/BV13YNd6dEb9")
    assert bili.is_bilibili_url("https://bilibili.com/video/av170001")
    assert bili.is_bilibili_url("https://m.bilibili.com/video/BV13YNd6dEb9")
    assert bili.is_bilibili_url("https://b23.tv/abc123")
    assert not bili.is_bilibili_url("https://example.com/video.mp4")
    assert not bili.is_bilibili_url("https://evil-bilibili.com/video/BV1x")
    assert not bili.is_bilibili_url("https://bilibili.com.evil.com/video/BV1x")
    assert not bili.is_bilibili_url("not a url")


def test_parse_video_url_extracts_bv_av_and_page():
    assert bili.parse_video_url("https://www.bilibili.com/video/BV13YNd6dEb9") == ("BV13YNd6dEb9", 1)
    assert bili.parse_video_url("https://www.bilibili.com/video/BV13YNd6dEb9?p=3&t=12") == ("BV13YNd6dEb9", 3)
    assert bili.parse_video_url("https://www.bilibili.com/video/av170001/") == ("av170001", 1)
    with pytest.raises(bili.BiliError):
        bili.parse_video_url("https://www.bilibili.com/read/cv123456")


def test_pick_page_bounds_and_fallback():
    view = {"cid": 99, "title": "t", "duration": 10, "pages": [
        {"cid": 1, "part": "P1", "duration": 5},
        {"cid": 2, "part": "P2", "duration": 6},
    ]}
    assert bili.pick_page(view, 1)["cid"] == 1
    assert bili.pick_page(view, 2)["cid"] == 2
    assert bili.pick_page(view, 99)["cid"] == 2  # 越界钳制到最后一P
    assert bili.pick_page({"cid": 99, "title": "t", "duration": 10}, 1)["cid"] == 99


def test_subtitle_rank_prefers_human_zh_over_ai(monkeypatch):
    captured = {}

    def fake_api(path, **kwargs):
        if "/x/player/v2" in path:
            return {"code": 0, "data": {"subtitle": {"subtitles": [
                {"lan": "ai-zh", "subtitle_url": "//example.com/ai.json"},
                {"lan": "zh-CN", "subtitle_url": "//example.com/human.json"},
            ]}}}
        raise AssertionError(path)

    class FakeResponse:
        def __init__(self, payload):
            self._payload = payload
        def read(self):
            import json
            return json.dumps(self._payload).encode()
        def __enter__(self):
            return self
        def __exit__(self, *args):
            return False

    def fake_request(url, **kwargs):
        captured["subtitle_url"] = url
        return FakeResponse({"body": [
            {"from": 0.5, "to": 2.0, "content": "第一句"},
            {"from": 2.0, "to": 4.0, "content": "  "},        # 空白应被丢弃
            {"from": "bad", "to": 5.0, "content": "坏时间戳"},  # 坏数据应被丢弃
            {"from": 4.0, "to": 6.5, "content": "第二句"},
        ]})

    monkeypatch.setattr(bili, "_api", fake_api)
    monkeypatch.setattr(bili, "_request", fake_request)
    monkeypatch.setattr(bili, "_guest_buvid", lambda: "")

    segments = bili.fetch_subtitle_segments(1, 2)
    assert captured["subtitle_url"] == "https://example.com/human.json"  # 选了人工字幕且补了协议
    assert segments == [
        {"start": 0.5, "end": 2.0, "text": "第一句"},
        {"start": 4.0, "end": 6.5, "text": "第二句"},
    ]


def test_fetch_subtitle_returns_none_when_wall_hides_subtitles(monkeypatch):
    monkeypatch.setattr(bili, "_api", lambda path, **kw: {"code": 0, "data": {"subtitle": {"subtitles": []}}})
    assert bili.fetch_subtitle_segments(1, 2) is None


def test_resolve_rejects_over_duration(monkeypatch):
    monkeypatch.setattr(bili, "parse_video_url", lambda url: ("BV1TEST", 1))
    monkeypatch.setattr(bili, "fetch_view", lambda ident: {
        "aid": 1, "cid": 2, "title": "超长视频", "duration": bili.MAX_DURATION_SECONDS + 1, "pages": [],
    })
    with pytest.raises(bili.BiliError):
        bili.resolve("https://www.bilibili.com/video/BV1TEST")


def test_outbound_user_agent_does_not_impersonate_a_browser(monkeypatch):
    """Video metadata requests must identify the application without browser prefixes."""
    import io
    import json

    captured = []
    def transport(request, **kwargs):
        captured.append(request.get_header("User-agent"))
        return io.BytesIO(json.dumps({"code": 0, "data": {"aid": 1}}).encode())

    monkeypatch.setattr(bili.urllib.request, "urlopen", transport)
    monkeypatch.setattr(bili, "_guest_buvid", lambda: "")
    monkeypatch.setattr(bili, "_cookie", lambda: "")
    assert bili.fetch_view("BV1HqY16nEY8") == {"aid": 1}
    assert len(captured) == 1
    assert captured[0].startswith("VideoTranscriber/")
    for disguise in ("Mozilla/", "Chrome", "Safari", "Firefox", "Edg/", "AppleWebKit"):
        assert disguise not in captured[0]
