from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制到临时目录。
import os
import time
from datetime import datetime, timedelta, timezone

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage
from fastapi.testclient import TestClient

PAST = "2000-01-01T00:00:00+00:00"


def _reset() -> str:
    """清库并建一个真实用户(tasks.owner_id 有外键),返回其 id。"""
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM users")
    owner = storage.create_user("worker@example.com", auth.hash_password("WorkerPass123!"),
                                role="user", status="approved", must_change_password=False)
    return owner["id"]


def _mk(task_id: str, owner_id: str, **over) -> None:
    base = {"id": task_id, "owner_id": owner_id, "title": task_id,
            "source_type": "bilibili", "source": "https://b/BV1", "status": "pending"}
    base.update(over)
    storage.create_task(base)


def _set(task_id: str, **cols) -> None:
    assignments = ", ".join(f"{k}=?" for k in cols)
    with storage.connect() as conn:
        conn.execute(f"UPDATE tasks SET {assignments} WHERE id=?", (*cols.values(), task_id))


# ---- 毒丸熔断:过期租约达重试上限 → failed(否则坏任务永占队头压垮 worker)----

def test_expired_lease_at_max_attempts_fails_task(monkeypatch):
    oid = _reset()
    monkeypatch.setenv("TRANSCRIBE_MAX_ATTEMPTS", "3")
    _mk("poison", oid)
    _set("poison", status="processing", worker_id="w1", lease_until=PAST, attempts=3)
    requeued = storage.requeue_expired_leases()
    row = storage.get_task("poison")
    assert row["status"] == "failed"
    assert not row["worker_id"] and not row["lease_until"]
    assert requeued == 0  # 是熔断,不是重排队
    assert storage.claim_next_task("w2") is None  # 熔断后不再被认领


def test_expired_lease_below_max_requeues_and_reclaims(monkeypatch):
    oid = _reset()
    monkeypatch.setenv("TRANSCRIBE_MAX_ATTEMPTS", "3")
    _mk("retry", oid, progress=73, error="旧错误", segments=[{"start": 0, "end": 1, "text": "旧字幕"}], translations=["old"],
        translation_lang="en", paragraphs=[0], summary_md="# 旧摘要", chapters=[{"title": "旧章节"}],
        mindmap={"nodes": {"old": {"title": "旧"}}}, translation_visible=True)
    _set("retry", status="processing", worker_id="w1", lease_until=PAST, attempts=1)
    assert storage.requeue_expired_leases() == 1
    requeued = storage.get_task("retry")
    assert requeued["status"] == "pending"
    assert requeued["progress"] == 0 and requeued["error"] is None
    assert requeued["segments"] == [] and requeued["translations"] == [] and requeued["translation_lang"] is None
    assert requeued["translation_visible"] is False
    assert requeued["paragraphs"] == [] and requeued["summary_md"] == "" and requeued["chapters"] == [] and requeued["mindmap"] == {}
    assert requeued["content_revision"] == 1
    claimed = storage.claim_next_task("w2")
    assert claimed and claimed["id"] == "retry" and claimed["attempts"] == 2


def test_expired_imported_transcript_requeue_keeps_source_but_hides_old_translation():
    """导入字幕不重拉原文；但“显示译文”属于旧处理结果，重试时复位。"""
    oid = _reset()
    _mk("import-retry", oid, imported_transcript=True,
        segments=[{"start": 0, "end": 1, "text": "导入字幕"}], translations=["imported"],
        translation_lang="en", translation_visible=True)
    _set("import-retry", status="processing", worker_id="w1", lease_until=PAST, attempts=1)
    assert storage.requeue_expired_leases() == 1
    task = storage.get_task("import-retry")
    assert task["segments"] == [{"start": 0, "end": 1, "text": "导入字幕"}]
    assert task["translations"] == [] and task["translation_visible"] is False
    assert task["content_revision"] == 1


def test_manual_retry_requeues_with_a_new_content_revision():
    oid = _reset()
    _mk("manual-retry", oid, status="failed", segments=[{"start": 0, "end": 1, "text": "old"}],
        summary_md="# old summary", chapters=[{"title": "old"}])
    before = storage.get_task("manual-retry")
    retried = storage.queue_task(
        "manual-retry", expected_owner_id=oid, expected_status="failed",
        expected_content_revision=before["content_revision"],
    )
    assert retried and retried["status"] == "pending"
    assert retried["content_revision"] == 1
    assert retried["segments"] == [] and retried["summary_md"] == "" and retried["chapters"] == []


def test_stale_manual_retry_cannot_requeue_a_newer_completed_attempt():
    """两次 retry 都通过预检时，后到的旧请求也不能撤销新一轮的完成结果。"""
    oid = _reset()
    _mk("retry-race", oid, status="failed")
    original = storage.get_task("retry-race")
    first = storage.queue_task(
        "retry-race", expected_owner_id=oid, expected_status="failed",
        expected_content_revision=original["content_revision"],
    )
    assert first and first["status"] == "pending"
    storage.update_task("retry-race", status="success")

    stale = storage.queue_task(
        "retry-race", expected_owner_id=oid, expected_status="failed",
        expected_content_revision=original["content_revision"],
    )
    current = storage.get_task("retry-race")
    assert stale is None
    assert current["status"] == "success" and current["content_revision"] == 1


def test_retry_queue_rejects_account_disabled_after_precheck():
    oid = _reset()
    _mk("retry-disabled", oid, status="failed")
    before = storage.get_task("retry-disabled")
    storage.update_user_status(oid, "disabled", approved_by=oid)

    assert storage.queue_task(
        "retry-disabled", expected_owner_id=oid, expected_status="failed",
        expected_content_revision=before["content_revision"],
    ) is None
    current = storage.get_task("retry-disabled")
    assert current["status"] == "failed" and current["content_revision"] == before["content_revision"]


def test_retry_api_returns_conflict_for_a_delayed_old_request(monkeypatch):
    oid = _reset()
    _mk("retry-api-race", oid, status="failed")
    original_queue = storage.queue_task

    def delayed_queue(task_id, **kwargs):
        assert kwargs["expected_status"] == "failed"
        assert kwargs["expected_content_revision"] == 0
        storage.update_task(task_id, status="success")
        return original_queue(task_id, **kwargs)

    monkeypatch.setattr(storage, "queue_task", delayed_queue)
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": "worker@example.com", "password": "WorkerPass123!"}).status_code == 200
        response = client.post("/api/tasks/retry-api-race/retry")

    assert response.status_code == 409
    assert storage.get_task("retry-api-race")["status"] == "success"


def test_retry_api_does_not_write_after_account_is_disabled(monkeypatch):
    oid = _reset()
    _mk("retry-api-disabled", oid, status="failed")
    original_queue = storage.queue_task

    def disable_after_precheck(task_id, **kwargs):
        storage.update_user_status(oid, "disabled", approved_by=oid)
        return original_queue(task_id, **kwargs)

    monkeypatch.setattr(storage, "queue_task", disable_after_precheck)
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": "worker@example.com", "password": "WorkerPass123!"}).status_code == 200
        response = client.post("/api/tasks/retry-api-disabled/retry")

    assert response.status_code == 403
    current = storage.get_task("retry-api-disabled")
    assert current["status"] == "failed" and current["content_revision"] == 0


# ---- 所有权守卫:租约被抢占后,慢 worker 不能续写/收尾(防脏写、防误判 failed)----

def test_claim_guards_reject_wrong_worker():
    oid = _reset()
    _mk("own", oid)
    assert storage.claim_next_task("A")["id"] == "own"
    assert storage.update_claim("own", "B", progress=50) is False
    assert storage.heartbeat_task("own", "B") is False
    assert storage.finish_claim("own", "B", "success") is False
    # 正确所有者可以
    assert storage.update_claim("own", "A", progress=50) is True
    assert storage.finish_claim("own", "A", "success") is True
    assert storage.get_task("own")["status"] == "success"


def test_worker_skips_pending_tasks_for_disabled_owners_until_reapproved():
    oid = _reset()
    _mk("disabled-pending", oid)
    storage.update_user_status(oid, "disabled", approved_by=oid)
    assert storage.claim_next_task("A") is None
    assert storage.get_task("disabled-pending")["status"] == "pending"

    storage.update_user_status(oid, "approved", approved_by=oid)
    assert storage.claim_next_task("A")["id"] == "disabled-pending"


def test_disabled_pending_tasks_do_not_consume_capacity_or_queue_positions():
    disabled_owner = _reset()
    _mk("paused", disabled_owner)
    storage.update_user_status(disabled_owner, "disabled", approved_by=disabled_owner)

    active_owner = storage.create_user(
        "active-worker@example.com", auth.hash_password("ActiveWorkerPass123!"),
        role="user", status="approved", must_change_password=False,
    )["id"]
    _mk("active", active_owner)
    assert storage.count_active_tasks() == 1
    assert storage.get_task("paused")["queue_position"] is None
    assert storage.get_task("active")["queue_position"] == 1


def test_disabled_owner_revokes_an_existing_worker_claim_for_all_writes():
    oid = _reset()
    _mk("disabled-processing", oid)
    assert storage.claim_next_task("A")["id"] == "disabled-processing"
    storage.update_user_status(oid, "disabled", approved_by=oid)

    assert storage.update_claim("disabled-processing", "A", progress=50) is False
    assert storage.heartbeat_task("disabled-processing", "A") is False
    assert storage.finish_claim("disabled-processing", "A", "success") is False
    task = storage.get_task("disabled-processing")
    assert task["status"] == "pending" and task["progress"] == 0
    assert task["attempts"] == 0 and task["content_revision"] == 1


def test_disabled_owner_at_retry_limit_is_paused_not_misreported_as_media_failure(monkeypatch):
    oid = _reset()
    monkeypatch.setenv("TRANSCRIBE_MAX_ATTEMPTS", "1")
    _mk("disabled-final-attempt", oid)
    assert storage.claim_next_task("A")["id"] == "disabled-final-attempt"
    # Simulate a disabled processing row left by an older process/version, bypassing the modern
    # immediate-pause path so lease recovery itself is still covered.
    with storage.connect() as conn:
        conn.execute("UPDATE users SET status='disabled' WHERE id=?", (oid,))
    _set("disabled-final-attempt", lease_until=PAST)

    assert storage.requeue_expired_leases() == 1
    paused = storage.get_task("disabled-final-attempt")
    assert paused["status"] == "pending" and paused["attempts"] == 0
    assert paused["error"] is None
    assert storage.claim_next_task("B") is None

    storage.update_user_status(oid, "approved", approved_by=oid)
    resumed = storage.claim_next_task("B")
    assert resumed and resumed["id"] == "disabled-final-attempt" and resumed["attempts"] == 1


def test_claimed_transcript_write_rejects_an_old_content_revision():
    oid = _reset()
    _mk("revision-guard", oid)
    assert storage.claim_next_task("A")
    # Simulate another approved mutation after A captured its claimed task snapshot.
    storage.update_task("revision-guard", segments=[{"start": 0, "end": 1, "text": "newer"}])
    assert storage.update_claim(
        "revision-guard", "A", expected_content_revision=0,
        segments=[{"start": 0, "end": 1, "text": "stale worker output"}],
    ) is False
    task = storage.get_task("revision-guard")
    assert task["segments"][0]["text"] == "newer" and task["content_revision"] == 1


def test_preempted_original_worker_cannot_overwrite(monkeypatch):
    oid = _reset()
    monkeypatch.setenv("TRANSCRIBE_MAX_ATTEMPTS", "3")
    _mk("preempt", oid)
    assert storage.claim_next_task("A")["id"] == "preempt"
    _set("preempt", lease_until=PAST)          # A 的租约过期
    assert storage.requeue_expired_leases() == 1
    assert storage.claim_next_task("B")["id"] == "preempt"  # B 抢占
    # 慢 A 回来收尾:被守卫拒绝,不覆盖 B 的进行中状态
    assert storage.finish_claim("preempt", "A", "success") is False
    assert storage.get_task("preempt")["status"] == "processing"
    assert storage.finish_claim("preempt", "B", "success") is True


# ---- 保留清理 app 层包装:传当前时间,由每个用户的 7/14 天设置决定范围 ----

def test_run_cleanup_once_passes_current_time_and_sweeps(monkeypatch):
    captured: dict = {}

    def fake_cleanup(current):
        captured["current"] = current
        return {"deleted": [], "failed": {}, "freed_bytes": 0}

    monkeypatch.setattr(app_module, "cleanup_expired_tasks", fake_cleanup)
    monkeypatch.setattr(app_module, "sweep_orphan_uploads", lambda: ["orphan.m4a"])
    now = datetime(2026, 1, 10, tzinfo=timezone.utc)
    result = app_module.run_cleanup_once(now=now)
    assert captured["current"] == now
    assert result["orphan_uploads_removed"] == ["orphan.m4a"]


# ---- 孤儿扫除:只删"任务不存在 / 终态且无 media_path"的残留,放过进行中与正常上传 ----

def test_sweep_orphan_uploads_only_removes_true_orphans():
    oid = _reset()
    up = storage.UPLOAD_DIR
    up.mkdir(parents=True, exist_ok=True)
    # 1) 零存储终态任务(media_path 空)→ 临时音频是孤儿
    _mk("z1", oid); _set("z1", status="failed")
    f_orphan = up / "z1.m4a"; f_orphan.write_bytes(b"x")
    # 2) 无主文件(任务不存在)→ 孤儿
    f_ghost = up / "ghost.m4a"; f_ghost.write_bytes(b"x")
    # 3) 正常上传(media_path 指向该文件)→ 保留
    f_upload = up / "u1.mp4"; f_upload.write_bytes(b"x")
    _mk("u1", oid, status="success", source_type="upload", media_path=str(f_upload))
    # 4) 进行中任务的临时音频 → 保留
    _mk("p1", oid); _set("p1", status="processing")
    f_proc = up / "p1.m4a"; f_proc.write_bytes(b"x")
    f_fresh = up / "z2.m4a"; f_fresh.write_bytes(b"x")
    _mk("z2", oid); _set("z2", status="failed")
    created = [f_orphan, f_ghost, f_upload, f_proc]
    old = time.time() - 99999                  # 回拨 mtime,绕过 age guard(f_fresh 保持新)
    for f in created:
        os.utime(f, (old, old))
    try:
        removed = set(storage.sweep_orphan_uploads(min_age_seconds=600))
        assert {"z1.m4a", "ghost.m4a"} <= removed
        assert "u1.mp4" not in removed and "p1.m4a" not in removed
        assert "z2.m4a" not in removed          # 太新,可能正在下载 → 放过
        assert not f_orphan.exists() and not f_ghost.exists()
        assert f_upload.exists() and f_proc.exists() and f_fresh.exists()
    finally:
        for f in created + [f_fresh]:
            f.unlink(missing_ok=True)
