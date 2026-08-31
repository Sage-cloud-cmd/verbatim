from __future__ import annotations

import os
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-retention-pytest-"))

from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage

EMAIL = "retention@example.com"


def setup_function() -> None:
    storage.init_db()
    storage.ensure_admin(EMAIL, auth.hash_password("RetentionPass123!"))
    owner = storage.get_user_by_email(EMAIL)
    assert owner is not None
    storage.set_user_retention_days(owner["id"], 7)
    with storage.connect() as conn:
        conn.execute("DELETE FROM tasks")
    for directory in (storage.UPLOAD_DIR, storage.EXPORT_DIR):
        for path in directory.iterdir():
            if path.is_file():
                path.unlink()
            elif path.is_dir():
                path.rmdir()


def owner_id() -> str:
    owner = storage.get_user_by_email(EMAIL)
    assert owner is not None
    return owner["id"]


def create_task(task_id: str, status: str = "pending") -> Path:
    media = storage.UPLOAD_DIR / f"{task_id}.mp4"
    media.write_bytes(b"media")
    storage.create_task({
        "id": task_id,
        "owner_id": owner_id(),
        "title": task_id,
        "source_type": "upload",
        "media_path": str(media),
        "status": status,
        "segments": [{"start": 0.0, "end": 1.0, "text": "真实转录文字"}],
        "summary_md": "# 笔记",
    })
    return media


def set_times(task_id: str, value: datetime, *, failed: bool = False) -> None:
    moment = value.astimezone(timezone.utc).isoformat()
    with storage.connect() as conn:
        if failed:
            conn.execute(
                "UPDATE tasks SET status='failed',finished_at=?,updated_at=? WHERE id=?",
                (moment, moment, task_id),
            )
        else:
            conn.execute(
                "UPDATE tasks SET completed_at=?,updated_at=? WHERE id=?",
                (moment, moment, task_id),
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


def test_cleanup_deletes_expired_terminal_tasks_and_keeps_boundary_fresh_and_active() -> None:
    now = datetime.now(timezone.utc)
    boundary = now - timedelta(days=7)
    for task_id in ("expired", "at-boundary", "fresh", "failed", "pending", "processing"):
        create_task(task_id)
    for task_id in ("expired", "at-boundary", "fresh"):
        storage.update_task(task_id, status="success", progress=100)
    storage.update_task("processing", status="processing")
    set_times("expired", boundary - timedelta(microseconds=1))
    set_times("at-boundary", boundary)
    set_times("fresh", boundary + timedelta(microseconds=1))
    set_times("failed", boundary - timedelta(days=1), failed=True)

    thread = storage.create_chat_thread("expired", owner_id(), "随任务删除")
    storage.append_chat_message(
        thread["id"], task_id="expired", owner_id=owner_id(), role="user", content="测试问答",
    )
    result = storage.cleanup_expired_tasks(now, owner_id=owner_id())

    assert result["deleted"] == ["failed", "expired", "at-boundary"]
    assert result["failed"] == {}
    assert result["freed_bytes"] == 15
    for task_id in result["deleted"]:
        assert storage.get_task(task_id) is None
        assert not (storage.UPLOAD_DIR / f"{task_id}.mp4").exists()
    for task_id in ("fresh", "pending", "processing"):
        assert storage.get_task(task_id) is not None
        assert (storage.UPLOAD_DIR / f"{task_id}.mp4").exists()
    with storage.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM chat_threads WHERE id=?", (thread["id"],)).fetchone()[0] == 0


def test_fourteen_day_setting_extends_existing_task_window() -> None:
    now = datetime.now(timezone.utc)
    create_task("extended")
    storage.update_task("extended", status="success")
    set_times("extended", now - timedelta(days=8))

    storage.set_user_retention_days(owner_id(), 14)
    assert storage.cleanup_expired_tasks(now, owner_id=owner_id())["deleted"] == []
    assert storage.get_task("extended") is not None

    result = storage.cleanup_expired_tasks(now + timedelta(days=6), owner_id=owner_id())
    assert result["deleted"] == ["extended"]
    assert storage.get_task("extended") is None


def test_cleanup_is_idempotent_after_task_deletion() -> None:
    now = datetime.now(timezone.utc)
    create_task("once")
    storage.update_task("once", status="success")
    set_times("once", now - timedelta(days=8))

    first = storage.cleanup_expired_tasks(now, owner_id=owner_id())
    second = storage.cleanup_expired_tasks(now, owner_id=owner_id())

    assert first["deleted"] == ["once"]
    assert second == {"deleted": [], "failed": {}, "freed_bytes": 0}
    assert storage.get_task("once") is None


def test_cleanup_removes_exact_exports_without_prefix_collision() -> None:
    now = datetime.now(timezone.utc)
    media = create_task("task")
    storage.update_task("task", status="success")
    set_times("task", now - timedelta(days=8))
    exact_export = storage.EXPORT_DIR / "task.txt"
    exact_export.write_text("export", encoding="utf-8")
    other_export = storage.EXPORT_DIR / "task-other.txt"
    other_export.write_text("other", encoding="utf-8")

    result = storage.cleanup_expired_tasks(now, owner_id=owner_id())

    assert result["deleted"] == ["task"]
    assert result["freed_bytes"] == len(b"media") + len(b"export")
    assert storage.get_task("task") is None
    assert not media.exists()
    assert not exact_export.exists()
    assert other_export.exists()


def test_file_delete_failure_keeps_task_for_later_retry() -> None:
    now = datetime.now(timezone.utc)
    media = create_task("retry")
    storage.update_task("retry", status="success")
    set_times("retry", now - timedelta(days=8))
    media.unlink()
    media.mkdir()

    first = storage.cleanup_expired_tasks(now, owner_id=owner_id())
    assert "retry" in first["failed"]
    assert storage.get_task("retry") is not None

    media.rmdir()
    media.write_bytes(b"media")
    second = storage.cleanup_expired_tasks(now, owner_id=owner_id())
    assert second["deleted"] == ["retry"]
    assert storage.get_task("retry") is None
    assert not media.exists()


def test_manual_cleanup_deletes_finished_only_and_reports_storage() -> None:
    success_media = create_task("finished")
    failed_media = create_task("failed")
    active_media = create_task("active")
    storage.update_task("finished", status="success")
    storage.update_task("failed", status="failed")

    before = storage.user_storage_summary(owner_id())
    assert before["retention_days"] == 7
    assert before["task_count"] == 3
    assert before["active_count"] == 1
    assert before["finished_count"] == 2
    assert before["file_bytes"] == 15
    assert before["data_bytes"] > 0
    assert before["total_bytes"] == before["file_bytes"] + before["data_bytes"]
    assert "media_path" not in before

    result = storage.delete_finished_tasks(owner_id())
    assert result["deleted"] == ["finished", "failed"]
    assert result["freed_bytes"] == 10
    assert not success_media.exists() and not failed_media.exists()
    assert active_media.exists()
    assert storage.get_task("active") is not None
    assert storage.user_storage_summary(owner_id())["task_count"] == 1


def test_retention_setting_accepts_only_seven_or_fourteen_days() -> None:
    assert storage.set_user_retention_days(owner_id(), 14)["retention_days"] == 14
    assert storage.set_user_retention_days(owner_id(), 7)["retention_days"] == 7
    try:
        storage.set_user_retention_days(owner_id(), 30)
    except ValueError as exc:
        assert "7 天或 14 天" in str(exc)
    else:
        raise AssertionError("30-day retention must be rejected")
