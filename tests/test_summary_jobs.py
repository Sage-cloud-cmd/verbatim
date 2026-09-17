from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-summary-jobs-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

from fastapi.testclient import TestClient
import pytest

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage


PASSWORD = "SummaryJobs123!"
LONG_SEGMENTS = [
    {
        "start": float(index * 60),
        "end": float(index * 60 + 50),
        "text": f"第 {index + 1} 段讨论长视频的核心方法、证据、例子与结论。" + "行动需要拆解目标并持续复盘。" * 70,
    }
    for index in range(24)
]


@pytest.fixture()
def summary_owner(monkeypatch: pytest.MonkeyPatch):
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM summary_evidence_cache")
        conn.execute("DELETE FROM summary_jobs")
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    owner = storage.create_user(
        "summary-jobs@example.com", auth.hash_password(PASSWORD),
        role="user", status="approved", must_change_password=False,
    )
    storage.create_task({
        "id": "long-summary", "owner_id": owner["id"], "title": "四小时长视频",
        "source_type": "upload", "source": "long.mp4", "status": "success",
        "segments": LONG_SEGMENTS, "summary_md": "# 用户原有笔记",
        "chapters": [{"title": "原章节", "start": 0, "end": 50, "summary": "原内容"}],
    })
    monkeypatch.setattr(
        app_module.user_models, "get_user_ai_config",
        lambda user_id: {"key": "shared-fixture-key", "base_url": "https://provider.example/v1", "model": "fixture"},
    )
    return owner


def client_for(owner: dict) -> TestClient:
    client = TestClient(app_module.app)
    assert client.post("/api/login", json={"email": owner["email"], "password": PASSWORD}).status_code == 200
    return client


class CapturingExecutor:
    def __init__(self):
        self.calls = []

    def submit(self, fn, *args):
        self.calls.append((fn, args))
        return object()


def test_long_summary_is_backgrounded_and_duplicate_clicks_reuse_one_job(
    summary_owner: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    executor = CapturingExecutor()
    monkeypatch.setattr(app_module, "_summary_executor", executor)
    with client_for(summary_owner) as client:
        first = client.post("/api/tasks/long-summary/summary")
        second = client.post("/api/tasks/long-summary/summary")
    assert first.status_code == second.status_code == 202
    assert first.json()["created"] is True and second.json()["created"] is False
    assert first.json()["job"]["id"] == second.json()["job"]["id"]
    assert len(executor.calls) == 1
    serialized = str(first.json()) + str(storage.latest_summary_job("long-summary", summary_owner["id"]))
    assert "shared-fixture-key" not in serialized
    assert "runner_id" not in first.json()["job"]
    assert storage.get_task("long-summary", owner_id=summary_owner["id"])["summary_md"] == "# 用户原有笔记"


def test_background_job_reports_progress_and_publishes_atomically(
    summary_owner: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    task = storage.get_task("long-summary", owner_id=summary_owner["id"])
    job, created = storage.reserve_summary_job(
        "long-summary", summary_owner["id"], template="general",
        content_revision=task["content_revision"], expected_summary_md=task["summary_md"],
        total_steps=4,
    )
    assert created is True

    def fake_generate(*_args, **kwargs):
        kwargs["on_progress"]("分析第 1/3 段转录", 0, 4)
        kwargs["evidence_save"](1, 3, "a" * 24, "[00:00:00] 第一段证据")
        kwargs["on_progress"]("综合全片并检查质量", 3, 4)
        return {
            "summary_md": "# 真正的 AI 笔记\n\n## 内容总结\n完成全片综合。[00:00]",
            "chapters": [{"title": "新章节", "start": 0, "end": 1200, "summary": "新内容"}],
        }

    monkeypatch.setattr(app_module, "generate_notes", fake_generate)
    app_module._run_summary_job(job["id"], {"key": "memory-only-key"})
    latest = storage.latest_summary_job("long-summary", summary_owner["id"])
    updated = storage.get_task("long-summary", owner_id=summary_owner["id"])
    assert latest["status"] == "success" and latest["progress"] == 100
    assert updated["summary_md"].startswith("# 真正的 AI 笔记")
    assert updated["chapters"][0]["title"] == "新章节"
    with storage.connect() as conn:
        raw = " ".join(str(tuple(row)) for row in conn.execute("SELECT * FROM summary_jobs").fetchall())
        raw += " ".join(str(tuple(row)) for row in conn.execute("SELECT * FROM summary_evidence_cache").fetchall())
    assert "memory-only-key" not in raw


def test_manual_edit_during_background_job_wins_and_job_fails_cleanly(
    summary_owner: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    task = storage.get_task("long-summary", owner_id=summary_owner["id"])
    job, _ = storage.reserve_summary_job(
        "long-summary", summary_owner["id"], template="general",
        content_revision=task["content_revision"], expected_summary_md=task["summary_md"], total_steps=2,
    )

    def fake_generate(*_args, **_kwargs):
        storage.update_task("long-summary", expected_owner_id=summary_owner["id"], summary_md="# 用户生成期间手动保存")
        return {"summary_md": "# 不应覆盖", "chapters": []}

    monkeypatch.setattr(app_module, "generate_notes", fake_generate)
    app_module._run_summary_job(job["id"], {"key": "fixture"})
    latest = storage.latest_summary_job("long-summary", summary_owner["id"])
    assert latest["status"] == "failed"
    assert storage.get_task("long-summary", owner_id=summary_owner["id"])["summary_md"] == "# 用户生成期间手动保存"


def test_disabled_owner_cannot_receive_a_late_background_result(
    summary_owner: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    task = storage.get_task("long-summary", owner_id=summary_owner["id"])
    job, _ = storage.reserve_summary_job(
        "long-summary", summary_owner["id"], template="general",
        content_revision=task["content_revision"], expected_summary_md=task["summary_md"], total_steps=2,
    )

    def fake_generate(*_args, **_kwargs):
        storage.update_user_status(summary_owner["id"], "disabled", approved_by=summary_owner["id"])
        return {"summary_md": "# 停用后不应保存", "chapters": []}

    monkeypatch.setattr(app_module, "generate_notes", fake_generate)
    try:
        app_module._run_summary_job(job["id"], {"key": "fixture"})
        assert storage.get_task("long-summary")["summary_md"] == "# 用户原有笔记"
        assert storage.latest_summary_job("long-summary", summary_owner["id"])["status"] == "failed"
    finally:
        storage.update_user_status(summary_owner["id"], "approved", approved_by=summary_owner["id"])


def test_task_deletion_cascades_summary_job_and_evidence(summary_owner: dict) -> None:
    task = storage.get_task("long-summary", owner_id=summary_owner["id"])
    job, _ = storage.reserve_summary_job(
        "long-summary", summary_owner["id"], template="general",
        content_revision=task["content_revision"], expected_summary_md=task["summary_md"], total_steps=3,
    )
    assert storage.save_summary_evidence(
        "long-summary", summary_owner["id"], content_revision=task["content_revision"],
        template="general", chunk_index=1, chunk_total=2, chunk_signature="b" * 24,
        evidence="仅属于该任务的中间证据",
    )
    assert storage.delete_task("long-summary", expected_owner_id=summary_owner["id"])
    with storage.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM summary_jobs WHERE id=?", (job["id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM summary_evidence_cache").fetchone()[0] == 0


def test_recorded_auto_failure_is_terminal_and_does_not_block_a_retry(summary_owner: dict) -> None:
    """转录 worker 自动生成失败时留下的那条单据是**只读的告示**，不占名额。

    它必须是终态（不能是 queued/running），否则用户点「重新生成」会撞上
    「已有一个长视频正在生成」而无路可走。
    """
    task = storage.get_task("long-summary", owner_id=summary_owner["id"])
    recorded = storage.record_failed_summary_job(
        "long-summary", summary_owner["id"], error="AI API 流式返回错误：upstream died（protocol_error）",
        content_revision=task["content_revision"],
    )
    assert recorded and recorded["status"] == "failed"
    assert storage.latest_summary_job("long-summary", summary_owner["id"])["error"].endswith("（protocol_error）")

    job, created = storage.reserve_summary_job(
        "long-summary", summary_owner["id"], template="general",
        content_revision=task["content_revision"], expected_summary_md=task["summary_md"], total_steps=3,
    )
    assert created and job["status"] == "queued"


def test_recorded_auto_failure_never_overwrites_a_running_job(summary_owner: dict) -> None:
    """用户已经自己发起了一次生成时，那条单据才是当前真相，旧失败不得盖上去。"""
    task = storage.get_task("long-summary", owner_id=summary_owner["id"])
    job, created = storage.reserve_summary_job(
        "long-summary", summary_owner["id"], template="general",
        content_revision=task["content_revision"], expected_summary_md=task["summary_md"], total_steps=3,
    )
    assert created
    assert storage.record_failed_summary_job(
        "long-summary", summary_owner["id"], error="迟到的自动生成失败",
        content_revision=task["content_revision"],
    ) is None
    assert storage.latest_summary_job("long-summary", summary_owner["id"])["id"] == job["id"]
