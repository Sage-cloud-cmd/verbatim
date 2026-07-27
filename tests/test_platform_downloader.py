from __future__ import annotations

from pathlib import Path

import pytest

import platform_downloader as downloader
from media_limits import MAX_MEDIA_BYTES, MediaLimitError


class FakeYDL:
    def __init__(self, options, *, metadata=None, fail_download=None, progress=None):
        self.options = options
        self.metadata = metadata or {"id": "abc", "title": "公开视频", "duration": 120, "filesize": 8}
        self.fail_download = fail_download
        self.progress = progress

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def extract_info(self, _url, *, download):
        if not download:
            return self.metadata
        work_dir = Path(self.options["outtmpl"]).parent
        media = work_dir / "abc.m4a"
        media.write_bytes(b"audio123")
        if self.progress:
            self.options["progress_hooks"][0](self.progress)
        if self.fail_download:
            raise self.fail_download
        return {
            "id": "abc",
            "title": "公开视频",
            "requested_downloads": [{"filepath": str(media)}],
        }

    def prepare_filename(self, info):
        return str(Path(self.options["outtmpl"]).parent / f"{info['id']}.m4a")


def _factory(records, **kwargs):
    def build(options):
        records.append(options)
        return FakeYDL(options, **kwargs)
    return build


def test_download_uses_safe_options_and_atomically_publishes(tmp_path, monkeypatch):
    monkeypatch.setattr(downloader, "UPLOAD_DIR", tmp_path)
    monkeypatch.setattr(downloader, "ensure_disk_capacity", lambda *_args: None)
    records = []

    result = downloader.download_platform_media(
        "https://youtu.be/abc", "task_1", ydl_factory=_factory(records)
    )

    assert result.path == tmp_path / "task_1.m4a"
    assert result.path.read_bytes() == b"audio123"
    assert result.title == "公开视频"
    assert result.duration == 120
    options = records[0]
    assert options["format"] == "bestaudio/best"
    assert options["noplaylist"] is True
    assert options["geo_bypass"] is False
    assert options["proxy"] == ""
    assert options["nopart"] is False
    for forbidden in ("cookiefile", "cookiesfrombrowser", "username", "password", "video_password"):
        assert forbidden not in options
    assert not list(tmp_path.glob("*.part"))


@pytest.mark.parametrize(("metadata", "message"), [
    ({"id": "abc", "duration": 999999, "filesize": 8}, "时长限制"),
    ({"id": "abc", "duration": 120, "filesize": MAX_MEDIA_BYTES + 1}, "大小限制"),
])
def test_metadata_limits_fail_before_download_and_cleanup(tmp_path, monkeypatch, metadata, message):
    monkeypatch.setattr(downloader, "UPLOAD_DIR", tmp_path)
    monkeypatch.setattr(downloader, "ensure_disk_capacity", lambda *_args: None)

    with pytest.raises(downloader.PlatformDownloadError, match=message):
        downloader.download_platform_media(
            "https://www.douyin.com/video/1", "task_2",
            ydl_factory=_factory([], metadata=metadata),
        )

    assert not list(tmp_path.iterdir())


def test_stream_limit_failure_removes_partial_directory(tmp_path, monkeypatch):
    monkeypatch.setattr(downloader, "UPLOAD_DIR", tmp_path)
    monkeypatch.setattr(downloader, "ensure_disk_capacity", lambda *_args: None)

    with pytest.raises(downloader.PlatformDownloadError, match="大小限制"):
        downloader.download_platform_media(
            "https://youtube.com/watch?v=abc", "task_3",
            ydl_factory=_factory([], progress={"downloaded_bytes": MAX_MEDIA_BYTES + 1}),
        )

    assert not list(tmp_path.iterdir())


def test_extractor_failure_is_mapped_and_cleaned(tmp_path, monkeypatch):
    monkeypatch.setattr(downloader, "UPLOAD_DIR", tmp_path)
    monkeypatch.setattr(downloader, "ensure_disk_capacity", lambda *_args: None)

    with pytest.raises(downloader.PlatformDownloadError, match="平台视频下载失败"):
        downloader.download_platform_media(
            "https://youtu.be/abc", "task_4",
            ydl_factory=_factory([], fail_download=RuntimeError("secret extractor detail")),
        )

    assert not list(tmp_path.iterdir())


def test_rejects_unsafe_task_id_before_creating_files(tmp_path, monkeypatch):
    monkeypatch.setattr(downloader, "UPLOAD_DIR", tmp_path)
    with pytest.raises(downloader.PlatformDownloadError, match="任务标识无效"):
        downloader.download_platform_media(
            "https://youtu.be/abc", "../escape", ydl_factory=_factory([])
        )
    assert not list(tmp_path.iterdir())
