from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制到临时目录。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage

EMAIL = "panel@example.com"
OTHER = "other@example.com"
PASSWORD = "PanelPass123!"
SEGS = [{"start": 0.0, "end": 2.0, "text": "第一句"}, {"start": 2.0, "end": 4.0, "text": "第二句"}]


def _reset() -> tuple[str, str]:
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM users")
        conn.execute("DELETE FROM settings")
    mine = storage.create_user(EMAIL, auth.hash_password(PASSWORD), role="admin",
                               status="approved", must_change_password=False)
    theirs = storage.create_user(OTHER, auth.hash_password(PASSWORD), role="user",
                                 status="approved", must_change_password=False)
    return mine["id"], theirs["id"]


@pytest.fixture()
def client():
    _reset()
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield test_client


def _make_task(owner_id: str, task_id: str = "p1", **over) -> None:
    base = {"id": task_id, "owner_id": owner_id, "title": "面板任务", "source_type": "youtube",
            "source": "https://www.youtube.com/watch?v=X", "status": "pending",
            "stage": "字幕已导入，等待整理", "segments": SEGS}
    base.update(over)
    storage.create_task(base)


def test_panel_returns_progress_and_notes_for_token_owner(client):
    token = client.post("/api/import-token").json()["token"]
    owner = storage.get_user_by_email(EMAIL)
    _make_task(owner["id"], summary_md="## 笔记\n\n| A | B |\n| --- | --- |\n| 1 | 2 |",
               chapters=[{"start": 0, "title": "开场"}], status="success", stage="完成", progress=100)
    with TestClient(app_module.app) as anon:            # 跨站:没有登录 cookie
        resp = anon.get("/api/panel/p1", headers={"X-Import-Token": token})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["status"] == "success" and body["stage"] == "完成"
        assert "| A | B |" in body["summary_md"]         # 面板要能渲染表格
        assert body["chapters"][0]["title"] == "开场"
        assert body["segments"] == SEGS
        assert body["detail_url"] == "/tasks/p1"


def test_panel_rejects_missing_or_bad_token(client):
    owner = storage.get_user_by_email(EMAIL)
    _make_task(owner["id"])
    with TestClient(app_module.app) as anon:
        assert anon.get("/api/panel/p1").status_code == 401
        assert anon.get("/api/panel/p1", headers={"X-Import-Token": "wrong"}).status_code == 401


def test_panel_cannot_read_someone_elses_task(client):
    """令牌只能读自己的任务——这是新增的跨站鉴权面,必须锁死。"""
    token = client.post("/api/import-token").json()["token"]
    others = storage.get_user_by_email(OTHER)
    _make_task(others["id"], task_id="theirs")
    with TestClient(app_module.app) as anon:
        assert anon.get("/api/panel/theirs", headers={"X-Import-Token": token}).status_code == 404


def test_panel_token_revocation_takes_effect(client):
    token = client.post("/api/import-token").json()["token"]
    owner = storage.get_user_by_email(EMAIL)
    _make_task(owner["id"])
    with TestClient(app_module.app) as anon:
        assert anon.get("/api/panel/p1", headers={"X-Import-Token": token}).status_code == 200
        assert client.delete("/api/import-token").status_code == 204
        assert anon.get("/api/panel/p1", headers={"X-Import-Token": token}).status_code == 401


@pytest.mark.parametrize("status", ["pending", "rejected"])
def test_panel_token_cannot_bypass_owner_account_status(client, status):
    """令牌签发后账号被停用，旧 token 也必须立即失效。"""
    token = client.post("/api/import-token").json()["token"]
    owner = storage.get_user_by_email(EMAIL)
    _make_task(owner["id"])
    with storage.connect() as conn:
        conn.execute("UPDATE users SET status=? WHERE id=?", (status, owner["id"]))
    with TestClient(app_module.app) as anon:
        assert anon.get("/api/panel/p1", headers={"X-Import-Token": token}).status_code == 401


def test_panel_token_cannot_read_after_owner_deleted(client):
    token = client.post("/api/import-token").json()["token"]
    owner = storage.get_user_by_email(EMAIL)
    _make_task(owner["id"])
    with storage.connect() as conn:
        # tasks.owner_id 有外键；先移除任务，才能模拟管理员删除账号后设置里遗留旧 token 的情形。
        conn.execute("DELETE FROM tasks WHERE owner_id=?", (owner["id"],))
        conn.execute("DELETE FROM users WHERE id=?", (owner["id"],))
    with TestClient(app_module.app) as anon:
        assert anon.get("/api/panel/p1", headers={"X-Import-Token": token}).status_code == 401


def test_panel_cors_allows_supported_video_pages_only(client):
    ok = client.options("/api/panel/p1", headers={"Origin": "https://www.youtube.com"})
    assert ok.headers.get("access-control-allow-origin") == "https://www.youtube.com"
    douyin = client.options("/api/panel/p1", headers={"Origin": "https://www.douyin.com"})
    assert douyin.headers.get("access-control-allow-origin") == "https://www.douyin.com"
    evil = client.options("/api/panel/p1", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in evil.headers


def test_panel_reports_failure_reason(client):
    token = client.post("/api/import-token").json()["token"]
    owner = storage.get_user_by_email(EMAIL)
    _make_task(owner["id"], status="failed", error="导入的字幕为空", stage="失败")
    with TestClient(app_module.app) as anon:
        body = anon.get("/api/panel/p1", headers={"X-Import-Token": token}).json()
        assert body["status"] == "failed" and body["error"] == "导入的字幕为空"
