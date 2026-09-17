"""Owner notifications; telemetry persistence can never fail transcription."""
from datetime import datetime, timezone
import json
import logging
import re

from videotranscriber.domain.asr_metadata import PROVIDERS

SLOTS = ("asr_primary", "asr_backup")
from videotranscriber.repositories import asr_notices as repository

logger = logging.getLogger(__name__)


def _now():
    return datetime.now(timezone.utc).isoformat()


def _code(value):
    text = str(value)
    if re.fullmatch(r'[1-5][0-9]{2}|[A-Za-z][A-Za-z0-9._]{0,63}', text):
        return text
    return ''


def _alerts(user_id):
    raw = json.loads(repository.get_setting(f'asr_alerts:{user_id}') or '{}')
    result = {}
    if not isinstance(raw, dict):
        return result
    for slot in SLOTS:
        item = raw.get(slot)
        if not isinstance(item, dict) or item.get('provider') not in PROVIDERS or item.get('kind') not in ('billing', 'credential'):
            continue
        try:
            first = datetime.fromisoformat(item['first_at']).isoformat()
            last = datetime.fromisoformat(item['last_at']).isoformat()
            affected = max(1, int(item['affected']))
        except (KeyError, TypeError, ValueError, OverflowError):
            continue
        result[slot] = dict(provider=item['provider'], kind=item['kind'], code=_code(item.get('code', '')),
                                first_at=first, last_at=last, affected=affected)
    return result


def record_failure(user_id, slot, provider, kind, code):
    if not user_id or slot not in SLOTS or provider not in PROVIDERS or kind not in ('billing', 'credential'):
        return
    try:
        alerts = _alerts(user_id)
        previous = alerts.get(slot, {})
        now = _now()
        alerts[slot] = dict(provider=provider, kind=kind, code=_code(code), first_at=previous.get('first_at', now),
                                last_at=now, affected=previous.get('affected', 0) + 1)
        repository.set_setting(f'asr_alerts:{user_id}', json.dumps(alerts))
    except Exception:
        logger.warning('ASR notification persistence failed')


def clear_alert(user_id, slot):
    """配置被重新保存或删除后，旧的提醒不再代表当前配置。"""
    record_success(user_id, slot)


def record_success(user_id, slot):
    if not user_id or slot not in SLOTS:
        return
    try:
        alerts = _alerts(user_id)
        if slot in alerts:
            del alerts[slot]
            repository.set_setting(f'asr_alerts:{user_id}', json.dumps(alerts))
    except Exception:
        logger.warning('ASR notification persistence failed')


def notifications(owner_id):
    alerts = [dict(slot=slot, **item) for slot, item in _alerts(owner_id).items()]
    read_at = repository.get_setting(f'asr_notice_read_at:{owner_id}') or '1970-01-01T00:00:00+00:00'
    events, unread = repository.asr_notice_events(owner_id, read_at)
    return dict(alerts=alerts, events=events, unread=len(alerts) + unread)


def mark_read(owner_id):
    repository.set_setting(f'asr_notice_read_at:{owner_id}', _now())
    return {'unread': notifications(owner_id)['unread']}
