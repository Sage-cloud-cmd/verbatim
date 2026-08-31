from __future__ import annotations

import io
import urllib.error

import pytest

from videotranscriber.integrations import douyin as source


AUDIO_URL = "https://v26-web.douyinvod.com/path/media-audio-und-mp4a/object?sig=test-only"
VIDEO_URL = "https://www.douyin.com/video/7671245307723762979"


class FakeResponse:
    def __init__(self, body: bytes = b"audio-only", *, content_type: str = "audio/mp4"):
        self.stream = io.BytesIO(body)
        self.headers = {"Content-Type": content_type, "Content-Length": str(len(body))}

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, size: int = -1) -> bytes:
        return self.stream.read(size)

    def geturl(self) -> str:
        return AUDIO_URL


class FakeOpener:
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.request = None
        self.timeout = None

    def open(self, request, timeout):
        self.request = request
        self.timeout = timeout
        if self.error:
            raise self.error
        return self.response


def test_canonical_source_requires_matching_video_id_and_removes_query():
    assert source.canonical_douyin_source(f"{VIDEO_URL}?from=share", "7671245307723762979") == VIDEO_URL
    with pytest.raises(source.DouyinBrowserSourceError, match="不一致"):
        source.canonical_douyin_source(VIDEO_URL, "7671245307723762980")


@pytest.mark.parametrize("value", [
    "http://v26-web.douyinvod.com/path/media-audio/file",
    "https://evil.example/path/media-audio/file",
    "https://v26-web.douyinvod.com/path/media-video/file",
    "https://user:pass@v26-web.douyinvod.com/path/media-audio/file",
])
def test_audio_track_url_is_strictly_allowlisted(value):
    with pytest.raises(source.DouyinBrowserSourceError):
        source.validate_audio_track_url(value)


def test_audio_track_download_uses_no_cookie_and_publishes_atomically(tmp_path, monkeypatch):
    opener = FakeOpener(FakeResponse())
    destination = tmp_path / "task.m4a"
    monkeypatch.setattr(source, "ensure_disk_capacity", lambda *_args, **_kwargs: None)

    result = source.download_audio_track(AUDIO_URL, destination, expected_duration=155.57, opener=opener)

    assert result == destination and destination.read_bytes() == b"audio-only"
    headers = {key.lower(): value for key, value in opener.request.header_items()}
    assert "cookie" not in headers and headers["referer"] == "https://www.douyin.com/"
    assert opener.timeout == 30
    assert not destination.with_name(destination.name + ".part").exists()


def test_audio_track_redirect_is_rejected_and_partial_file_is_removed(tmp_path, monkeypatch):
    error = urllib.error.HTTPError(AUDIO_URL, 302, "redirect", {"Location": AUDIO_URL}, None)
    opener = FakeOpener(error=error)
    destination = tmp_path / "task.m4a"
    monkeypatch.setattr(source, "ensure_disk_capacity", lambda *_args, **_kwargs: None)

    with pytest.raises(source.DouyinBrowserSourceError, match="不受信任的跳转"):
        source.download_audio_track(AUDIO_URL, destination, expected_duration=155.57, opener=opener)
    assert not destination.exists() and not destination.with_name(destination.name + ".part").exists()
