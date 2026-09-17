"""Persistence and pipeline contracts for term correction; all data is temporary."""
import json

import pytest

from videotranscriber.infrastructure import storage
from videotranscriber.integrations import bilibili
from videotranscriber.services import content, transcription as pipeline


SEGS = [{'start': 0.125, 'end': 1.875, 'text': '原码 View'}]
REFS = [{'start': 0, 'end': 2, 'text': '源码 Vue'}]
TERMS = [{'start': 0.125, 'from': '原码', 'to': '源码'}]


@pytest.fixture
def isolated_db(monkeypatch, tmp_path):
    for name, path in [('DATA_DIR', tmp_path), ('DB_PATH', tmp_path / 'app.db'),
                       ('UPLOAD_DIR', tmp_path / 'uploads'), ('EXPORT_DIR', tmp_path / 'exports')]:
        monkeypatch.setattr(storage, name, path)
    monkeypatch.setattr(pipeline, 'UPLOAD_DIR', tmp_path / 'uploads')
    return tmp_path


@pytest.fixture
def owner(isolated_db):
    storage.init_db()
    return storage.create_user('terms@example.com', 'fake-hash', status='approved', role='user', must_change_password=False)['id']


def create_task(owner, **kwargs):
    return storage.create_task({'id': 'terms', 'title': '标题', 'owner_id': owner, 'source_type': 'upload', **kwargs})


@pytest.fixture
def ai_stages(monkeypatch, owner):
    observed = []
    monkeypatch.setattr(pipeline.user_models, 'get_user_ai_config',
                        lambda user_id: {'key': 'test-only'} if user_id == owner else None)

    def paragraphs(segments, **kwargs):
        observed.append(segments)
        return [0]

    def notes(title, segments, **kwargs):
        observed.append(segments)
        return {'summary_md': '# Notes', 'chapters': []}

    monkeypatch.setattr(pipeline, 'semantic_paragraphs', paragraphs)
    monkeypatch.setattr(pipeline, 'generate_notes', notes)
    return observed


def finalize(owner, **kwargs):
    create_task(owner)
    assert storage.claim_next_task('worker')
    return pipeline._finalize_task('terms', 'worker', '标题', SEGS, owner_id=owner, duration=2,
                                   language='zh', expected_content_revision=0, **kwargs)


def test_correction_precedes_transcript_storage_and_feeds_following_stages(owner, monkeypatch, ai_stages):
    def request(*args):
        item = storage.get_task('terms')
        assert item['progress'] == 69 and item['stage'] == '校正术语' and item['segments'] == []
        return '[{"i":0,"from":"原码","to":"源码"},{"i":0,"from":"View","to":"Vue"},{"i":9,"from":"x","to":"y"}]'

    logs = []
    monkeypatch.setattr(content, '_api_request', request)
    monkeypatch.setattr(pipeline._logger, 'info', lambda *args: logs.append(args))
    assert finalize(owner, correct_terms=True, reference_segments=REFS)
    item = storage.get_task('terms')
    assert item['segments'] == [{'start': 0.125, 'end': 1.875, 'text': '源码 Vue'}]
    assert item['terms'] == TERMS + [{'start': 0.125, 'from': 'View', 'to': 'Vue'}]
    assert ai_stages == [item['segments'], item['segments']]
    assert logs == [('term correction task=%s proposed=%d applied=%d rejected=%d', 'terms', 3, 2, 1)]
    assert SEGS[0]['text'] == '原码 View'


@pytest.mark.parametrize('failure', ['api', 'parse', 'unconfigured'])
def test_correction_soft_failure_keeps_original(owner, monkeypatch, ai_stages, failure):
    calls, warnings = [], []

    def request(*args):
        calls.append(1)
        if failure == 'parse':
            return 'not JSON'
        raise content.AIServiceError('provider unavailable')

    monkeypatch.setattr(content, '_api_request', request)
    monkeypatch.setattr(pipeline._logger, 'warning', lambda *args: warnings.append(args))
    if failure == 'unconfigured':
        monkeypatch.setattr(pipeline.user_models, 'get_user_ai_config', lambda user_id: None)
    assert finalize(owner, correct_terms=True, reference_segments=REFS)
    item = storage.get_task('terms')
    assert item['segments'] == SEGS and item['terms'] == []
    assert len(calls) == {'api': 1, 'parse': 2, 'unconfigured': 0}[failure]
    assert sum(str(args[0]).startswith('term correction') for args in warnings) == 1
    if failure == 'unconfigured':
        assert ai_stages == []


def test_disabled_correction_calls_no_ai(owner, monkeypatch, ai_stages):
    monkeypatch.setattr(content, '_api_request', lambda *args: pytest.fail('term correction must be skipped'))
    assert finalize(owner, correct_terms=False, reference_segments=REFS)
    assert storage.get_task('terms')['segments'] == SEGS
    assert storage.get_task('terms')['terms'] == []


def test_correction_cannot_overwrite_concurrent_transcript_edit(owner, monkeypatch, ai_stages):
    edited = [{'start': 0, 'end': 2, 'text': '用户已修改'}]

    def request(*args):
        storage.update_task('terms', segments=edited)
        return '[{"i":0,"from":"View","to":"Vue"}]'

    monkeypatch.setattr(content, '_api_request', request)
    with pytest.raises(pipeline.ClaimLost):
        finalize(owner, correct_terms=True)
    assert storage.get_task('terms')['segments'] == edited
    assert storage.get_task('terms')['terms'] == [] and ai_stages == []


@pytest.mark.parametrize('source', ['bilibili_subtitle', 'bilibili_audio', 'imported', 'douyin', 'upload'])
def test_source_routes_enable_only_asr_correction(owner, isolated_db, monkeypatch, ai_stages, source):
    media = storage.UPLOAD_DIR / 'terms.m4a'
    media.write_bytes(b'fake audio')
    source_type = 'bilibili' if source.startswith('bilibili') else ('upload' if source == 'imported' else source)
    task = create_task(owner, source_type=source_type, source='https://example.invalid/video', media_path=str(media),
                       segments=SEGS if source == 'imported' else [], imported_transcript=source == 'imported')
    monkeypatch.setattr(pipeline, 'probe_media', lambda path: 2)
    monkeypatch.setattr(pipeline, 'transcribe_media', lambda *args, **kwargs: (SEGS, 'zh', REFS, "faster-whisper", [], ""))
    monkeypatch.setattr(bilibili, 'resolve', lambda url: {'title': '标题', 'duration': 2, 'aid': 1, 'cid': 2})
    monkeypatch.setattr(bilibili, 'fetch_subtitle_segments', lambda *args, **kwargs: (SEGS, 'manual') if source == 'bilibili_subtitle' else None)
    monkeypatch.setattr(bilibili, 'download_audio', lambda *args: media)
    calls = []

    def request(system, user, config):
        calls.append(user)
        return '[{"i":0,"from":"原码","to":"源码"}]'

    monkeypatch.setattr(content, '_api_request', request)
    assert storage.claim_next_task('worker')
    pipeline.process_task(task['id'], 'worker')
    item = storage.get_task('terms')
    should_correct = source in {'bilibili_audio', 'douyin', 'upload'}
    assert item['status'] == 'success'
    assert len(calls) == int(should_correct)
    assert item['segments'][0]['text'] == ('源码 View' if should_correct else '原码 View')
    assert item['terms'] == (TERMS if should_correct else [])
    if should_correct:
        assert '   参考：源码 Vue' in calls[0]


def test_legacy_database_migrates_and_reads_writes_terms(isolated_db):
    legacy_schema = storage.SCHEMA.replace("  terms_json TEXT NOT NULL DEFAULT '[]',\n", '')
    with storage.connect() as conn:
        conn.executescript(legacy_schema)
    user = storage.create_user('legacy@example.com', 'fake-hash', status='approved', role='user', must_change_password=False)
    with storage.connect() as conn:
        conn.execute('INSERT INTO tasks (id,title,source_type,owner_id,created_at,updated_at) VALUES (?,?,?,?,?,?)',
                     ('legacy', 'old', 'upload', user['id'], storage.now_iso(), storage.now_iso()))
    storage.init_db()
    assert storage.get_task('legacy')['terms'] == []
    assert storage.update_task('legacy', terms=TERMS)['terms'] == TERMS
    assert storage.claim_next_task('worker')['id'] == 'legacy'
    assert storage.update_claim('legacy', 'worker', terms=TERMS + TERMS)
    assert storage.get_task('legacy')['terms'] == TERMS + TERMS
    with storage.connect() as conn:
        assert json.loads(conn.execute('SELECT terms_json FROM tasks WHERE id=?', ('legacy',)).fetchone()[0]) == TERMS + TERMS


@pytest.mark.parametrize('operation', ['worker_source', 'retry', 'expired', 'disabled', 'expired_disabled'])
def test_terms_clear_where_paragraphs_clear(owner, operation):
    create_task(owner, terms=TERMS, paragraphs=[0])
    assert storage.get_task('terms')['terms'] == TERMS
    assert storage.claim_next_task('worker')
    if operation == 'worker_source':
        assert storage.update_claim('terms', 'worker', segments=SEGS)
    elif operation == 'retry':
        assert storage.queue_task('terms')
    elif operation == 'disabled':
        storage.update_user_status(owner, 'disabled', owner)
    else:
        with storage.connect() as conn:
            conn.execute("UPDATE tasks SET lease_until='2000-01-01T00:00:00+00:00' WHERE id='terms'")
            if operation == 'expired_disabled':
                conn.execute("UPDATE users SET status='disabled' WHERE id=?", (owner,))
        assert storage.requeue_expired_leases() == 1
    item = storage.get_task('terms')
    assert item['paragraphs'] == [] and item['terms'] == []


@pytest.mark.parametrize('origin', ['ai', 'manual', ''])
def test_imported_subtitle_origin_controls_real_correction_stage(owner, monkeypatch, ai_stages, origin):
    task = create_task(owner, source_type='bilibili', segments=SEGS,
                       imported_transcript=True, subtitle_origin=origin)
    calls = []

    def correct(title, segments, **kwargs):
        calls.append(kwargs.get('reference_segments'))
        return [{'start': 0.125, 'end': 1.875, 'text': '源码 View'}], TERMS, 0

    monkeypatch.setattr(pipeline, 'correct_transcript_terms', correct)
    assert storage.claim_next_task('worker')
    pipeline.process_task(task['id'], 'worker')
    item = storage.get_task(task['id'])
    assert calls == ([None] if origin == 'ai' else [])
    assert item['status'] == 'success'
    assert item['segments'][0]['text'] == ('源码 View' if origin == 'ai' else '原码 View')


def test_legacy_database_migrates_subtitle_origin_and_preserves_it_on_updates(isolated_db):
    legacy_schema = storage.SCHEMA.replace("  subtitle_origin TEXT NOT NULL DEFAULT '',\n", '')
    with storage.connect() as conn:
        conn.executescript(legacy_schema)
    user = storage.create_user('subtitle-legacy@example.com', 'fake-hash', status='approved', must_change_password=False)
    with storage.connect() as conn:
        conn.execute('INSERT INTO tasks (id,title,source_type,owner_id,created_at,updated_at) VALUES (?,?,?,?,?,?)',
                     ('legacy', 'old', 'bilibili', user['id'], storage.now_iso(), storage.now_iso()))
    storage.init_db()
    storage.init_db()
    assert storage.get_task('legacy')['subtitle_origin'] == ''
    task = create_task(user['id'], subtitle_origin='ai')
    assert task['subtitle_origin'] == 'ai'
    assert storage.update_task(task['id'], segments=SEGS)['subtitle_origin'] == 'ai'
    assert storage.queue_task(task['id'])
    assert storage.get_task(task['id'])['subtitle_origin'] == 'ai'
