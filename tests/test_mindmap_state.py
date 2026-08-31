from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage


EMAIL = "mindmap@example.com"
PASSWORD = "mindmap-pass-123"


@pytest.fixture()
def client():
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    owner = storage.create_user(
        EMAIL, auth.hash_password(PASSWORD), role="user", status="approved", must_change_password=False
    )
    other = storage.create_user(
        "mindmap-other@example.com", auth.hash_password(PASSWORD), role="user", status="approved",
        must_change_password=False,
    )
    for task_id, user_id in (("map-mine", owner["id"]), ("map-other", other["id"])):
        storage.create_task({
            "id": task_id, "owner_id": user_id, "title": "规划工具",
            "source_type": "youtube", "status": "success",
            "segments": [{"start": 0, "end": 8, "text": "先理解问题，再选择规划方法。"}],
            "summary_md": "# 主线\n\n## 方法\n\n完整说明。",
        })
    with TestClient(app_module.app) as http:
        assert http.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield http


def test_mindmap_edits_and_positions_persist_for_owner(client):
    before = client.get("/api/tasks/map-mine").json()
    response = client.patch("/api/tasks/map-mine/mindmap", json={
        "nodes": {"root": {"label": "我改过的主线", "text": "完整解释，不只显示几个字。"}},
        "positions": {"root": {"dx": 128.5, "dy": -42}},
        "source_signature": before["mindmap_source_signature"],
        "expected_mindmap_revision": before["mindmap_revision"],
    })
    assert response.status_code == 200
    saved = response.json()["mindmap"]
    assert saved["source_signature"] == before["mindmap_source_signature"]
    assert saved["nodes"]["root"]["label"] == "我改过的主线"
    assert saved["positions"]["root"] == {"dx": 128.5, "dy": -42.0}
    assert client.get("/api/tasks/map-mine").json()["mindmap"] == saved


def test_mindmap_cannot_cross_task_owner_and_rejects_bad_node_id(client):
    assert client.patch("/api/tasks/map-other/mindmap", json={
        "nodes": {}, "positions": {}, "source_signature": "0" * 24, "expected_mindmap_revision": 0,
    }).status_code == 404
    before = client.get("/api/tasks/map-mine").json()
    bad = client.patch("/api/tasks/map-mine/mindmap", json={
        "nodes": {"not allowed!": {"label": "标题", "text": ""}}, "positions": {},
        "source_signature": before["mindmap_source_signature"],
        "expected_mindmap_revision": before["mindmap_revision"],
    })
    assert bad.status_code == 422


def test_editing_summary_resets_stale_mindmap_customizations(client):
    before = client.get("/api/tasks/map-mine").json()
    client.patch("/api/tasks/map-mine/mindmap", json={
        "nodes": {"root": {"label": "旧标题", "text": "旧解释"}},
        "positions": {"root": {"dx": 20, "dy": 30}},
        "source_signature": before["mindmap_source_signature"],
        "expected_mindmap_revision": before["mindmap_revision"],
    })
    current = client.get("/api/tasks/map-mine").json()
    changed = client.patch("/api/tasks/map-mine/summary", json={
        "summary_md": "# 新主线\n\n新的笔记内容",
        "expected_content_revision": current["content_revision"],
        "expected_summary_signature": current["mindmap_source_signature"],
    })
    assert changed.status_code == 200
    detail = client.get("/api/tasks/map-mine").json()
    assert detail["mindmap"] == {}
    assert detail["mindmap_source_signature"] != app_module._mindmap_source_signature("# 主线\n\n## 方法\n\n完整说明。")


def test_stale_mindmap_tab_cannot_overwrite_a_newer_snapshot(client):
    before = client.get("/api/tasks/map-mine").json()
    base = {
        "positions": {},
        "source_signature": before["mindmap_source_signature"],
        "expected_mindmap_revision": before["mindmap_revision"],
    }
    first = client.patch("/api/tasks/map-mine/mindmap", json={
        **base, "nodes": {"root": {"label": "先保存的版本", "text": "first"}},
    })
    assert first.status_code == 200
    stale = client.patch("/api/tasks/map-mine/mindmap", json={
        **base, "nodes": {"root": {"label": "旧标签页覆盖", "text": "stale"}},
    })
    assert stale.status_code == 409
    assert client.get("/api/tasks/map-mine").json()["mindmap"]["nodes"]["root"]["label"] == "先保存的版本"


def test_stale_summary_editor_cannot_overwrite_a_newer_note(client):
    before = client.get("/api/tasks/map-mine").json()
    payload = {
        "expected_content_revision": before["content_revision"],
        "expected_summary_signature": before["mindmap_source_signature"],
    }
    assert client.patch("/api/tasks/map-mine/summary", json={**payload, "summary_md": "# 先保存"}).status_code == 200
    stale = client.patch("/api/tasks/map-mine/summary", json={**payload, "summary_md": "# 旧编辑器覆盖"})
    assert stale.status_code == 409
    assert client.get("/api/tasks/map-mine").json()["summary_md"] == "# 先保存"
