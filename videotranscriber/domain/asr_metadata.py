"""Safe ASR provenance; legacy values are normalized only while reading."""
PROVIDERS = frozenset({'dashscope', 'openai_compatible'})
KINDS = frozenset({'billing', 'credential', 'transient', 'invalid'})
SLOTS = ('asr_primary', 'asr_backup')
ENGINES = PROVIDERS | {'sensevoice', 'faster-whisper', 'subtitle', ''}


def validate_model(value):
    if not isinstance(value, str) or len(value) > 100 or any(not 32 <= ord(char) <= 126 for char in value):
        raise ValueError('模型名称仅支持最多 100 个可见 ASCII 字符')
    return value


def validate_engine(value, *, legacy=False):
    if legacy and value == 'siliconflow':
        value = 'openai_compatible'
    if not isinstance(value, str) or value not in ENGINES:
        raise ValueError('Invalid ASR engine')
    return value


def validate_fallbacks(value, *, legacy=False):
    if not isinstance(value, list) or len(value) > 2:
        raise ValueError('Invalid ASR fallbacks')
    result = []
    for index, entry in enumerate(value):
        if legacy and isinstance(entry, dict):
            entry = dict(entry)
            if 'slot' not in entry:
                entry['slot'] = SLOTS[index]
            if entry.get('provider') == 'siliconflow':
                entry['provider'] = 'openai_compatible'
        if (not isinstance(entry, dict) or set(entry) != {'slot', 'provider', 'kind'}
                or entry['slot'] not in SLOTS
                or not isinstance(entry['provider'], str) or entry['provider'] not in PROVIDERS
                or not isinstance(entry['kind'], str) or entry['kind'] not in KINDS
                or any(item['slot'] == entry['slot'] for item in result)):
            raise ValueError('Invalid ASR fallback')
        result.append(dict(entry))
    return result
