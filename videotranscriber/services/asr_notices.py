"""Owner notifications; telemetry persistence can never fail transcription."""
from datetime import datetime, timezone
import json
import logging
import re

from videotranscriber.domain.asr_metadata import PROVIDERS
from videotranscriber.repositories import asr_notices as repository

logger = logging.getLogger(__name__)


def _now():
    return datetime.now(timezone.utc).isoformat()


def _code(value):
    text = str(value)
    if re.fullmatch(r'[1-5][0-9]{2}|[A-Za-z][A-Za-z0-9._]{0,63}', text):
        return text
    return ''


def _alerts():
    raw = json.loads(repository.get_setting('asr_alerts') or '{}')
    result = {}
    if not isinstance(raw, dict):
        return result
    for provider in sorted(PROVIDERS):
        item = raw.get(provider)
        if not isinstance(item, dict) or item.get('kind') not in ('billing', 'credential'):
            continue
        try:
            first = datetime.fromisoformat(item['first_at']).isoformat()
            last = datetime.fromisoformat(item['last_at']).isoformat()
            affected = max(1, int(item['affected']))
        except (KeyError, TypeError, ValueError, OverflowError):
            continue
        result[provider] = dict(kind=item['kind'], code=_code(item.get('code', '')),
                                first_at=first, last_at=last, affected=affected)
    return result


def record_failure(provider, kind, code):
    if provider not in PROVIDERS or kind not in ('billing', 'credential'):
        return
    try:
        alerts = _alerts()
        previous = alerts.get(provider, {})
        now = _now()
        alerts[provider] = dict(kind=kind, code=_code(code), first_at=previous.get('first_at', now),
                                last_at=now, affected=previous.get('affected', 0) + 1)
        repository.set_setting('asr_alerts', json.dumps(alerts))
    except Exception:
        logger.warning('ASR notification persistence failed')


def record_success(provider):
    if provider not in PROVIDERS:
        return
    try:
        alerts = _alerts()
        if provider in alerts:
            del alerts[provider]
            repository.set_setting('asr_alerts', json.dumps(alerts))
    except Exception:
        logger.warning('ASR notification persistence failed')


def notifications(owner_id):
    alerts = [dict(provider=provider, **item) for provider, item in _alerts().items()]
    read_at = repository.get_setting('asr_notice_read_at') or '1970-01-01T00:00:00+00:00'
    events, unread = repository.asr_notice_events(owner_id, read_at)
    return dict(alerts=alerts, events=events, unread=len(alerts) + unread)


def mark_read(owner_id):
    repository.set_setting('asr_notice_read_at', _now())
    return {'unread': notifications(owner_id)['unread']}
