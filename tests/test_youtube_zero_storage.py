from __future__ import annotations

from videotranscriber.services import transcription as media_pipeline


def test_imported_youtube_subtitles_only_enter_the_ai_finishing_stage(monkeypatch):
    updates: list[dict] = []
    finalized: list[tuple] = []
    monkeypatch.setattr(media_pipeline, "_claim_update", lambda *_args, **changes: updates.append(changes))
    monkeypatch.setattr(media_pipeline, "_finalize_task", lambda *args, **kwargs: finalized.append((args, kwargs)))

    media_pipeline._process_imported("task", "worker", {
        "title": "YouTube 字幕", "language": "zh", "media_path": None,
        "segments": [{"start": 0.0, "end": 3.25, "text": "浏览器读取的字幕"}],
    })

    assert finalized and finalized[0][0][3][0]["text"] == "浏览器读取的字幕"
    assert updates[0]["stage"] == "整理导入的字幕"
    assert all("media_path" not in update for update in updates)


def test_legacy_youtube_queue_is_explicitly_failed_without_media_download(monkeypatch):
    from videotranscriber.infrastructure import storage

    storage.init_db()
    owner = storage.create_user("legacy-youtube@example.com", "test-hash", status="approved")
    storage.create_task({
        "id": "legacy-youtube", "owner_id": owner["id"], "title": "旧 YouTube", "source_type": "youtube",
        "source": "https://www.youtube.com/watch?v=O6D7dMQylhU", "status": "pending",
    })
    claimed = storage.claim_next_task("legacy-worker")
    assert claimed and claimed["id"] == "legacy-youtube"
    media_pipeline.process_task("legacy-youtube", "legacy-worker")
    failed = storage.get_task("legacy-youtube")
    assert failed["status"] == "failed"
    assert "旧版 YouTube 服务端任务已取消" in failed["error"]
