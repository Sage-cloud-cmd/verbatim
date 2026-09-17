"""Safe, finite ASR provenance persisted on tasks."""
PROVIDERS = frozenset({'dashscope', 'siliconflow'})
KINDS = frozenset({'billing', 'credential', 'transient', 'invalid'})
ENGINES = PROVIDERS | {'sensevoice', 'faster-whisper', 'subtitle', ''}


def validate_engine(value):
    if not isinstance(value, str) or value not in ENGINES:
        raise ValueError('Invalid ASR engine')
    return value


def validate_fallbacks(value):
    if not isinstance(value, list) or len(value) > len(PROVIDERS):
        raise ValueError('Invalid ASR fallbacks')
    result = []
    for entry in value:
        if (not isinstance(entry, dict) or set(entry) != {'provider', 'kind'}
                or not isinstance(entry['provider'], str) or entry['provider'] not in PROVIDERS
                or not isinstance(entry['kind'], str) or entry['kind'] not in KINDS
                or any(item['provider'] == entry['provider'] for item in result)):
            raise ValueError('Invalid ASR fallback')
        result.append({'provider': entry['provider'], 'kind': entry['kind']})
    return result
