"""失败任务「能不能重试」的前后端一致性。

契约审计发现的缺陷：老前端自己抄了一半重试条件，漏掉「媒体文件是否还在」，
于是 upload / xiaoe 的失败任务在媒体被清理后仍然显示可点的重试按钮，
点下去必得 409。这里把「判定只有一份」钉死：

  1. domain/task_retry.py 是唯一判定
  2. 任务列表把判定结果作为 retryable / retry_block_reason 交给前端
  3. HTTP 409 的文案与列表里给的原因是同一句
  4. 列表响应永远不含 media_path（判定在服务端做，路径不出门）
"""
from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.domain.task_retry import can_retry, retry_block_reason
from videotranscriber.infrastructure import storage
from videotranscriber.services import authentication as auth
from videotranscriber.web import application as app_module

PASSWORD = "retry-rules-123"


@pytest.fixture(autouse=True)
def _no_bootstrap_admin(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)


def _reset() -> None:
    app_module._rate_attempts.clear()
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")


def _owner(email: str = "retry-owner@example.com") -> dict:
    return storage.create_user(
        email, auth.hash_password(PASSWORD), role="user", status="approved",
        must_change_password=False, bypass_gate=True,
    )


def _client(email: str = "retry-owner@example.com") -> TestClient:
    client = TestClient(app_module.app)
    assert client.post("/api/login", json={"email": email, "password": PASSWORD}).status_code == 200
    return client


# ---- 纯规则（不碰数据库） -------------------------------------------------

def test_only_failed_tasks_can_be_retried() -> None:
    for status in ("pending", "processing", "success"):
        assert retry_block_reason({"status": status, "source_type": "bilibili"}) == "只有失败任务可以重试"


def test_bilibili_failure_is_retryable() -> None:
    assert can_retry({"status": "failed", "source_type": "bilibili"})


def test_demo_douyin_and_imported_transcripts_are_never_retryable() -> None:
    assert retry_block_reason({"status": "failed", "source_type": "demo"})
    assert retry_block_reason({"status": "failed", "source_type": "douyin"})
    assert retry_block_reason(
        {"status": "failed", "source_type": "bilibili", "imported_transcript": True}
    )


def test_local_media_sources_need_the_file_to_still_exist(tmp_path) -> None:
    """这一条正是老前端漏判的那一条。"""
    present = tmp_path / "kept.mp3"
    present.write_bytes(b"x")
    assert can_retry({"status": "failed", "source_type": "upload", "media_path": str(present)})

    missing = tmp_path / "gone.mp3"
    assert retry_block_reason(
        {"status": "failed", "source_type": "upload", "media_path": str(missing)}
    ) == "上传媒体已不存在，请重新上传"
    assert retry_block_reason(
        {"status": "failed", "source_type": "xiaoe", "media_path": None}
    ) == "小鹅通临时音频已不存在，请回到原视频页重新导入"


# ---- 列表字段 -------------------------------------------------------------

def test_task_list_reports_retryability_and_hides_media_path(tmp_path) -> None:
    _reset()
    owner = _owner()
    storage.create_task({
        "id": "retryable-bili", "owner_id": owner["id"], "title": "可重试",
        "source_type": "bilibili", "status": "failed", "error": "下载失败",
    })
    storage.create_task({
        "id": "blocked-upload", "owner_id": owner["id"], "title": "媒体已清理",
        "source_type": "upload", "status": "failed", "error": "转录失败",
        "media_path": str(tmp_path / "never-written.mp3"),
    })

    summaries = {item["id"]: item for item in storage.list_task_summaries(owner_id=owner["id"])}

    assert summaries["retryable-bili"]["retryable"] is True
    assert summaries["retryable-bili"]["retry_block_reason"] is None
    assert summaries["blocked-upload"]["retryable"] is False
    assert summaries["blocked-upload"]["retry_block_reason"] == "上传媒体已不存在，请重新上传"
    # 媒体路径只用于服务端判定，绝不能出现在列表响应里。
    for item in summaries.values():
        assert "media_path" not in item


def test_http_409_message_matches_the_reason_shown_in_the_list(tmp_path) -> None:
    """前端展示的原因和后端拒绝的理由必须是同一句，否则又会漂移。"""
    _reset()
    owner = _owner()
    storage.create_task({
        "id": "blocked-xiaoe", "owner_id": owner["id"], "title": "小鹅通音轨已过期",
        "source_type": "xiaoe", "status": "failed", "error": "转录失败",
        "media_path": str(tmp_path / "expired.mp3"),
    })

    client = _client()
    listed = {item["id"]: item for item in client.get("/api/tasks?view=list").json()}
    reason = listed["blocked-xiaoe"]["retry_block_reason"]

    response = client.post("/api/tasks/blocked-xiaoe/retry")
    assert response.status_code == 409
    assert response.json()["detail"] == reason


def test_retryable_failed_task_goes_back_to_the_queue() -> None:
    _reset()
    owner = _owner()
    storage.create_task({
        "id": "retry-me", "owner_id": owner["id"], "title": "可重试",
        "source_type": "bilibili", "status": "failed", "error": "下载失败",
    })
    client = _client()
    response = client.post("/api/tasks/retry-me/retry")
    assert response.status_code == 202
    assert response.json()["status"] == "pending"
