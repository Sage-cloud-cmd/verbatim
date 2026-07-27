from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制到临时目录(见该文件说明),此处无需再设。
import json as _json

import pytest
from fastapi.testclient import TestClient

import app as app_module
import auth
import storage
import summary_exports
from summary_exports import AIServiceError

EMAIL = "translate@example.com"
PASSWORD = "TranslatePass123!"


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)
    storage.init_db()
    owner = storage.ensure_admin(EMAIL, auth.hash_password(PASSWORD))
    with storage.connect() as conn:
        conn.execute("DELETE FROM tasks")
    storage.create_task({
        "id": "tr1", "owner_id": owner["id"], "title": "英文讲座", "source_type": "upload", "source": "a.mp4",
        "status": "success",
        "segments": [
            {"start": 0.0, "end": 1.0, "text": "hello world"},
            {"start": 1.0, "end": 2.0, "text": "this is a test"},
            {"start": 2.0, "end": 3.0, "text": "goodbye"},
        ],
    })
    with app_module._rate_lock:
        app_module._rate_attempts.clear()
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield test_client


def test_translate_requires_key(client):
    response = client.post("/api/tasks/tr1/translate", json={"start": 0, "count": 16})
    assert response.status_code == 400
    assert "key" in response.text.lower() or "AI" in response.text


def test_translate_persists_and_reports_done(client, monkeypatch):
    captured = {}

    def fake_translate(segments, ai_config=None, batch_size=16, char_budget=1600):
        captured["ai_config"] = ai_config
        captured["n"] = len(segments)
        return {"translations": [f"译{i}" for i in range(len(segments))], "count": len(segments), "target": "zh"}

    monkeypatch.setattr(app_module, "translate_segments", fake_translate)
    response = client.post(
        "/api/tasks/tr1/translate", json={"start": 0, "count": 16},
        headers={"X-AI-Key": "sk-user", "X-AI-Base-URL": "https://1.1.1.1/v1", "X-AI-Model": "glm-5.2"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["done"] is True
    assert body["total"] == 3
    assert body["translations"] == ["译0", "译1", "译2"]
    assert captured["ai_config"] == {"key": "sk-user", "base_url": "https://1.1.1.1/v1", "model": "glm-5.2"}
    # 持久化:重新拉取任务应带译文
    detail = client.get("/api/tasks/tr1").json()
    assert detail["translations"] == ["译0", "译1", "译2"]
    # key 绝不出现在响应里
    assert "sk-user" not in response.text


def test_translate_partial_batches_merge_by_index(client, monkeypatch):
    def fake_translate(segments, ai_config=None, batch_size=16, char_budget=1600):
        return {"translations": [s["text"].upper() for s in segments], "count": len(segments), "target": "zh"}

    monkeypatch.setattr(app_module, "translate_segments", fake_translate)
    first = client.post("/api/tasks/tr1/translate", json={"start": 0, "count": 2}, headers={"X-AI-Key": "sk"})
    assert first.status_code == 200 and first.json()["done"] is False
    second = client.post("/api/tasks/tr1/translate", json={"start": 2, "count": 2}, headers={"X-AI-Key": "sk"})
    assert second.status_code == 200 and second.json()["done"] is True
    detail = client.get("/api/tasks/tr1").json()
    assert len(detail["translations"]) == 3
    assert all(detail["translations"])  # 三条都翻了,且按索引对齐


def test_translate_ai_failure_returns_502(client, monkeypatch):
    def boom(*args, **kwargs):
        raise AIServiceError("接口超时或返回无效")

    monkeypatch.setattr(app_module, "translate_segments", boom)
    response = client.post("/api/tasks/tr1/translate", json={"start": 0, "count": 16}, headers={"X-AI-Key": "sk"})
    assert response.status_code == 502
    assert "翻译失败" in response.text


def test_translate_rejects_unknown_task(client, monkeypatch):
    monkeypatch.setattr(app_module, "translate_segments", lambda *a, **k: {"translations": [], "count": 0, "target": "zh"})
    response = client.post("/api/tasks/does-not-exist/translate", json={"start": 0, "count": 16}, headers={"X-AI-Key": "sk"})
    assert response.status_code == 404


# --- 纯函数单元测试(不经 HTTP) ---

def test_extract_json_array_forms():
    from summary_exports import _extract_json_array
    assert _extract_json_array('["a","b"]') == ["a", "b"]
    assert _extract_json_array('```json\n["x","y"]\n```') == ["x", "y"]
    assert _extract_json_array('好的:["z"] 完成') == ["z"]
    assert _extract_json_array('这不是数组') is None


def test_translate_segments_aligns_and_skips_empty(monkeypatch):
    def fake_api(system, user, ai_config=None):
        arr = _json.loads(user[user.find("[") : user.rfind("]") + 1])
        return _json.dumps([f"中:{item}" for item in arr], ensure_ascii=False)

    monkeypatch.setattr(summary_exports, "_api_request", fake_api)
    segs = [
        {"text": "hello", "start": 0, "end": 1},
        {"text": "   ", "start": 1, "end": 2},
        {"text": "world", "start": 2, "end": 3},
    ]
    out = summary_exports.translate_segments(segs, ai_config={"key": "k"})
    assert out["translations"] == ["中:hello", "", "中:world"]
    assert out["count"] == 2


def test_translate_segments_per_line_fallback(monkeypatch):
    def flaky_api(system, user, ai_config=None):
        if user.startswith("原文数组"):
            return '["只回一个"]'  # 批量永远长度不对,逼出逐条兜底
        return "逐条译文"

    monkeypatch.setattr(summary_exports, "_api_request", flaky_api)
    segs = [{"text": "a", "start": 0, "end": 1}, {"text": "b", "start": 1, "end": 2}]
    out = summary_exports.translate_segments(segs, ai_config={"key": "k"})
    assert out["translations"] == ["逐条译文", "逐条译文"]
