from __future__ import annotations

import os
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-retention-pytest-"))

import auth
import storage

EMAIL = "retention@example.com"


def setup_function() -> None:
    storage.init_db()
    storage.ensure_admin(EMAIL, auth.hash_password("RetentionPass123!"))
    with storage.connect() as conn:
        conn.execute("DELETE FROM tasks")
    for directory in (storage.UPLOAD_DIR, storage.EXPORT_DIR):
        for path in directory.iterdir():
            if path.is_file():
                path.unlink()
            elif path.is_dir():
                path.rmdir()


def create_task(task_id: str, status: str = "pending") -> Path:
    media = storage.UPLOAD_DIR / f"{task_id}.mp4"
    media.write_bytes(b"media")
    owner = storage.get_user_by_email(EMAIL)
    assert owner is not None
    storage.create_task({
        "id": task_id,
        "owner_id": owner["id"],
        "title": task_id,
        "source_type": "upload",
        "media_path": str(media),
        "status": status,
        "segments": [{"start": 0.0, "end": 1.0, "text": "真实转录文字"}],
        "summary_md": "# 笔记",
    })
    return media


def set_completed_at(task_id: str, value: datetime) -> None:
    with storage.connect() as conn:
        conn.execute(
            "UPDATE tasks SET completed_at = ? WHERE id = ?",
            (value.astimezone(timezone.utc).isoformat(), task_id),
        )


def test_completion_time_is_fixed_by_success_and_reset_by_retry() -> None:
    create_task("clock")
    first = storage.update_task("clock", status="success", progress=100)["completed_at"]
    edited = storage.update_task("clock", summary_md="edited")
    succeeded_again = storage.update_task("clock", status="success")
    assert edited["completed_at"] == first
    assert succeeded_again["completed_at"] == first
    assert edited["updated_at"] >= first
    assert storage.update_task("clock", status="pending")["completed_at"] is None


def test_cleanup_frees_media_but_keeps_transcript_forever() -> None:
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(hours=168)
    for task_id in ("expired", "boundary", "fresh", "failed"):
        create_task(task_id)
        storage.update_task(task_id, status="success", progress=100)
    set_completed_at("expired", cutoff - timedelta(microseconds=1))
    set_completed_at("boundary", cutoff)
    set_completed_at("fresh", cutoff + timedelta(microseconds=1))
    set_completed_at("failed", cutoff - timedelta(days=1))
    storage.update_task("failed", status="failed")

    result = storage.cleanup_expired_tasks(cutoff)

    assert result == {"cleaned": ["expired", "boundary"], "failed": {}}
    # 任务记录与文字必须全部幸存
    for task_id in ("expired", "boundary", "fresh", "failed"):
        item = storage.get_task(task_id)
        assert item is not None
        assert item["segments"], task_id
        assert item["summary_md"], task_id
    # 过期任务只失去媒体
    assert storage.get_task("expired")["media_path"] is None
    assert storage.get_task("boundary")["media_path"] is None
    assert not (storage.UPLOAD_DIR / "expired.mp4").exists()
    assert not (storage.UPLOAD_DIR / "boundary.mp4").exists()
    # 未过期/未成功任务媒体保留
    assert storage.get_task("fresh")["media_path"]
    assert (storage.UPLOAD_DIR / "fresh.mp4").exists()
    assert storage.get_task("failed")["media_path"]
    assert (storage.UPLOAD_DIR / "failed.mp4").exists()


def test_cleanup_is_idempotent_after_media_released() -> None:
    cutoff = datetime.now(timezone.utc)
    create_task("once")
    storage.update_task("once", status="success")
    set_completed_at("once", cutoff - timedelta(days=1))

    first = storage.cleanup_expired_tasks(cutoff)
    second = storage.cleanup_expired_tasks(cutoff)

    assert first["cleaned"] == ["once"]
    assert second == {"cleaned": [], "failed": {}}
    assert storage.get_task("once") is not None


def test_cleanup_removes_media_and_exact_task_exports_without_prefix_collision() -> None:
    cutoff = datetime.now(timezone.utc)
    media = create_task("task")
    storage.update_task("task", status="success")
    set_completed_at("task", cutoff - timedelta(days=1))
    exact_export = storage.EXPORT_DIR / "task.txt"
    exact_export.write_text("export", encoding="utf-8")
    other_export = storage.EXPORT_DIR / "task-other.txt"
    other_export.write_text("other", encoding="utf-8")

    storage.cleanup_expired_tasks(cutoff)

    item = storage.get_task("task")
    assert item is not None
    assert item["media_path"] is None
    assert item["segments"]
    assert not media.exists()
    assert not exact_export.exists()
    assert other_export.exists()


def test_file_delete_failure_keeps_media_path_for_later_retry() -> None:
    cutoff = datetime.now(timezone.utc)
    media = create_task("retry")
    storage.update_task("retry", status="success")
    set_completed_at("retry", cutoff - timedelta(days=1))
    media.unlink()
    media.mkdir()

    first = storage.cleanup_expired_tasks(cutoff)
    assert "retry" in first["failed"]
    assert storage.get_task("retry")["media_path"]  # 留待下轮重试

    media.rmdir()
    media.write_bytes(b"media")
    second = storage.cleanup_expired_tasks(cutoff)
    assert second == {"cleaned": ["retry"], "failed": {}}
    assert storage.get_task("retry") is not None
    assert storage.get_task("retry")["media_path"] is None
    assert not media.exists()
