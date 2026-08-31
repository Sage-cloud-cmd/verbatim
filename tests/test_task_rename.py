from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage


PASSWORD = "RenamePass123!"


@pytest.fixture()
def rename_matrix():
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    owner = storage.create_user(
        "rename-owner@example.com", auth.hash_password(PASSWORD),
        role="user", status="approved", must_change_password=False,
    )
    other = storage.create_user(
        "rename-other@example.com", auth.hash_password(PASSWORD),
        role="user", status="approved", must_change_password=False,
    )
    for status in ("pending", "processing", "success", "failed"):
        storage.create_task({
            "id": f"rename-{status}", "owner_id": owner["id"], "title": f"旧名称 {status}",
            "source_type": "upload", "status": status,
            "segments": [{"start": 0, "end": 1, "text": "原转录"}],
            "summary_md": "# 原笔记", "chapters": [{"title": "原章节"}],
        })
    storage.create_task({
        "id": "rename-foreign", "owner_id": other["id"], "title": "别人的任务",
        "source_type": "upload", "status": "success",
    })
    app_module._rate_attempts.clear()
    yield owner, other


def _client(email: str | None = None) -> TestClient:
    client = TestClient(app_module.app)
    if email:
        assert client.post("/api/login", json={"email": email, "password": PASSWORD}).status_code == 200
    return client


@pytest.mark.parametrize("status", ["pending", "processing", "success", "failed"])
def test_owner_can_rename_every_task_state_and_keep_content(rename_matrix, status):
    owner, _ = rename_matrix
    task_id = f"rename-{status}"
    before = storage.get_task(task_id, owner_id=owner["id"])
    with _client(owner["email"]) as client:
        response = client.patch(
            f"/api/tasks/{task_id}",
            json={"title": "  我的\n课程   笔记  ", "expected_title_revision": before["title_revision"]},
        )
    assert response.status_code == 200
    assert response.json()["title"] == "我的 课程 笔记"
    after = storage.get_task(task_id, owner_id=owner["id"])
    assert after["title"] == "我的 课程 笔记"
    assert after["title_user_edited"] is True
    assert after["title_revision"] == before["title_revision"] + 1
    assert after["segments"] == before["segments"]
    assert after["summary_md"] == before["summary_md"]
    assert after["chapters"] == before["chapters"]
    assert after["content_revision"] == before["content_revision"]


def test_rename_rejects_invalid_titles_without_mutation(rename_matrix):
    owner, _ = rename_matrix
    task = storage.get_task("rename-success", owner_id=owner["id"])
    with _client(owner["email"]) as client:
        for title, expected in (
            ("   \n\t  ", "名称不能为空"),
            ("x" * 181, "名称不能超过 180 个字符"),
            ("坏\x00名称", "控制字符"),
        ):
            response = client.patch(
                "/api/tasks/rename-success",
                json={"title": title, "expected_title_revision": task["title_revision"]},
            )
            assert response.status_code == 400
            assert expected in response.json()["detail"]
    assert storage.get_task("rename-success", owner_id=owner["id"])["title"] == task["title"]


def test_rename_is_owner_scoped_and_requires_login(rename_matrix):
    owner, _ = rename_matrix
    payload = {"title": "越权改名", "expected_title_revision": 0}
    with _client() as anonymous:
        assert anonymous.patch("/api/tasks/rename-success", json=payload).status_code == 401
    with _client(owner["email"]) as client:
        response = client.patch("/api/tasks/rename-foreign", json=payload)
        assert response.status_code == 404
        assert response.json() == {"detail": "任务不存在"}
    assert storage.get_task("rename-foreign")["title"] == "别人的任务"


def test_stale_title_revision_cannot_overwrite_a_newer_name(rename_matrix):
    owner, _ = rename_matrix
    original = storage.get_task("rename-success", owner_id=owner["id"])
    payload = {"title": "第一次修改", "expected_title_revision": original["title_revision"]}
    with _client(owner["email"]) as client:
        assert client.patch("/api/tasks/rename-success", json=payload).status_code == 200
        conflict = client.patch(
            "/api/tasks/rename-success",
            json={"title": "旧页面覆盖", "expected_title_revision": original["title_revision"]},
        )
    assert conflict.status_code == 409
    assert storage.get_task("rename-success", owner_id=owner["id"])["title"] == "第一次修改"


def test_worker_metadata_cannot_replace_a_user_edited_title(rename_matrix):
    owner, _ = rename_matrix
    with storage.connect() as conn:
        conn.execute(
            "UPDATE tasks SET status='processing', worker_id='worker-rename' WHERE id='rename-pending'"
        )
    current = storage.get_task("rename-pending", owner_id=owner["id"])
    with _client(owner["email"]) as client:
        response = client.patch(
            "/api/tasks/rename-pending",
            json={"title": "用户保留的名称", "expected_title_revision": current["title_revision"]},
        )
        assert response.status_code == 200
    assert storage.update_claim(
        "rename-pending", "worker-rename", title="后台识别的原标题", progress=42, stage="继续处理"
    ) is True
    after = storage.get_task("rename-pending", owner_id=owner["id"])
    assert after["title"] == "用户保留的名称"
    assert after["progress"] == 42 and after["stage"] == "继续处理"


def test_rename_contract_forbids_unknown_fields(rename_matrix):
    owner, _ = rename_matrix
    task = storage.get_task("rename-success", owner_id=owner["id"])
    with _client(owner["email"]) as client:
        response = client.patch(
            "/api/tasks/rename-success",
            json={"title": "新名称", "expected_title_revision": task["title_revision"], "owner_id": "other"},
        )
    assert response.status_code == 422
