from __future__ import annotations

import os
import tempfile
from pathlib import Path

# Isolate every test run from the application's real data directory.
os.environ["VIDEO_TRANSCRIBER_DATA_DIR"] = tempfile.mkdtemp(prefix="vt-pytest-")

import pytest

from videotranscriber.services import transcription as media_pipeline
from videotranscriber.infrastructure import storage


OWNER_ID = ""


def setup_function() -> None:
    global OWNER_ID
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM tasks")
    user = storage.get_user_by_email("backend-test@example.com")
    if user is None:
        user = storage.create_user(
            "backend-test@example.com", "test-hash", role="user", status="approved",
            must_change_password=False,
        )
    OWNER_ID = user["id"]


def create_owned_task(task: dict) -> dict:
    return storage.create_task({**task, "owner_id": OWNER_ID})


def test_media_validation_and_filename_sanitizing() -> None:
    assert media_pipeline.sanitize_filename("../../clip name.MP4") == "clip name.MP4"
    assert media_pipeline.validate_media("clip.mp4", "video/mp4") == ("clip.mp4", ".mp4")
    assert media_pipeline.validate_media("recording.webm", "audio/webm") == ("recording.webm", ".webm")
    for name, mime in [("clip.txt", "text/plain"), ("clip.mp4", "text/plain")]:
        try:
            media_pipeline.validate_media(name, mime)
        except media_pipeline.PipelineError:
            pass
        else:
            raise AssertionError("unsupported or mismatched media was accepted")


def test_ssrf_rejects_non_http_and_non_global_hosts() -> None:
    for url in ("", "ftp://example.com/a.mp4", "http://127.0.0.1/a.mp4", "http://localhost/a.mp4"):
        try:
            media_pipeline.validate_public_url(url)
        except media_pipeline.PipelineError:
            pass
        else:
            raise AssertionError(f"unsafe URL accepted: {url}")


def test_queued_task_survives_web_restart_initialization() -> None:
    create_owned_task({"id": "crud", "title": "T", "source_type": "upload", "status": "pending"})
    before = storage.get_task("crud")
    assert before and before["status"] == "pending" and before["queued_at"]
    storage.init_db()  # The web startup operation must not consume or fail queued work.
    after = storage.get_task("crud")
    assert after and after["status"] == "pending" and after["queued_at"] == before["queued_at"]
    assert storage.delete_task("crud")["id"] == "crud"
    assert storage.get_task("crud") is None


def test_two_claimants_cannot_claim_the_same_task() -> None:
    create_owned_task({"id": "one", "title": "T", "source_type": "upload", "status": "pending"})
    first = storage.claim_next_task("worker-a")
    second = storage.claim_next_task("worker-b")
    assert first and first["id"] == "one" and first["worker_id"] == "worker-a"
    assert second is None


def test_process_task_success_uses_adapter_output(monkeypatch, tmp_path: Path) -> None:
    media = tmp_path / "sample.mp4"
    media.write_bytes(b"adapter-owned fixture")
    create_owned_task({
        "id": "success", "title": "sample.mp4", "source_type": "upload",
        "status": "pending", "media_path": str(media), "language": "auto",
    })
    monkeypatch.setattr(media_pipeline, "probe_media", lambda path: 12.5)
    monkeypatch.setattr(
        media_pipeline, "transcribe_media",
        lambda path, language, **kwargs: ([{"start": 0.0, "end": 1.2, "text": "真实适配器输出"}], "zh", [], "faster-whisper", [], ""),
    )
    claimed = storage.claim_next_task("test-success")
    assert claimed and claimed["id"] == "success"
    media_pipeline.process_task("success", "test-success")
    item = storage.get_task("success")
    assert item["status"] == "success" and item["progress"] == 100
    assert item["duration"] == 12.5 and item["segments"][0]["text"] == "真实适配器输出"


def test_worker_discards_ai_derivatives_when_transcript_changes_mid_generation(monkeypatch, tmp_path: Path) -> None:
    """The worker may finish the edited transcript, but never attach AI output for its old text."""
    media = tmp_path / "race.mp4"
    media.write_bytes(b"fixture")
    create_owned_task({
        "id": "worker-revision-race", "title": "race.mp4", "source_type": "upload",
        "status": "pending", "media_path": str(media), "language": "auto",
        "translations": ["old translation"], "translation_lang": "en", "paragraphs": [0],
        "summary_md": "# old summary", "chapters": [{"title": "old"}],
        "mindmap": {"nodes": {"old": {"label": "old"}}},
    })
    monkeypatch.setattr(media_pipeline, "probe_media", lambda path: 12.5)
    monkeypatch.setattr(
        media_pipeline, "transcribe_media",
        lambda path, language, **kwargs: ([{"start": 0.0, "end": 1.2, "text": "worker transcript"}], "zh", [], "faster-whisper", [], ""),
    )
    monkeypatch.setattr(media_pipeline.user_models, "get_user_ai_config",
                        lambda user_id: {"key": "personal"} if user_id == OWNER_ID else None)

    def change_transcript_after_ai_started(segments, **kwargs):
        assert segments[0]["text"] == "worker transcript"
        storage.update_task("worker-revision-race", segments=[
            {"start": 0.0, "end": 1.2, "text": "edited while worker AI was running"},
        ])
        return [0]

    monkeypatch.setattr(media_pipeline, "semantic_paragraphs", change_transcript_after_ai_started)
    monkeypatch.setattr(
        media_pipeline, "generate_notes",
        lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("stale notes must not be generated")),
    )
    assert storage.claim_next_task("revision-worker")
    media_pipeline.process_task("worker-revision-race", "revision-worker")

    item = storage.get_task("worker-revision-race")
    assert item["status"] == "success"
    assert item["segments"][0]["text"] == "edited while worker AI was running"
    assert item["content_revision"] == 2  # worker transcript + concurrent transcript edit
    assert item["translations"] == [] and item["translation_lang"] is None
    assert item["paragraphs"] == [] and item["summary_md"] == ""
    assert item["chapters"] == [] and item["mindmap"] == {}


def test_worker_discards_notes_and_chapters_when_transcript_changes_mid_generation(monkeypatch, tmp_path: Path) -> None:
    media = tmp_path / "notes-race.mp4"
    media.write_bytes(b"fixture")
    create_owned_task({
        "id": "worker-notes-race", "title": "notes-race.mp4", "source_type": "upload",
        "status": "pending", "media_path": str(media), "language": "auto",
    })
    monkeypatch.setattr(media_pipeline, "probe_media", lambda path: 5.0)
    monkeypatch.setattr(
        media_pipeline, "transcribe_media",
        lambda path, language, **kwargs: ([{"start": 0.0, "end": 1.0, "text": "worker transcript"}], "zh", [], "faster-whisper", [], ""),
    )
    # Supply personal AI while keeping paragraph output empty to isolate the later notes/chapters save.
    monkeypatch.setattr(media_pipeline.user_models, "get_user_ai_config",
                        lambda user_id: {"key": "personal"} if user_id == OWNER_ID else None)
    monkeypatch.setattr(media_pipeline, "semantic_paragraphs", lambda segments, **kwargs: [])

    def stale_notes(title, segments, **kwargs):
        storage.update_task("worker-notes-race", segments=[
            {"start": 0.0, "end": 1.0, "text": "edited while notes were running"},
        ])
        return {"summary_md": "# stale summary", "chapters": [{"title": "stale chapter"}]}

    monkeypatch.setattr(media_pipeline, "generate_notes", stale_notes)
    assert storage.claim_next_task("notes-worker")
    media_pipeline.process_task("worker-notes-race", "notes-worker")

    item = storage.get_task("worker-notes-race")
    assert item["status"] == "success" and item["content_revision"] == 2
    assert item["segments"][0]["text"] == "edited while notes were running"
    assert item["summary_md"] == "" and item["chapters"] == [] and item["mindmap"] == {}


def test_process_task_exposes_safe_recoverable_failure(monkeypatch, tmp_path: Path) -> None:
    media = tmp_path / "sample.mp4"
    media.write_bytes(b"fixture")
    create_owned_task({
        "id": "failure", "title": "sample.mp4", "source_type": "upload",
        "status": "pending", "media_path": str(media), "language": "auto",
    })

    def missing_ffprobe(path: Path) -> float:
        raise media_pipeline.PipelineError("缺少 ffprobe；请安装 ffmpeg 后重试")

    monkeypatch.setattr(media_pipeline, "probe_media", missing_ffprobe)
    claimed = storage.claim_next_task("test-failure")
    assert claimed and claimed["id"] == "failure"
    media_pipeline.process_task("failure", "test-failure")
    item = storage.get_task("failure")
    assert item["status"] == "failed" and item["progress"] == 0
    assert "ffprobe" in item["error"] and str(media) not in item["error"]


@pytest.mark.parametrize("source_type", ["upload", "bilibili"])
def test_process_task_dispatches_supported_sources_and_preserves_owner(
    source_type: str, monkeypatch, tmp_path: Path
) -> None:
    task_id = f"dispatch-{source_type}"
    media = tmp_path / f"{source_type}.webm"
    media.write_bytes(b"fixture")
    task = {
        "id": task_id,
        "title": source_type,
        "source_type": source_type,
        "status": "pending",
        "language": "auto",
    }
    if source_type == "upload":
        task["media_path"] = str(media)
    else:
        task["source"] = f"https://example.invalid/{source_type}"
    create_owned_task(task)

    calls: list[str] = []
    monkeypatch.setattr(media_pipeline, "probe_media", lambda path: 9.5)
    monkeypatch.setattr(
        media_pipeline,
        "transcribe_media",
        lambda path, language, **kwargs: ([{"start": 0.0, "end": 1.0, "text": source_type}], "zh", [], "faster-whisper", [], ""),
    )
    monkeypatch.setattr(
        media_pipeline,
        "_process_bilibili",
        lambda received_id, worker_id, received_task: calls.append("bilibili"),
    )

    claimed = storage.claim_next_task(f"worker-{source_type}")
    assert claimed and claimed["id"] == task_id
    media_pipeline.process_task(task_id, f"worker-{source_type}")
    item = storage.get_task(task_id)

    assert item["status"] == "success" and item["owner_id"] == OWNER_ID
    if source_type == "bilibili":
        assert calls == [source_type]
    else:
        assert calls == []


def test_douyin_browser_audio_is_transcribed_then_deleted(monkeypatch) -> None:
    task_id = "douyin-browser-audio"
    media = storage.UPLOAD_DIR / f"{task_id}.m4a"
    media.write_bytes(b"browser supplied audio-only track")
    create_owned_task({
        "id": task_id, "title": "抖音真实标题", "source_type": "douyin",
        "source": "https://www.douyin.com/video/7671245307723762979",
        "media_path": str(media), "duration": 9.5, "status": "pending", "language": "auto",
    })
    monkeypatch.setattr(media_pipeline, "probe_media", lambda path: 9.5)
    monkeypatch.setattr(
        media_pipeline, "transcribe_media",
        lambda path, language, **kwargs: ([{"start": 0.0, "end": 1.0, "text": "抖音完整转录"}], "zh", [], "faster-whisper", [], ""),
    )
    claimed = storage.claim_next_task("douyin-worker")
    assert claimed and claimed["id"] == task_id
    media_pipeline.process_task(task_id, "douyin-worker")
    item = storage.get_task(task_id)

    assert item["status"] == "success" and item["progress"] == 100
    assert item["owner_id"] == OWNER_ID
    assert item["segments"][0]["text"] == "抖音完整转录"
    assert item["media_path"] is None
    assert not media.exists()


def test_legacy_douyin_task_without_browser_audio_fails_safely() -> None:
    create_owned_task({
        "id": "legacy-douyin", "title": "旧抖音", "source_type": "douyin",
        "source": "https://www.douyin.com/video/7671245307723762979",
        "status": "pending", "language": "auto",
    })
    assert storage.claim_next_task("legacy-douyin-worker")
    media_pipeline.process_task("legacy-douyin", "legacy-douyin-worker")
    item = storage.get_task("legacy-douyin")
    assert item["status"] == "failed" and "浏览器导入" in item["error"]


def test_failed_auto_notes_leave_a_readable_reason_on_the_task(monkeypatch, tmp_path: Path) -> None:
    """转录完自动写笔记失败时，详情页必须说得出原因。

    字幕是成功交付的，任务因此是 success、summary_md 为空——**空本身不会说话**：
    详情页只能显示「还没有 AI 笔记」，看起来像从没试过，站长也不知道是共享 AI 的问题。
    所以失败要落成一条终态 summary_job，前端据 job.status=failed 显示原因与「重新生成」。
    """
    media = tmp_path / "notes-fail.mp4"
    media.write_bytes(b"fixture")
    create_owned_task({
        "id": "worker-notes-failed", "title": "notes-fail.mp4", "source_type": "upload",
        "status": "pending", "media_path": str(media), "language": "auto",
    })
    monkeypatch.setattr(media_pipeline, "probe_media", lambda path: 5.0)
    monkeypatch.setattr(
        media_pipeline, "transcribe_media",
        lambda path, language, **kwargs: ([{"start": 0.0, "end": 1.0, "text": "worker transcript"}], "zh", [], "faster-whisper", [], ""),
    )
    monkeypatch.setattr(media_pipeline.user_models, "get_user_ai_config",
                        lambda user_id: {"key": "personal"} if user_id == OWNER_ID else None)
    monkeypatch.setattr(media_pipeline, "semantic_paragraphs", lambda segments, **kwargs: [0])
    monkeypatch.setattr(
        media_pipeline, "generate_notes",
        lambda *args, **kwargs: (_ for _ in ()).throw(
            media_pipeline.AIServiceError("AI API 流式返回错误：upstream died（protocol_error）")
        ),
    )
    assert storage.claim_next_task("notes-fail-worker")
    media_pipeline.process_task("worker-notes-failed", "notes-fail-worker")

    item = storage.get_task("worker-notes-failed")
    assert item["status"] == "success" and item["summary_md"] == ""
    job = storage.latest_summary_job("worker-notes-failed", OWNER_ID)
    assert job is not None and job["status"] == "failed"
    assert "protocol_error" in job["error"]


def test_successful_auto_notes_record_no_failure(monkeypatch, tmp_path: Path) -> None:
    """成功时不得留下失败单据，否则详情页会在有笔记的情况下再喊一句「上一次没成功」。"""
    media = tmp_path / "notes-ok.mp4"
    media.write_bytes(b"fixture")
    create_owned_task({
        "id": "worker-notes-ok", "title": "notes-ok.mp4", "source_type": "upload",
        "status": "pending", "media_path": str(media), "language": "auto",
    })
    monkeypatch.setattr(media_pipeline, "probe_media", lambda path: 5.0)
    monkeypatch.setattr(
        media_pipeline, "transcribe_media",
        lambda path, language, **kwargs: ([{"start": 0.0, "end": 1.0, "text": "worker transcript"}], "zh", [], "faster-whisper", [], ""),
    )
    monkeypatch.setattr(media_pipeline.user_models, "get_user_ai_config",
                        lambda user_id: {"key": "personal"} if user_id == OWNER_ID else None)
    monkeypatch.setattr(media_pipeline, "semantic_paragraphs", lambda segments, **kwargs: [])
    monkeypatch.setattr(
        media_pipeline, "generate_notes",
        lambda *args, **kwargs: {"summary_md": "# 笔记", "chapters": [{"title": "章"}]},
    )
    assert storage.claim_next_task("notes-ok-worker")
    media_pipeline.process_task("worker-notes-ok", "notes-ok-worker")

    assert storage.get_task("worker-notes-ok")["summary_md"] == "# 笔记"
    assert storage.latest_summary_job("worker-notes-ok", OWNER_ID) is None


@pytest.fixture(autouse=True)
def mock_term_correction(monkeypatch):
    monkeypatch.setattr(media_pipeline.user_models, "get_user_ai_config", lambda user_id: None)
    monkeypatch.setattr(media_pipeline.model_access, "shared_allowed", lambda user_id: False)
    # These tests cover existing pipeline stages; term correction has its own integration tests.
    monkeypatch.setattr(
        media_pipeline, "correct_transcript_terms",
        lambda title, segments, **kwargs: (segments, [], 0),
    )
