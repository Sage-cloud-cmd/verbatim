from __future__ import annotations

# 数据目录隔离与 AI 环境变量清洗由项目根 conftest.py 统一强制(见该文件说明)。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.services import transcription as media_pipeline
from videotranscriber.infrastructure import storage

ADMIN_EMAIL = "boss@example.com"
USER_EMAIL = "friend@example.com"
PASSWORD = "shared-cfg-123"
SEGS = [{"start": float(i * 5), "end": float(i * 5 + 5), "text": f"句{i}。"} for i in range(6)]


def _reset() -> None:
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
        conn.execute("DELETE FROM settings")


@pytest.fixture(autouse=True)
def _clear_shared_ai_between_tests():
    """全套里只有本文件往 settings 写 shared_ai;会话共享同一临时库,写完不清会毒害
    后面按『无共享 AI』断言的测试(test_translate_requires_key → 502 而非 400)。每例后清干净。"""
    yield
    storage.init_db()
    storage.clear_shared_ai_config()


# ---- storage 层往返 ----

def test_shared_ai_config_roundtrip_and_key_blank_keeps():
    _reset()
    assert storage.get_shared_ai_config() is None
    storage.set_shared_ai_config("sk-1", "https://a/v1", "m1")
    assert storage.get_shared_ai_config() == {"key": "sk-1", "base_url": "https://a/v1", "model": "m1"}
    # key 留空 = 保留原 key,只改 model/地址
    storage.set_shared_ai_config("", "https://b/v1", "m2")
    assert storage.get_shared_ai_config() == {"key": "sk-1", "base_url": "https://b/v1", "model": "m2"}
    storage.clear_shared_ai_config()
    assert storage.get_shared_ai_config() is None


def test_shared_ai_config_first_set_requires_key():
    _reset()
    with pytest.raises(ValueError):
        storage.set_shared_ai_config("", "https://a/v1", "m1")


# ---- 端点:鉴权 + key 永不回显 ----

@pytest.fixture()
def admin_client():
    _reset()
    storage.create_user(ADMIN_EMAIL, auth.hash_password(PASSWORD), role="admin", status="approved", must_change_password=False)
    storage.create_user(USER_EMAIL, auth.hash_password(PASSWORD), role="user", status="approved", must_change_password=False)
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": ADMIN_EMAIL, "password": PASSWORD}).status_code == 200
        yield client


def _as_friend() -> TestClient:
    friend = TestClient(app_module.app)
    assert friend.post("/api/login", json={"email": USER_EMAIL, "password": PASSWORD}).status_code == 200
    return friend


def test_non_admin_forbidden(admin_client):
    friend = _as_friend()
    assert friend.get("/api/admin/shared-ai").status_code == 403
    assert friend.put("/api/admin/shared-ai", json={"key": "sk-x", "base_url": "https://a/v1", "model": "m"}).status_code == 403
    assert friend.delete("/api/admin/shared-ai").status_code == 403


def test_admin_set_get_delete_never_leaks_key(admin_client):
    assert admin_client.get("/api/admin/shared-ai").json() == {"enabled": False, "base_url": "", "model": "", "has_key": False, "shared_for_all": False}
    resp = admin_client.put("/api/admin/shared-ai", json={"key": "sk-secret-XYZ", "base_url": "https://relay/v1", "model": "gpt-x"})
    assert resp.status_code == 200
    assert resp.json() == {"enabled": True, "base_url": "https://relay/v1", "model": "gpt-x", "has_key": True, "shared_for_all": False}
    assert "sk-secret-XYZ" not in resp.text  # 【PUT 响应不含明文 key】
    got = admin_client.get("/api/admin/shared-ai")
    assert "sk-secret" not in got.text  # 【GET 永不回显 key】
    assert got.json()["has_key"] is True and got.json()["model"] == "gpt-x"
    # 留空只改模型,不动 key
    admin_client.put("/api/admin/shared-ai", json={"key": "", "base_url": "https://relay/v1", "model": "gpt-y"})
    assert storage.get_shared_ai_config()["key"] == "sk-secret-XYZ"
    assert storage.get_shared_ai_config()["model"] == "gpt-y"
    assert admin_client.delete("/api/admin/shared-ai").json()["enabled"] is False
    assert storage.get_shared_ai_config() is None


def test_admin_first_set_requires_key(admin_client):
    assert admin_client.put("/api/admin/shared-ai", json={"key": "", "base_url": "https://a/v1", "model": "m"}).status_code == 400


def test_admin_rejects_bad_base_url(admin_client):
    assert admin_client.put("/api/admin/shared-ai", json={"key": "sk-1", "base_url": "ftp://bad", "model": "m"}).status_code == 400


# ---- 实测这份配置:不只测「连得上」,还要测「写得完一份笔记」 ----

def test_admin_test_uses_the_stored_key_when_the_field_is_left_blank(admin_client, monkeypatch):
    """密钥只写不回显，所以自检必须能在输入框为空时测已保存的那把。"""
    admin_client.put("/api/admin/shared-ai", json={"key": "sk-stored", "base_url": "https://relay/v1", "model": "m1"})
    seen = {}

    def fake_test(config):
        seen.update(config)
        return {"model": "m1", "base_url": "https://relay/v1", "reply": "OK",
                "stream_ok": False, "stream_chars": 2400, "stream_detail": "上游在第 2400 字符处中断：protocol_error"}

    monkeypatch.setattr(app_module, "ai_connectivity_test", fake_test)
    resp = admin_client.post("/api/admin/shared-ai/test", json={"key": "", "base_url": "https://relay/v1", "model": "m1"})
    assert resp.status_code == 200
    assert seen["key"] == "sk-stored"
    body = resp.json()
    # 长文自检失败不是整体失败：key 和地址确实通，但笔记会被截断——两件事都要说。
    assert body["ok"] is True and body["stream_ok"] is False
    assert body["stream_chars"] == 2400 and "2400" in body["stream_detail"]
    assert "sk-stored" not in resp.text


def test_admin_test_without_any_key_is_a_400(admin_client):
    assert admin_client.post("/api/admin/shared-ai/test", json={"key": "", "base_url": "", "model": ""}).status_code == 400


def test_admin_test_rejects_internal_base_url(admin_client):
    resp = admin_client.post("/api/admin/shared-ai/test", json={"key": "sk-1", "base_url": "http://127.0.0.1/v1", "model": "m"})
    assert resp.status_code == 400


def test_admin_test_reports_the_upstream_reason(admin_client, monkeypatch):
    admin_client.put("/api/admin/shared-ai", json={"key": "sk-stored", "base_url": "https://relay/v1", "model": "m1"})

    def boom(config):
        raise media_pipeline.AIServiceError("HTTP 401，key 无效或已过期")

    monkeypatch.setattr(app_module, "ai_connectivity_test", boom)
    resp = admin_client.post("/api/admin/shared-ai/test", json={"key": "", "base_url": "https://relay/v1", "model": "m1"})
    assert resp.status_code == 502 and "401" in resp.json()["detail"]


def test_shared_ai_test_is_admin_only(admin_client):
    friend = _as_friend()
    assert friend.post("/api/admin/shared-ai/test", json={"key": "sk-x", "base_url": "", "model": ""}).status_code == 403


# ---- 解析顺序:DB > env;个人请求头 > 共享;health 反映 DB ----

def test_resolution_db_over_env(admin_client, monkeypatch):
    monkeypatch.setenv("AI_API_KEY", "sk-env")
    monkeypatch.setenv("AI_MODEL", "env-model")
    assert app_module._shared_ai_config()["key"] == "sk-env"  # DB 未设 → 用 env
    storage.set_shared_ai_config("sk-db", "https://db/v1", "db-model")
    assert app_module._shared_ai_config()["key"] == "sk-db"  # DB 设了 → 优先 DB
    assert admin_client.get("/api/health").json()["shared_ai"] == {"enabled": True, "model": "db-model"}


def test_personal_key_overrides_shared(admin_client, monkeypatch):
    storage.set_shared_ai_config("sk-db", "https://db/v1", "db-model")
    captured = {}
    monkeypatch.setattr(app_module, "ai_connectivity_test",
                        lambda cfg: captured.update(cfg) or {"model": cfg.get("model", ""), "base_url": cfg.get("base_url", ""), "reply": "OK"})
    admin_client.post("/api/ai/test", headers={"X-AI-Key": "sk-personal"})
    assert captured["key"] == "sk-personal"  # 带个人头 → 用个人,不用共享


# ---- worker 自动流水线用 DB 共享配置 ----

def test_pipeline_uses_db_shared_config(admin_client, monkeypatch, tmp_path):
    admin_user = storage.get_user_by_email(ADMIN_EMAIL)
    media = tmp_path / "c.mp4"
    media.write_bytes(b"x")
    storage.create_task({"id": "dbtask", "owner_id": admin_user["id"], "title": "c.mp4",
                         "source_type": "upload", "status": "pending", "media_path": str(media), "language": "auto"})
    storage.set_shared_ai_config("sk-db", "https://db/v1", "db-model")
    monkeypatch.setattr(media_pipeline, "probe_media", lambda p: 30.0)
    monkeypatch.setattr(media_pipeline, "transcribe_media", lambda p, lang, **kw: (SEGS, "zh", [], "faster-whisper", [], ""))
    monkeypatch.setattr(media_pipeline, "generate_notes", lambda title, segments, ai_config=None: {"chapters": [], "summary_md": "# n"})
    got = {}

    def fake_semantic(segments, ai_config, on_window=None):
        got.update(ai_config or {})
        return [0, 2]

    monkeypatch.setattr(media_pipeline, "semantic_paragraphs", fake_semantic)
    assert storage.claim_next_task("wdb")["id"] == "dbtask"
    media_pipeline.process_task("dbtask", "wdb")
    assert storage.get_task("dbtask")["paragraphs"] == [0, 2]
    assert got["key"] == "sk-db" and got["base_url"] == "https://db/v1"  # 用了 DB 共享配置


@pytest.fixture(autouse=True)
def mock_term_correction(monkeypatch):
    # These tests cover existing pipeline stages; term correction has its own integration tests.
    monkeypatch.setattr(
        media_pipeline, "correct_transcript_terms",
        lambda title, segments, **kwargs: (segments, [], 0),
    )
