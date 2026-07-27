from __future__ import annotations

import os
import tempfile
from pathlib import Path

# Isolate every test run from the application's real data directory.
os.environ["VIDEO_TRANSCRIBER_DATA_DIR"] = tempfile.mkdtemp(prefix="vt-pytest-")

import pytest

import media_pipeline
import platform_downloader
import storage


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
        lambda path, language, **kwargs: ([{"start": 0.0, "end": 1.2, "text": "真实适配器输出"}], "zh"),
    )
    claimed = storage.claim_next_task("test-success")
    assert claimed and claimed["id"] == "success"
    media_pipeline.process_task("success", "test-success")
    item = storage.get_task("success")
    assert item["status"] == "success" and item["progress"] == 100
    assert item["duration"] == 12.5 and item["segments"][0]["text"] == "真实适配器输出"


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


@pytest.mark.parametrize("source_type", ["upload", "youtube", "douyin", "bilibili"])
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
        lambda path, language, **kwargs: ([{"start": 0.0, "end": 1.0, "text": source_type}], "zh"),
    )
    monkeypatch.setattr(
        platform_downloader,
        "download_platform_media",
        # 与真实返回类型一致(DownloadedMedia);此前 mock 返回裸 Path,把“对象被当路径用”的 bug 遮住了
        lambda source, received_id: calls.append(source_type)
        or platform_downloader.DownloadedMedia(media, f"{source_type}-真实标题", 9.5),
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
    if source_type in {"youtube", "douyin", "bilibili"}:
        assert calls == [source_type]
    else:
        assert calls == []
    if source_type in {"youtube", "douyin"}:
        # 零存储契约:平台媒体转完即删、media_path 永不设置、标题采用平台真实标题
        assert item["media_path"] is None
        assert item["title"] == f"{source_type}-真实标题"
        assert not media.exists()


def test_platform_download_failure_keeps_owner_and_safe_failed_status(monkeypatch) -> None:
    create_owned_task({
        "id": "platform-failure", "title": "YouTube", "source_type": "youtube",
        "source": "https://youtu.be/abc", "status": "pending", "language": "auto",
    })

    def fail_download(source: str, task_id: str) -> Path:
        raise platform_downloader.PlatformDownloadError("平台媒体下载失败，请稍后重试")

    monkeypatch.setattr(platform_downloader, "download_platform_media", fail_download)
    claimed = storage.claim_next_task("platform-worker")
    assert claimed and claimed["id"] == "platform-failure"
    media_pipeline.process_task("platform-failure", "platform-worker")
    item = storage.get_task("platform-failure")

    assert item["status"] == "failed" and item["progress"] == 0
    assert item["owner_id"] == OWNER_ID
    assert item["error"] == "平台媒体下载失败，请稍后重试"
