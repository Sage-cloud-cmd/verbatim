from __future__ import annotations

# 数据目录隔离与 AI 环境变量清洗由项目根 conftest.py 统一强制(见该文件说明)。
import pytest
from fastapi.testclient import TestClient

import app as app_module
import auth
import media_pipeline
import storage
import summary_exports as se

EMAIL = "shared@example.com"
PASSWORD = "shared-pass-123"
SEGS = [{"start": float(i * 5), "end": float(i * 5 + 5), "text": f"句{i}。"} for i in range(10)]


@pytest.fixture()
def client():
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
        conn.execute("DELETE FROM settings")
    user = storage.create_user(
        EMAIL, auth.hash_password(PASSWORD), role="user", status="approved", must_change_password=False
    )
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield test_client, user


def _seed_success_task(user_id: str) -> None:
    storage.create_task({
        "id": "s1", "owner_id": user_id, "title": "共享任务",
        "source_type": "upload", "status": "success", "segments": SEGS,
    })


# ---- health 暴露共享态,前端据此改文案 ----

def test_health_reports_shared_ai_off_and_on(client, monkeypatch):
    test_client, _ = client
    assert test_client.get("/api/health").json()["shared_ai"] == {"enabled": False, "model": ""}
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    monkeypatch.setenv("AI_MODEL", "grok-4.5")
    assert test_client.get("/api/health").json()["shared_ai"] == {"enabled": True, "model": "grok-4.5"}


# ---- 端点兜底:不带个人 key 头,有共享 key 即放行 ----

def test_paragraphs_falls_back_to_shared_key(client, monkeypatch):
    test_client, user = client
    _seed_success_task(user["id"])
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    monkeypatch.setattr(app_module, "semantic_paragraphs", lambda segments, ai_config: [0, 4])
    response = test_client.post("/api/tasks/s1/paragraphs")
    assert response.status_code == 200
    assert storage.get_task("s1")["paragraphs"] == [0, 4]


def test_translate_falls_back_to_shared_key(client, monkeypatch):
    test_client, user = client
    _seed_success_task(user["id"])
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    monkeypatch.setattr(
        app_module, "translate_segments",
        lambda window, ai_config=None, batch_size=None: {"translations": ["译文" for _ in window]},
    )
    response = test_client.post("/api/tasks/s1/translate", json={"start": 0, "count": 10})
    assert response.status_code == 200
    assert response.json()["done"] is True


def test_ai_test_uses_shared_config_without_personal_key(client, monkeypatch):
    test_client, _ = client
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    monkeypatch.setenv("AI_MODEL", "grok-4.5")
    captured = {}

    def fake_test(config):
        captured.update(config)
        return {"model": config["model"], "base_url": config["base_url"], "reply": "OK"}

    monkeypatch.setattr(app_module, "ai_connectivity_test", fake_test)
    response = test_client.post("/api/ai/test")
    assert response.status_code == 200
    data = response.json()
    assert data["ok"] is True and data["shared"] is True
    assert captured["key"] == "sk-server" and captured["model"] == "grok-4.5"


def test_manual_ai_endpoints_use_db_shared_config(client, monkeypatch):
    test_client, user = client
    _seed_success_task(user["id"])
    storage.set_shared_ai_config("sk-db", "https://db.example/v1", "db-model")
    captured = {}

    def fake_notes(title, segments, template="general", ai_config=None):
        captured["summary"] = ai_config
        return {"chapters": [], "summary_md": "# DB shared"}

    def fake_paragraphs(segments, ai_config):
        captured["paragraphs"] = ai_config
        return [0, 4]

    def fake_translate(segments, ai_config=None, batch_size=16, **kwargs):
        captured["translate"] = ai_config
        return {"translations": ["译文" for _ in segments]}

    def fake_answer(question, segments, ai_config=None):
        captured["question"] = ai_config
        return {"answer": "回答"}

    monkeypatch.setattr(app_module, "generate_notes", fake_notes)
    monkeypatch.setattr(app_module, "semantic_paragraphs", fake_paragraphs)
    monkeypatch.setattr(app_module, "translate_segments", fake_translate)
    monkeypatch.setattr(app_module, "answer_question", fake_answer)

    assert test_client.post("/api/tasks/s1/summary").status_code == 200
    assert test_client.post("/api/tasks/s1/paragraphs").status_code == 200
    assert test_client.post("/api/tasks/s1/translate", json={"start": 0, "count": 10}).status_code == 200
    assert test_client.post("/api/tasks/s1/questions", json={"question": "讲了什么？"}).status_code == 200

    expected = {"key": "sk-db", "base_url": "https://db.example/v1", "model": "db-model"}
    assert captured == {
        "summary": expected,
        "paragraphs": expected,
        "translate": expected,
        "question": expected,
    }


# ---- 流水线自动加工(一次性出片) ----

def _make_pending_task(user_id: str, tmp_path) -> None:
    media = tmp_path / "clip.mp4"
    media.write_bytes(b"fixture")
    storage.create_task({
        "id": "en1", "owner_id": user_id, "title": "clip.mp4",
        "source_type": "upload", "status": "pending", "media_path": str(media), "language": "auto",
    })


def _mock_transcription(monkeypatch):
    monkeypatch.setattr(media_pipeline, "probe_media", lambda p: 50.0)
    monkeypatch.setattr(media_pipeline, "transcribe_media", lambda p, lang, **kwargs: (SEGS, "zh"))
    monkeypatch.setattr(
        media_pipeline, "generate_notes",
        lambda title, segments, ai_config=None: {"chapters": [{"start": 0, "end": 5, "title": "t", "summary": "s"}], "summary_md": "# AI 笔记"},
    )


def test_pipeline_auto_semantic_paragraphs_with_shared_key(client, monkeypatch, tmp_path):
    _, user = client
    _make_pending_task(user["id"], tmp_path)
    _mock_transcription(monkeypatch)
    windows = []

    def fake_semantic(segments, ai_config, on_window=None):
        assert ai_config and ai_config["key"] == "sk-server"  # worker 用解析出的共享配置(DB→env)
        if on_window:
            on_window(1, 1)
            windows.append(1)
        return [0, 3]

    monkeypatch.setattr(media_pipeline, "semantic_paragraphs", fake_semantic)
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    claimed = storage.claim_next_task("w-en")
    assert claimed and claimed["id"] == "en1"
    media_pipeline.process_task("en1", "w-en")
    item = storage.get_task("en1")
    assert item["status"] == "success" and item["progress"] == 100
    assert item["paragraphs"] == [0, 3] and windows == [1]
    assert item["summary_md"] == "# AI 笔记"


def test_pipeline_semantic_soft_failure_keeps_task_success(client, monkeypatch, tmp_path):
    _, user = client
    _make_pending_task(user["id"], tmp_path)
    _mock_transcription(monkeypatch)

    def boom(segments, ai_config, on_window=None):
        raise se.AIServiceError("共享站抽风")

    monkeypatch.setattr(media_pipeline, "semantic_paragraphs", boom)
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    assert storage.claim_next_task("w-en2")["id"] == "en1"
    media_pipeline.process_task("en1", "w-en2")
    item = storage.get_task("en1")
    assert item["status"] == "success"  # AI 是增值层,软失败绝不砸任务
    assert item["paragraphs"] == []


def test_pipeline_skips_semantic_without_shared_key(client, monkeypatch, tmp_path):
    _, user = client
    _make_pending_task(user["id"], tmp_path)
    _mock_transcription(monkeypatch)
    calls = []
    monkeypatch.setattr(media_pipeline, "semantic_paragraphs", lambda *a, **k: calls.append(1) or [0])
    assert storage.claim_next_task("w-en3")["id"] == "en1"
    media_pipeline.process_task("en1", "w-en3")
    item = storage.get_task("en1")
    assert item["status"] == "success" and item["paragraphs"] == [] and calls == []
