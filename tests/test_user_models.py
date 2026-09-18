"""Encrypted credentials, owner boundaries and write-only model settings."""
import json
import stat
from pathlib import Path
import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from videotranscriber.infrastructure import storage, secrets
from videotranscriber.services import user_models
from videotranscriber.api.routes.model_settings import build_model_settings_router

KEY = 'test-credential-1234'
DRAFT = dict(provider='openai_compatible', base_url='https://api.example.com/v1', model='asr-test', key=KEY)


@pytest.fixture
def context(monkeypatch, tmp_path):
    monkeypatch.setenv('VT_SECRET_KEY_FILE', str(tmp_path / 'private' / 'secret.key'))
    storage.init_db()
    with storage.connect() as conn:
        conn.execute('DELETE FROM sessions')
        conn.execute('DELETE FROM tasks')
        conn.execute('DELETE FROM users')
    owner = storage.create_user('models-a@example.com', 'hash', role='user', status='approved')
    other = storage.create_user('models-b@example.com', 'hash', role='admin', status='approved')
    app = FastAPI()
    @app.middleware('http')
    async def identity(request: Request, call_next):
        request.state.user = other if request.headers.get('x-test-actor') == 'other' else owner
        return await call_next(request)
    app.include_router(build_model_settings_router(shared_ai_available=lambda _: False,
                      ai_connectivity_test=lambda _: {'ok': True}))
    with TestClient(app) as client:
        yield owner, other, client, tmp_path / 'private' / 'secret.key'


def test_encrypted_at_rest_and_master_key_loss(context):
    owner, _, client, key_file = context
    response = client.put('/api/me/model-settings/asr_primary', json=DRAFT)
    assert response.status_code == 200
    assert response.json() == dict(provider='openai_compatible', base_url=DRAFT['base_url'], model='asr-test', key_hint='1234', usable=True)
    assert stat.S_IMODE(key_file.stat().st_mode) == 0o600
    original = key_file.read_bytes()
    records = storage.list_user_model_configs(owner['id'])
    assert KEY not in json.dumps(records)
    assert secrets.decrypt(records[0]['key_ciphertext']) == KEY
    user_models.save_config(owner['id'], 'ai', DRAFT)
    assert key_file.read_bytes() == original
    key_file.write_bytes(Fernet.generate_key())
    assert client.get('/api/me/model-settings').json()['asr_primary']['usable'] is False
    assert user_models.get_user_asr_configs(owner['id']) == []
    assert user_models.get_user_ai_config(owner['id']) is None
    key_file.unlink()
    assert secrets.decrypt(records[0]['key_ciphertext']) is None
    assert not key_file.exists()


def test_owner_isolation_keep_key_delete_backup_and_user_cleanup(context):
    owner, other, client, _ = context
    assert client.put('/api/me/model-settings/asr_primary', json={**DRAFT, 'key': ''}).status_code == 400
    client.put('/api/me/model-settings/asr_primary', json=DRAFT)
    client.put('/api/me/model-settings/asr_backup', json={**DRAFT, 'model': 'backup'})
    result = client.put('/api/me/model-settings/asr_primary', json={**DRAFT, 'key': '', 'model': 'updated'})
    assert result.json()['model'] == 'updated'
    assert user_models.get_user_asr_configs(owner['id'])[0]['key'] == KEY
    assert KEY not in client.get('/api/me/model-settings').text
    assert client.get('/api/me/model-settings', headers={'x-test-actor': 'other'}).json()['asr_primary'] is None
    client.delete('/api/me/model-settings/asr_primary', headers={'x-test-actor': 'other'})
    assert len(user_models.get_user_asr_configs(owner['id'])) == 2
    client.put('/api/me/model-settings/asr_primary', headers={'x-test-actor': 'other'}, json={**DRAFT, 'key': 'other-secret'})
    assert user_models.get_user_asr_configs(owner['id'])[0]['key'] == KEY
    client.delete('/api/me/model-settings/asr_primary')
    assert [item['slot'] for item in user_models.get_user_asr_configs(owner['id'])] == ['asr_backup']
    storage.delete_user(owner['id'])
    assert storage.list_user_model_configs(owner['id']) == []
    assert len(storage.list_user_model_configs(other['id'])) == 1


@pytest.mark.parametrize('url', ['http://127.0.0.1', 'http://2130706433', 'http://0x7f.1', 'http://[::1]', 'http://169.254.169.254', 'file:///tmp/test', 'http://localhost', 'http://x.local'])
def test_private_urls_rejected(context, url):
    _, _, client, _ = context
    assert client.put('/api/me/model-settings/asr_primary', json={**DRAFT, 'base_url': url}).status_code == 400


def test_dashscope_fixed_url_and_safe_validation(context):
    _, _, client, _ = context
    response = client.put('/api/me/model-settings/asr_primary', json={**DRAFT, 'provider': 'dashscope', 'base_url': 'http://127.0.0.1', 'model': ''})
    assert response.json()['base_url'] == 'https://dashscope.aliyuncs.com'
    assert response.json()['model'] == 'qwen-audio-3.0-asr-flash'
    response = client.put('/api/me/model-settings/ai', json={**DRAFT, 'key': KEY * 100})
    assert response.status_code == 422
    assert KEY not in response.text
    assert client.put('/api/me/model-settings/ai', json={**DRAFT, 'provider': 'dashscope'}).status_code == 400
    assert client.put('/api/me/model-settings/ai', json={**DRAFT, 'model': '中文'}).status_code == 400
    assert client.put('/api/me/model-settings/alien', json=DRAFT).status_code == 400
    assert client.put('/api/me/model-settings/ai', json={**DRAFT, 'model': 'model\n'}).status_code == 400


def test_test_connection_uses_draft_without_persisting_and_safe_error(context, monkeypatch):
    from videotranscriber.integrations import openai_asr
    from videotranscriber.domain.asr_errors import CloudASRError
    owner, _, client, _ = context
    calls = []
    monkeypatch.setattr(openai_asr, 'test_connection', lambda key, **kwargs: calls.append((key, kwargs)))
    client.put('/api/me/model-settings/asr_primary', json=DRAFT)
    response = client.post('/api/me/model-settings/asr_primary/test', json={**DRAFT, 'key': '', 'model': 'draft'})
    assert response.json() == {'ok': True}
    assert calls == [(KEY, dict(base_url=DRAFT['base_url'], model='draft'))]
    assert user_models.get_user_asr_configs(owner['id'])[0]['model'] == 'asr-test'
    def error(*args, **kwargs):
        raise CloudASRError('openai_compatible', 'billing', '402')
    monkeypatch.setattr(openai_asr, 'test_connection', error)
    response = client.post('/api/me/model-settings/asr_primary/test', json=DRAFT)
    assert response.status_code == 502
    assert response.json()['detail']['kind'] == 'billing'
    def unsafe(*args, **kwargs):
        raise ValueError(KEY)
    monkeypatch.setattr(openai_asr, 'test_connection', unsafe)
    response = client.post('/api/me/model-settings/asr_primary/test', json=DRAFT)
    assert response.status_code == 502
    assert KEY not in response.text


def test_bulk_delete_cascades_model_configs(context):
    owner, other, _, _ = context
    user_models.save_config(owner['id'], 'ai', DRAFT)
    storage.delete_users_bulk([dict(id=owner['id'], status='approved')], actor_id=other['id'])
    assert storage.list_user_model_configs(owner['id']) == []


def test_task_metadata_legacy_read_and_new_writes(context):
    owner, other, _, _ = context
    for ident, person in [('own', owner), ('other', other)]:
        storage.create_task(dict(id=ident, owner_id=person['id'], title=ident, source_type='upload'))
        with storage.connect() as conn:
            conn.execute("UPDATE tasks SET asr_engine='siliconflow', asr_fallbacks=?, finished_at='2026-01-01T00:00:00+00:00' WHERE id=?", (json.dumps([dict(provider='siliconflow', kind='transient')]), ident))
    old = storage.get_task('own')
    assert old['asr_engine'] == 'openai_compatible'
    assert old['asr_fallbacks'] == [dict(slot='asr_primary', provider='openai_compatible', kind='transient')]
    new = storage.update_task('own', asr_engine='openai_compatible', asr_model='test-model', asr_fallbacks=[dict(slot='asr_backup', provider='openai_compatible', kind='billing')])
    assert new['asr_model'] == 'test-model'
    assert new['content_revision'] == old['content_revision']
    events, unread = storage.asr_notice_events(owner['id'], '2025-01-01T00:00:00+00:00')
    assert unread == 1
    assert [event['task_id'] for event in events] == ['own']
    assert events[0]['model'] == 'test-model'
    with pytest.raises(ValueError):
        storage.update_task('own', asr_fallbacks=[dict(provider='dashscope', kind='billing')])
    with pytest.raises(ValueError):
        storage.update_task('own', asr_model='secret\nmessage')


def test_ai_config_order_hint_and_deleted_user_notices(context):
    owner, other, _, _ = context
    user_models.save_config(owner['id'], 'asr_backup', DRAFT)
    user_models.save_config(owner['id'], 'asr_primary', {**DRAFT, 'model': 'primary'})
    user_models.save_config(owner['id'], 'ai', {**DRAFT, 'key': '  '+KEY+'  '})
    assert [item['slot'] for item in user_models.get_user_asr_configs(owner['id'])] == ['asr_primary', 'asr_backup']
    assert user_models.get_user_ai_config(owner['id']) == dict(key=KEY, base_url=DRAFT['base_url'], model=DRAFT['model'])
    for person in (owner, other):
        storage.set_setting('asr_alerts:'+person['id'], '{}')
        storage.set_setting('asr_notice_read_at:'+person['id'], '2026-01-01')
    storage.delete_user(owner['id'])
    assert storage.get_setting('asr_alerts:'+owner['id']) is None
    assert storage.get_setting('asr_notice_read_at:'+owner['id']) is None
    assert storage.get_setting('asr_alerts:'+other['id']) == '{}'


def test_master_key_failures_do_not_leak(context, monkeypatch, caplog):
    owner, _, client, _ = context
    user_models.save_config(owner['id'], 'ai', DRAFT)
    def fail(*args, **kwargs):
        raise OSError(KEY)
    monkeypatch.setattr(secrets, '_fernet', fail)
    assert user_models.get_user_ai_config(owner['id']) is None
    assert KEY not in caplog.text
    response = client.put('/api/me/model-settings/ai', json=DRAFT)
    assert response.status_code == 400
    assert KEY not in response.text


def test_model_column_migration(context):
    owner, _, _, _ = context
    storage.create_task(dict(id='old', owner_id=owner['id'], title='old', source_type='upload'))
    with storage.connect() as conn:
        conn.execute('ALTER TABLE tasks DROP COLUMN asr_model')
    storage.init_db()
    assert storage.get_task('old')['asr_model'] == ''
    assert storage.update_task('old', asr_model='new-model')['asr_model'] == 'new-model'


def test_test_endpoint_guard_runs_before_provider(context):
    from fastapi import HTTPException
    owner, _, _, _ = context
    calls = []
    def guard(request, name, **kwargs):
        calls.append((name, kwargs['identity']))
        raise HTTPException(429, 'limited')
    app = FastAPI()
    @app.middleware('http')
    async def identity(request, call_next):
        request.state.user = owner
        return await call_next(request)
    app.include_router(build_model_settings_router(shared_ai_available=lambda _: False,
                      ai_connectivity_test=lambda _: pytest.fail('must not call provider'), guard=guard))
    with TestClient(app) as client:
        assert client.post('/api/me/model-settings/ai/test', json=DRAFT).status_code == 429
        assert client.post('/api/me/model-settings/ai/models', json=DRAFT).status_code == 429
    assert calls == [('ai-test', owner['id']), ('ai-test', owner['id'])]


@pytest.mark.parametrize('change', [dict(base_url='https://attacker.example/v1'),
                                    dict(provider='dashscope', base_url='', model='')])
def test_saved_key_never_follows_a_changed_provider_or_endpoint(context, monkeypatch, change):
    from videotranscriber.integrations import dashscope_asr, openai_asr
    _, _, client, _ = context
    assert client.put('/api/me/model-settings/asr_primary', json=DRAFT).status_code == 200
    sent = []
    monkeypatch.setattr(openai_asr, 'test_connection', lambda key, **kwargs: sent.append(key))
    monkeypatch.setattr(dashscope_asr, 'test_connection', lambda key, **kwargs: sent.append(key))
    changed = {**DRAFT, **change, 'key': ''}
    assert client.post('/api/me/model-settings/asr_primary/test', json=changed).status_code == 400
    assert client.post('/api/me/model-settings/asr_primary/models', json=changed).status_code == 400
    assert client.put('/api/me/model-settings/asr_primary', json=changed).status_code == 400
    assert sent == []
    assert client.post('/api/me/model-settings/asr_primary/test', json={**DRAFT, 'key': ''}).status_code == 200
    assert sent == [KEY]


def test_model_list_siliconflow_subtypes_cleaning_sorting_and_limit(context, monkeypatch):
    from videotranscriber.integrations import openai_asr
    _, _, client, _ = context
    calls = []
    values = [f'model-{index:04d}' for index in range(1005)] + ['model-0001', '中文', 'bad\nmodel', 'x' * 101]
    monkeypatch.setattr(openai_asr, 'list_models', lambda key, **kwargs: calls.append((key, kwargs)) or values)
    asr = client.post('/api/me/model-settings/asr_primary/models', json={
        **DRAFT, 'base_url': 'https://api.siliconflow.cn/v1', 'model': 'Qwen/Qwen3-ASR-1.7B',
    })
    ai = client.post('/api/me/model-settings/ai/models', json={
        **DRAFT, 'base_url': 'https://api.siliconflow.cn/v1', 'model': '',
    })
    assert asr.status_code == ai.status_code == 200
    assert asr.json() == {'models': values[:1000], 'filtered': True}
    assert ai.json() == {'models': values[:1000], 'filtered': True}
    assert calls == [
        (KEY, {'base_url': 'https://api.siliconflow.cn/v1', 'sub_type': 'speech-to-text'}),
        (KEY, {'base_url': 'https://api.siliconflow.cn/v1', 'sub_type': 'chat'}),
    ]



def test_siliconflow_connection_test_checks_speech_models(context, monkeypatch):
    from videotranscriber.integrations import openai_asr
    _, _, client, _ = context
    calls = []
    monkeypatch.setattr(openai_asr, 'test_connection', lambda key, **kwargs: calls.append(kwargs) or {'model_missing': False})
    response = client.post('/api/me/model-settings/asr_backup/test', json={
        **DRAFT, 'base_url': 'https://api.siliconflow.cn/v1', 'model': 'Qwen/Qwen3-ASR-1.7B',
    })
    assert response.status_code == 200
    assert calls == [dict(base_url='https://api.siliconflow.cn/v1', model='Qwen/Qwen3-ASR-1.7B', sub_type='speech-to-text')]

def test_custom_model_filters_and_empty_filter_falls_back_to_all(context, monkeypatch):
    from videotranscriber.integrations import openai_asr
    _, _, client, _ = context
    values = ['chat-main', 'text-embed', 'Whisper-Large', 'sensevoice-small', 'reranker', 'vision-chat']
    monkeypatch.setattr(openai_asr, 'list_models', lambda *args, **kwargs: values)
    asr = client.post('/api/me/model-settings/asr_primary/models', json=DRAFT).json()
    ai = client.post('/api/me/model-settings/ai/models', json=DRAFT).json()
    assert asr == {'models': ['Whisper-Large', 'sensevoice-small'], 'filtered': True}
    assert ai == {'models': ['chat-main', 'sensevoice-small', 'vision-chat'], 'filtered': True}

    monkeypatch.setattr(openai_asr, 'list_models', lambda *args, **kwargs: ['chat-main', 'general-model'])
    fallback = client.post('/api/me/model-settings/asr_primary/models', json=DRAFT).json()
    assert fallback == {'models': ['chat-main', 'general-model'], 'filtered': False}


def test_dashscope_model_list_is_built_in_and_never_calls_network(context, monkeypatch):
    from videotranscriber.integrations import openai_asr
    _, _, client, _ = context
    monkeypatch.setattr(openai_asr, 'list_models', lambda *args, **kwargs: pytest.fail('must not call provider'))
    response = client.post('/api/me/model-settings/asr_primary/models', json={
        **DRAFT, 'provider': 'dashscope', 'base_url': '', 'model': '',
    })
    assert response.json() == {'models': ['qwen-audio-3.0-asr-flash'], 'filtered': True}


@pytest.mark.parametrize('url', ['https://api.example.com/v1?x=1', 'https://api.example.com/v1?',
                                 'https://api.example.com/other#', 'https://api.example.com/v1#/audio'])
def test_endpoint_cannot_smuggle_a_query_or_fragment(context, url):
    _, _, client, _ = context
    assert client.put('/api/me/model-settings/asr_primary', json={**DRAFT, 'base_url': url}).status_code == 400


@pytest.mark.parametrize('action', ['save', 'delete'])
def test_saving_or_deleting_a_slot_clears_only_its_alert(context, action):
    from videotranscriber.services import asr_notices
    owner, _, client, _ = context
    assert client.put('/api/me/model-settings/asr_primary', json=DRAFT).status_code == 200
    asr_notices.record_failure(owner['id'], 'asr_primary', 'openai_compatible', 'credential', '401')
    asr_notices.record_failure(owner['id'], 'asr_backup', 'openai_compatible', 'billing', '402')
    if action == 'save':
        assert client.put('/api/me/model-settings/asr_primary', json=DRAFT).status_code == 200
    else:
        assert client.delete('/api/me/model-settings/asr_primary').status_code == 200
    assert [alert['slot'] for alert in asr_notices.notifications(owner['id'])['alerts']] == ['asr_backup']
