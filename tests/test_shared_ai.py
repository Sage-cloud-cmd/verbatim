from __future__ import annotations

# 数据目录隔离与 AI 环境变量清洗由项目根 conftest.py 统一强制(见该文件说明)。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.services import transcription as media_pipeline
from videotranscriber.infrastructure import storage
from videotranscriber.services import content as se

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
    storage.set_setting("shared_ai_for_all", "true")
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    monkeypatch.setenv("AI_MODEL", "grok-4.5")
    assert test_client.get("/api/health").json()["shared_ai"] == {"enabled": True, "model": "grok-4.5"}


# ---- 端点兜底:不带个人 key 头,有共享 key 即放行 ----

def test_paragraphs_falls_back_to_shared_key(client, monkeypatch):
    test_client, user = client
    _seed_success_task(user["id"])
    storage.set_setting("shared_ai_for_all", "true")
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    monkeypatch.setattr(app_module, "semantic_paragraphs", lambda segments, ai_config: [0, 4])
    response = test_client.post("/api/tasks/s1/paragraphs")
    assert response.status_code == 200
    assert storage.get_task("s1")["paragraphs"] == [0, 4]


def test_translate_falls_back_to_shared_key(client, monkeypatch):
    test_client, user = client
    _seed_success_task(user["id"])
    storage.set_setting("shared_ai_for_all", "true")
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    monkeypatch.setattr(
        app_module, "translate_segments",
        lambda window, ai_config=None, batch_size=None, target_lang=None: {"translations": ["译文" for _ in window]},
    )
    response = test_client.post("/api/tasks/s1/translate", json={"start": 0, "count": 10})
    assert response.status_code == 200
    assert response.json()["done"] is True


def test_ai_test_uses_shared_config_without_personal_key(client, monkeypatch):
    test_client, _ = client
    storage.set_setting("shared_ai_for_all", "true")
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
    monkeypatch.setattr(media_pipeline, "transcribe_media", lambda p, lang, **kwargs: (SEGS, "zh", [], "faster-whisper", [], ""))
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
    storage.set_setting("shared_ai_for_all", "true")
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
    storage.set_setting("shared_ai_for_all", "true")
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    assert storage.claim_next_task("w-en2")["id"] == "en1"
    media_pipeline.process_task("en1", "w-en2")
    item = storage.get_task("en1")
    assert item["status"] == "success"  # AI 是增值层,软失败绝不砸任务
    assert item["paragraphs"] == []


def test_pipeline_note_failure_keeps_transcript_but_does_not_save_fake_ai_notes(client, monkeypatch, tmp_path):
    _, user = client
    _make_pending_task(user["id"], tmp_path)
    monkeypatch.setattr(media_pipeline, "probe_media", lambda p: 50.0)
    monkeypatch.setattr(media_pipeline, "transcribe_media", lambda p, lang, **kwargs: (SEGS, "zh", [], "faster-whisper", [], ""))
    monkeypatch.setattr(media_pipeline, "semantic_paragraphs", lambda *args, **kwargs: [0, 3])
    monkeypatch.setattr(
        media_pipeline,
        "generate_notes",
        lambda *args, **kwargs: (_ for _ in ()).throw(se.AIServiceError("共享站超时")),
    )
    storage.set_setting("shared_ai_for_all", "true")
    monkeypatch.setenv("AI_API_KEY", "sk-server")
    assert storage.claim_next_task("w-note-fail")["id"] == "en1"
    media_pipeline.process_task("en1", "w-note-fail")
    item = storage.get_task("en1")
    assert item["status"] == "success" and item["segments"] == SEGS
    assert item["summary_md"] == ""
    assert item["chapters"]  # 仍保留可定位的确定性章节，思维导图有安全兜底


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


@pytest.fixture(autouse=True)
def mock_term_correction(monkeypatch):
    # These tests cover existing pipeline stages; term correction has its own integration tests.
    monkeypatch.setattr(
        media_pipeline, "correct_transcript_terms",
        lambda title, segments, **kwargs: (segments, [], 0),
    )


def test_shared_ai_is_private_by_default_and_health_is_user_scoped(client, monkeypatch):
    test_client, user = client
    monkeypatch.setenv('AI_API_KEY', 'owner-only-key')
    monkeypatch.setenv('AI_MODEL', 'owner-model')
    assert test_client.get('/api/health').json()['shared_ai']['enabled'] is False
    assert test_client.get('/api/me/model-settings').json()['shared_ai_available'] is False
    assert test_client.post('/api/ai/test').status_code == 400
    with TestClient(app_module.app) as anonymous:
        assert anonymous.get('/api/health').json()['shared_ai']['enabled'] is False
    storage.set_setting('shared_ai_for_all', 'true')
    assert test_client.get('/api/me/model-settings').json()['shared_ai_available'] is True
    assert test_client.get('/api/health').json()['shared_ai']['model'] == 'owner-model'


def test_personal_ai_precedes_shared_and_header_precedes_personal(client, monkeypatch):
    test_client, user = client
    storage.set_setting('shared_ai_for_all', 'true')
    monkeypatch.setenv('AI_API_KEY', 'shared-test-key')
    saved = {'provider': 'openai_compatible', 'key': 'personal-test-key',
             'base_url': 'https://personal.example/v1', 'model': 'personal-model'}
    assert test_client.put('/api/me/model-settings/ai', json=saved).status_code == 200
    seen = []
    def probe(cfg):
        seen.append(cfg)
        return {'model': cfg['model'], 'base_url': cfg['base_url'], 'reply': 'OK'}
    monkeypatch.setattr(app_module, 'ai_connectivity_test', probe)
    assert test_client.post('/api/ai/test').json()['shared'] is False
    assert seen[-1]['key'] == 'personal-test-key'
    assert test_client.get('/api/health').json()['shared_ai']['model'] == 'personal-model'
    assert test_client.post('/api/ai/test', headers={'X-AI-Key': 'header-test-key'}).status_code == 200
    assert seen[-1]['key'] == 'header-test-key'


@pytest.mark.parametrize('role,shared,personal,expected', [
    ('user', False, False, None), ('admin', False, False, 'shared'),
    ('user', True, False, 'shared'), ('user', True, True, 'personal'),
    ('admin', False, True, 'personal'),
])
def test_automatic_ai_owner_policy(client, monkeypatch, tmp_path, role, shared, personal, expected):
    test_client, user = client
    if role == 'admin':
        with storage.connect() as conn:
            conn.execute('UPDATE users SET role=? WHERE id=?', (role, user['id']))
    if shared:
        storage.set_setting('shared_ai_for_all', 'true')
    monkeypatch.setenv('AI_API_KEY', 'shared')
    if personal:
        assert test_client.put('/api/me/model-settings/ai', json={
            'provider': 'openai_compatible', 'key': 'personal',
            'base_url': 'https://personal.example/v1', 'model': 'personal-model',
        }).status_code == 200
    _make_pending_task(user['id'], tmp_path)
    _mock_transcription(monkeypatch)
    calls = []
    monkeypatch.setattr(media_pipeline, 'semantic_paragraphs', lambda *a, **kw: [])
    def notes(*args, ai_config=None):
        calls.append(ai_config['key'])
        return {'summary_md': '# notes', 'chapters': []}
    monkeypatch.setattr(media_pipeline, 'generate_notes', notes)
    assert storage.claim_next_task('policy-worker')
    media_pipeline.process_task('en1', 'policy-worker')
    assert storage.get_task('en1')['status'] == 'success'
    assert calls == ([] if expected is None else [expected])
    if expected is None:
        assert storage.get_task('en1')['summary_md'] == ''
