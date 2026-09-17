from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-zerostorage-pytest-"))

import pytest

from videotranscriber.integrations import bilibili as bilibili_source
from videotranscriber.services import transcription as media_pipeline

TASK = {"source": "https://www.bilibili.com/video/BV1TEST", "language": "auto"}


def _arm(monkeypatch, audio_path, transcribe=None):
    """把通路B所有外部依赖打桩:字幕为空 → 走音频转录。"""
    updates: list[dict] = []
    monkeypatch.setattr(bilibili_source, "resolve", lambda url: {"aid": 1, "cid": 2, "title": "标题", "duration": 10.0})
    monkeypatch.setattr(bilibili_source, "fetch_subtitle_segments", lambda aid, cid, **kwargs: None)
    monkeypatch.setattr(bilibili_source, "download_audio", lambda aid, cid, task_id, max_bytes: audio_path)
    monkeypatch.setattr(media_pipeline, "validate_media_duration", lambda d: float(d))
    monkeypatch.setattr(media_pipeline, "probe_media", lambda p: 10.0)
    monkeypatch.setattr(
        media_pipeline, "transcribe_media",
        transcribe or (lambda p, lang, **kwargs: ([{"start": 0.0, "end": 1.0, "text": "你好"}], "zh", [], "faster-whisper", [], "")),
    )
    monkeypatch.setattr(media_pipeline, "generate_notes", lambda t, s, ai_config=None: {"chapters": [], "summary_md": "# 笔记"})
    # 0.8.0 _finalize_task 会读共享配置(DB)。本测试测零存储、不测 AI:桩成 None → 走启发式降级,不碰库、不联网
    monkeypatch.setattr(media_pipeline, "_shared_ai_config", lambda: None)
    monkeypatch.setattr(media_pipeline, "_claim_update", lambda task_id, worker_id, **kw: updates.append(kw))
    monkeypatch.setattr(media_pipeline, "update_claim", lambda task_id, worker_id, **kw: True)
    return updates


def test_bilibili_path_b_never_stores_media_and_deletes_audio(monkeypatch, tmp_path):
    audio = tmp_path / "a.m4a"
    audio.write_bytes(b"fake-audio")
    updates = _arm(monkeypatch, audio)
    media_pipeline._process_bilibili("tid", "wid", dict(TASK))
    assert not audio.exists(), "音频必须转完即删"
    assert not any("media_path" in u for u in updates), "零存储:media_path 永不设置"
    assert any(u.get("segments") for u in updates), "转录结果应正常写入"


def test_bilibili_path_b_deletes_audio_even_on_failure(monkeypatch, tmp_path):
    audio = tmp_path / "a.m4a"
    audio.write_bytes(b"fake-audio")

    def boom(path, lang, **kwargs):
        raise media_pipeline.PipelineError("转录失败")

    _arm(monkeypatch, audio, transcribe=boom)
    with pytest.raises(media_pipeline.PipelineError):
        media_pipeline._process_bilibili("tid", "wid", dict(TASK))
    assert not audio.exists(), "失败路径也必须清掉临时音频"
