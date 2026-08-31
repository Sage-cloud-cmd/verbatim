from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

from videotranscriber.integrations import bilibili as bilibili_source
from videotranscriber.domain import media_limits
from videotranscriber.services import transcription as media_pipeline


def _read_limits_from_fresh_process(**overrides):
    env = os.environ.copy()
    for name in (
        "MAX_MEDIA_BYTES",
        "MAX_MEDIA_DURATION_SECONDS",
        "VIDEO_TRANSCRIBER_MAX_DURATION_SECONDS",
    ):
        env.pop(name, None)
    env.update({name: str(value) for name, value in overrides.items()})
    output = subprocess.check_output(
        [
            sys.executable,
            "-c",
            "from videotranscriber.domain import media_limits; import json; print(json.dumps([media_limits.MAX_MEDIA_BYTES, media_limits.MAX_MEDIA_DURATION_SECONDS]))",
        ],
        cwd=Path(__file__).resolve().parents[1],
        env=env,
        text=True,
    )
    return json.loads(output)


def test_default_limits_are_4gib_and_one_hour():
    assert _read_limits_from_fresh_process() == [4 * 1024 ** 3, 3600.0]


def test_admin_can_adjust_limits_without_hard_cap():
    assert _read_limits_from_fresh_process(
        MAX_MEDIA_BYTES=8 * 1024 ** 3,
        MAX_MEDIA_DURATION_SECONDS=28800,
    ) == [8 * 1024 ** 3, 28800.0]


def test_size_boundary_accepts_4gib_and_rejects_one_more(monkeypatch):
    monkeypatch.setattr(media_limits, "MAX_MEDIA_BYTES", 4 * 1024 ** 3)
    media_limits.validate_media_size(4 * 1024 ** 3)
    with pytest.raises(media_limits.MediaLimitError, match="大小限制"):
        media_limits.validate_media_size(4 * 1024 ** 3 + 1)


def test_duration_boundary_accepts_four_hours_and_rejects_one_second_more(monkeypatch):
    monkeypatch.setattr(media_limits, "MAX_MEDIA_DURATION_SECONDS", 14400.0)
    assert media_limits.validate_media_duration(14400.0) == 14400.0
    with pytest.raises(media_limits.MediaLimitError, match="时长限制"):
        media_limits.validate_media_duration(14401.0)


def test_probe_rejects_oversize_sparse_file_without_part_residue(tmp_path, monkeypatch):
    media = tmp_path / "huge.mp4"
    with media.open("wb") as output:
        output.truncate(media_limits.MAX_MEDIA_BYTES + 1)
    monkeypatch.setattr(media_pipeline.shutil, "which", lambda _: "/fake/ffprobe")

    class Result:
        stdout = '{"format":{"duration":"1"}}'

    monkeypatch.setattr(media_pipeline.subprocess, "run", lambda *args, **kwargs: Result())
    with pytest.raises(media_pipeline.PipelineError, match="大小限制"):
        media_pipeline.probe_media(media)
    assert not list(tmp_path.glob("*.part"))


def test_disk_capacity_reserves_next_chunk(tmp_path, monkeypatch):
    usage = type("Usage", (), {"free": 109})()
    monkeypatch.setattr(media_limits, "MIN_FREE_BYTES", 100)
    monkeypatch.setattr(media_limits.shutil, "disk_usage", lambda _: usage)
    media_limits.ensure_disk_capacity(tmp_path, 9)
    with pytest.raises(media_limits.MediaLimitError, match="磁盘"):
        media_limits.ensure_disk_capacity(tmp_path, 10)


def test_bilibili_oversize_failure_removes_partial(tmp_path, monkeypatch):
    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self, _size):
            if getattr(self, "sent", False):
                return b""
            self.sent = True
            return b"1234"

    monkeypatch.setattr(bilibili_source, "UPLOAD_DIR", tmp_path)
    monkeypatch.setattr(bilibili_source, "_api", lambda _path: {
        "code": 0, "data": {"dash": {"audio": [{"bandwidth": 1, "baseUrl": "https://media.example/a"}]}}
    })
    monkeypatch.setattr(bilibili_source, "_guest_buvid", lambda: "")
    monkeypatch.setattr(bilibili_source, "_request", lambda *args, **kwargs: Response())
    monkeypatch.setattr(bilibili_source, "ensure_disk_capacity", lambda *args: None)
    with pytest.raises(bilibili_source.BiliError, match="大小限制"):
        bilibili_source.download_audio(1, 2, "task", 3)
    assert not (tmp_path / "task.m4a").exists()
    assert not (tmp_path / "task.m4a.part").exists()
