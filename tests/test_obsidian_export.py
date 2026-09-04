from __future__ import annotations

import os
import tempfile
from pathlib import Path

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-obsidian-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage
from videotranscriber.services.content import build_obsidian_note

EMAIL = "obsidian@example.com"
PASSWORD = "ObsidianPass123!"

TASK = {
    "id": "task1", "title": "测试视频《转录》: 第1集!", "source_type": "bilibili",
    "source": "https://www.bilibili.com/video/BV1TEST", "status": "success",
    "duration": 65.5, "language": "zh", "created_at": "2026-07-18T10:00:00+00:00",
    "summary_md": "# 摘要\n\n- 要点一",
    "segments": [
        {"start": 0.0, "end": 2.0, "text": "第一句。"},
        {"start": 2.0, "end": 65.5, "text": "第二句。"},
    ],
}


def test_build_obsidian_note_frontmatter_and_body():
    name, content = build_obsidian_note(TASK)
    assert name == "测试视频_转录__ 第1集"  # 特殊符号被清洗(《》:! → _)
    assert content.startswith("---\n")
    assert 'title: "测试视频《转录》: 第1集!"' in content
    assert "date: 2026-07-18" in content
    assert "duration: 00:01:05" in content
    assert "source: https://www.bilibili.com/video/BV1TEST" in content
    assert "- 视频转录" in content
    assert "# 摘要" in content
    assert "## 完整转录" in content
    # 0.6.3 起:平台任务(B站/YouTube)的时间戳是指向原站对应秒的深链
    assert "- [00:00:00](https://www.bilibili.com/video/BV1TEST?t=0) 第一句。" in content


def test_build_obsidian_note_requires_segments():
    with pytest.raises(ValueError):
        build_obsidian_note({**TASK, "segments": []})


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)
    storage.init_db()
    storage.ensure_admin(EMAIL, auth.hash_password(PASSWORD))
    with storage.connect() as conn:
        conn.execute("DELETE FROM tasks")
    with app_module._rate_lock:
        app_module._rate_attempts.clear()
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield test_client


def _create_success_task(task_id: str = "obs1") -> None:
    owner = storage.get_user_by_email(EMAIL)
    assert owner is not None
    storage.create_task({
        "id": task_id, "owner_id": owner["id"], "title": "入库测试", "source_type": "upload", "source": "a.mp4",
        "status": "success", "summary_md": "# n",
        "segments": [{"start": 0, "end": 1, "text": "文字"}],
    })


def test_endpoint_409_when_vault_not_configured(client, monkeypatch):
    monkeypatch.delenv("OBSIDIAN_VAULT_DIR", raising=False)
    _create_success_task()
    response = client.post("/api/tasks/obs1/obsidian")
    assert response.status_code == 409
    assert "OBSIDIAN_VAULT_DIR" in response.json()["detail"]


def test_endpoint_writes_note_and_dedupes_names(client, monkeypatch, tmp_path):
    vault = tmp_path / "vault"
    vault.mkdir()
    monkeypatch.setenv("OBSIDIAN_VAULT_DIR", str(vault))
    monkeypatch.setenv("OBSIDIAN_NOTES_SUBDIR", "03  资源-Resource/B站or油管视频笔记")
    _create_success_task()

    first = client.post("/api/tasks/obs1/obsidian")
    assert first.status_code == 201
    rel = first.json()["note_path"]
    assert rel == "03  资源-Resource/B站or油管视频笔记/入库测试.md"
    assert (vault / rel).is_file()
    assert "## 完整转录" in (vault / rel).read_text(encoding="utf-8")

    second = client.post("/api/tasks/obs1/obsidian")
    assert second.status_code == 201
    assert second.json()["note_path"].endswith("入库测试 2.md")


def test_endpoint_rejects_subdir_escape(client, monkeypatch, tmp_path):
    vault = tmp_path / "vault"
    vault.mkdir()
    monkeypatch.setenv("OBSIDIAN_VAULT_DIR", str(vault))
    monkeypatch.setenv("OBSIDIAN_NOTES_SUBDIR", "../outside")
    _create_success_task()
    response = client.post("/api/tasks/obs1/obsidian")
    assert response.status_code == 409  # 穿越目录被拒,视同未配置


# ── /api/health 的 obsidian_configured 开关 ────────────────────────────────
#
# 「存入 Obsidian」这一项出不出现，前后端都只看这个布尔（新详情页
# frontend/src/detail/DetailPage.tsx，老详情页 static/detail.js）。
# 它曾经根本没被返回，于是入口永远隐藏。
#
# 它**不能**放进 storage.capabilities()：videotranscriber/api/routes/system.py
# 里有 `dependencies_ok = all(caps.values())`，多一个 False 会把
# transcription_dependencies_ready 和 /api/health 的 ok 一起打成 false。
# 下面三条把「显示/隐藏」和「不许污染健康状态」分别钉住。

ALL_DEPENDENCIES_READY = {"ffmpeg": True, "ffprobe": True, "whisper": True}


def test_health_reports_obsidian_configured_false_without_vault(client, monkeypatch):
    monkeypatch.delenv("OBSIDIAN_VAULT_DIR", raising=False)
    payload = client.get("/api/health").json()
    assert payload["capabilities"]["obsidian_configured"] is False


def test_health_reports_obsidian_configured_true_with_vault(client, monkeypatch, tmp_path):
    vault = tmp_path / "vault"
    vault.mkdir()
    monkeypatch.setenv("OBSIDIAN_VAULT_DIR", str(vault))
    payload = client.get("/api/health").json()
    assert payload["capabilities"]["obsidian_configured"] is True


def test_health_reports_obsidian_unconfigured_when_subdir_escapes_the_vault(
    client, monkeypatch, tmp_path
):
    """穿越目录会被 POST 端点拒绝（409），菜单项也就不该出现。"""
    vault = tmp_path / "vault"
    vault.mkdir()
    monkeypatch.setenv("OBSIDIAN_VAULT_DIR", str(vault))
    monkeypatch.setenv("OBSIDIAN_NOTES_SUBDIR", "../outside")
    payload = client.get("/api/health").json()
    assert payload["capabilities"]["obsidian_configured"] is False


def test_missing_obsidian_vault_does_not_poison_dependency_health(client, monkeypatch):
    """没配 Obsidian 是绝大多数部署的常态，不允许因此报告「转录依赖没装好」。"""
    monkeypatch.setattr(app_module, "capabilities", lambda: dict(ALL_DEPENDENCIES_READY))
    monkeypatch.delenv("OBSIDIAN_VAULT_DIR", raising=False)
    payload = client.get("/api/health").json()

    assert payload["capabilities"]["obsidian_configured"] is False
    assert payload["transcription_dependencies_ready"] is True
    # ok 只取决于转录依赖 + 存储 + worker，与 Obsidian 无关。
    assert payload["ok"] == (
        payload["transcription_dependencies_ready"]
        and all(payload["storage"].values())
        and payload["worker"]["ok"]
    )
    # 三项转录依赖仍然逐字保留，没有被这次扩展挤掉。
    assert {key: payload["capabilities"][key] for key in ALL_DEPENDENCIES_READY} == (
        ALL_DEPENDENCIES_READY
    )


def test_configured_obsidian_vault_never_leaks_its_path(client, monkeypatch, tmp_path):
    """前端只需要「能不能存」。库路径是本机隐私，一个字符都不该出现在响应里。"""
    vault = tmp_path / "vt-secret-vault"
    vault.mkdir()
    monkeypatch.setenv("OBSIDIAN_VAULT_DIR", str(vault))
    monkeypatch.setenv("OBSIDIAN_NOTES_SUBDIR", "notes")

    response = client.get("/api/health")
    body = response.text
    assert response.json()["capabilities"]["obsidian_configured"] is True
    assert str(vault) not in body
    assert vault.name not in body
    assert "notes" not in body
    # 值必须是布尔而不是路径字符串——JSON 里 true 与 "/Users/..." 都是「真」。
    assert isinstance(response.json()["capabilities"]["obsidian_configured"], bool)
