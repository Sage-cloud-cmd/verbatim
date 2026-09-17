"""Provenance safety, notice lifecycle, unread and owner-privacy contracts."""
import json
import pytest
from fastapi.testclient import TestClient
from videotranscriber.infrastructure import storage
from videotranscriber.services import asr_notices as notices
from videotranscriber.services import authentication as auth
from videotranscriber.web import application


@pytest.fixture(autouse=True)
def isolated_db():
    storage.init_db()
    with storage.connect() as conn:
        conn.execute('DELETE FROM sessions')
        conn.execute('DELETE FROM tasks')
        conn.execute('DELETE FROM users')
        conn.execute('DELETE FROM settings')
    application._rate_attempts.clear()


def user(role='admin'):
    return storage.create_user(role + '@notices.example.com', auth.hash_password('notice-pass-123'),
                               role=role, status='approved', must_change_password=False)


def task(owner, ident='one', **kwargs):
    return storage.create_task(dict(id=ident, owner_id=owner['id'], title='PRIVATE TITLE '+ident,
                                    source_type='upload', **kwargs))


def test_alert_lifecycle(monkeypatch):
    monkeypatch.setattr(notices, '_now', lambda: '2026-01-01T00:00:00+00:00')
    notices.record_failure('owner', 'asr_primary', 'dashscope', 'billing', 'Arrearage')
    notices.record_failure('owner', 'asr_backup', 'openai_compatible', 'credential', 401)
    first = notices.notifications('owner')['alerts']
    assert first[0] == dict(slot='asr_primary', provider='dashscope', kind='billing', code='Arrearage',
                           first_at='2026-01-01T00:00:00+00:00', last_at='2026-01-01T00:00:00+00:00', affected=1)
    monkeypatch.setattr(notices, '_now', lambda: '2026-01-02T00:00:00+00:00')
    notices.record_failure('owner', 'asr_primary', 'dashscope', 'credential', 403)
    alert = notices.notifications('owner')['alerts'][0]
    assert (alert['kind'], alert['code'], alert['affected'], alert['first_at'], alert['last_at']) == (
        'credential', '403', 2, first[0]['first_at'], '2026-01-02T00:00:00+00:00')
    before = storage.get_setting('asr_alerts:owner')
    for kind in ('transient', 'invalid'):
        notices.record_failure('owner', 'asr_primary', 'dashscope', kind, 500)
    assert storage.get_setting('asr_alerts:owner') == before
    notices.record_success('owner', 'asr_primary')
    assert [a['provider'] for a in notices.notifications('owner')['alerts']] == ['openai_compatible']


def test_failure_storage_and_codes_are_safe(monkeypatch, caplog):
    notices.record_failure('owner', 'asr_primary', 'dashscope', 'billing', 'oss://private?signature=SECRET')
    assert notices.notifications('owner')['alerts'][0]['code'] == ''
    def fail(*args):
        raise RuntimeError('SECRET message body')
    monkeypatch.setattr(notices.repository, 'set_setting', fail)
    notices.record_failure('owner', 'asr_primary', 'dashscope', 'credential', 401)
    notices.record_success('owner', 'asr_primary')
    assert 'SECRET' not in caplog.text
    assert caplog.text.count('ASR notification persistence failed') == 2


def test_provenance_round_trip_revision_lease_and_requeue():
    owner = user()
    original = task(owner)
    assert (original['asr_engine'], original['asr_fallbacks']) == ('', [])
    storage.claim_next_task('worker')
    fallbacks = [dict(slot='asr_primary', provider='dashscope', kind='billing')]
    assert storage.update_claim('one', 'worker', asr_engine='openai_compatible', asr_fallbacks=fallbacks, subtitle_origin='ai')
    current = storage.get_task('one')
    assert (current['asr_engine'], current['asr_fallbacks'], current['content_revision'], current['subtitle_origin']) == ('openai_compatible', fallbacks, original['content_revision'], 'ai')
    assert not storage.update_claim('one', 'other', asr_engine='sensevoice')
    assert storage.get_task('one')['asr_engine'] == 'openai_compatible'
    storage.finish_claim('one', 'worker', 'failed')
    queued = storage.queue_task('one')
    assert (queued['asr_engine'], queued['asr_fallbacks']) == ('', [])


@pytest.mark.parametrize('changes', [dict(asr_engine='SECRET'), dict(asr_fallbacks=[dict(slot='asr_primary', provider='dashscope', kind='billing', message='SECRET')]), dict(asr_fallbacks=[dict(slot='asr_primary', provider='unknown', kind='billing')]), dict(asr_fallbacks=[dict(slot='asr_primary', provider='dashscope', kind='unknown')])])
def test_reject_unsafe_task_metadata(changes):
    owner = user()
    with pytest.raises(ValueError):
        task(owner, **changes)
    task(owner)
    storage.claim_next_task('worker')
    with pytest.raises(ValueError):
        storage.update_claim('one', 'worker', **changes)
    with pytest.raises(ValueError):
        storage.update_task('one', **changes)


def test_notifications_api_privacy_uncapped_unread_and_read():
    owner, other = user(), user('user')
    for i in range(25):
        task(owner, str(i), status='success', asr_engine='sensevoice',
             asr_fallbacks=[dict(slot='asr_primary', provider='dashscope', kind='transient')])
        with storage.connect() as conn:
            conn.execute('UPDATE tasks SET finished_at=? WHERE id=?', (f'2026-01-01T00:00:{i:02}+00:00', str(i)))
    task(other, 'other', status='success', asr_engine='sensevoice',
         asr_fallbacks=[dict(slot='asr_primary', provider='dashscope', kind='billing')])
    with storage.connect() as conn:
        conn.execute("UPDATE tasks SET finished_at='2026-01-01T00:00:30+00:00' WHERE id='other'")
    for person in (owner, other):
        notices.record_failure(person['id'], 'asr_primary', 'dashscope', 'billing', 400)
    storage.set_setting('asr_notice_read_at:'+owner['id'], '2026-01-01T00:00:01+00:00')
    with TestClient(application.app) as client:
        assert client.post('/api/login', json=dict(email=owner['email'], password='notice-pass-123')).status_code == 200
        assert client.get('/api/admin/notifications').status_code == 404
        result = client.get('/api/notifications').json()
        assert result['unread'] == 24
        assert len(result['events']) == 20
        assert result['events'][0] == dict(task_id='24', title='PRIVATE TITLE 24', finished_at='2026-01-01T00:00:24+00:00', engine='sensevoice', model='', fallbacks=[dict(slot='asr_primary', provider='dashscope', kind='transient')])
        assert all(e['task_id'] != 'other' for e in result['events'])
        assert client.post('/api/notifications/read').json() == {'unread': 1}
        assert client.get('/api/notifications').json()['unread'] == 1
        assert storage.get_setting('asr_notice_read_at:'+owner['id']) > '2026-01-01'
        assert storage.get_setting('asr_notice_read_at:'+other['id']) is None
        assert client.post('/api/login', json=dict(email=other['email'], password='notice-pass-123')).status_code == 200
        result = client.get('/api/notifications').json()
        assert result['unread'] == 2
        assert [event['task_id'] for event in result['events']] == ['other']
        assert client.post('/api/notifications/read').json() == {'unread': 1}
        notices.record_success(other['id'], 'asr_primary')
        assert notices.notifications(other['id'])['alerts'] == []
        assert len(notices.notifications(owner['id'])['alerts']) == 1


def test_existing_database_migration_keeps_old_task():
    owner = user()
    task(owner)
    with storage.connect() as conn:
        conn.execute('ALTER TABLE tasks DROP COLUMN asr_engine')
        conn.execute('ALTER TABLE tasks DROP COLUMN asr_fallbacks')
    storage.init_db()
    restored = storage.get_task('one')
    assert (restored['title'], restored['asr_engine'], restored['asr_fallbacks']) == ('PRIVATE TITLE one', '', [])
    updated = storage.update_task('one', asr_engine='openai_compatible', asr_fallbacks=[dict(slot='asr_primary', provider='dashscope', kind='billing')])
    assert updated['asr_engine'] == 'openai_compatible'
    assert updated['asr_fallbacks'] == [dict(slot='asr_primary', provider='dashscope', kind='billing')]


def test_lease_requeue_clears_previous_attempt_provenance():
    owner = user()
    task(owner)
    storage.claim_next_task('worker')
    storage.update_claim('one', 'worker', asr_engine='sensevoice', asr_fallbacks=[dict(slot='asr_primary', provider='dashscope', kind='billing')])
    assert storage.requeue_expired_leases('2999-01-01T00:00:00+00:00') == 1
    retried = storage.get_task('one')
    assert (retried['asr_engine'], retried['asr_fallbacks']) == ('', [])


@pytest.mark.parametrize('read_at, finished_at, expected', [
    ('2026-01-01T00:00:00.123456+00:00', '2026-01-01T00:00:00.123457+00:00', 1),
    ('2026-01-01T00:00:00.123456+00:00', '2026-01-01T00:00:00.123456+00:00', 0),
    ('2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00.000000+00:00', 0),
    ('2026-01-01T00:00:00.000000+00:00', '2026-01-01T00:00:00+00:00', 0),
    ('2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00.000001+00:00', 1),
])
def test_unread_preserves_microseconds(read_at, finished_at, expected):
    owner = user()
    task(owner, asr_engine='sensevoice', asr_fallbacks=[dict(slot='asr_primary', provider='dashscope', kind='billing')])
    with storage.connect() as conn:
        conn.execute('UPDATE tasks SET finished_at=? WHERE id=?', (finished_at, 'one'))
    storage.set_setting('asr_notice_read_at:'+owner['id'], read_at)
    assert notices.notifications(owner['id'])['unread'] == expected
