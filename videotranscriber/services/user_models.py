"""Owner-scoped model configuration and write-only API credentials."""
import logging
import re
from videotranscriber.domain.asr_metadata import validate_model
from videotranscriber.infrastructure import secrets
from videotranscriber.repositories import user_models as repository

logger = logging.getLogger(__name__)
SLOTS = ('asr_primary', 'asr_backup', 'ai')
_MODEL_ID = re.compile(r'[\x20-\x7e]{1,100}\Z')
_ASR_MODEL = re.compile(r'asr|whisper|transcri|sensevoice|paraformer|stt', re.IGNORECASE)
_AI_EXCLUDED = re.compile(r'embed|rerank|tts|whisper|asr|image|video|moderation', re.IGNORECASE)
_SILICONFLOW_BASE = 'https://api.siliconflow.cn/v1'


def _slot(slot):
    if slot not in SLOTS:
        raise ValueError('配置位置无效')


def _stored(user_id, slot):
    return next((item for item in repository.list_user_model_configs(user_id) if item['slot'] == slot), None)


def _key(item):
    key = secrets.decrypt(item['key_ciphertext'])
    if key is None:
        logger.warning('Model credential unavailable; re-entry required')
    return key


def _meta(item):
    return {**{field: item[field] for field in ('provider', 'base_url', 'model', 'key_hint')},
            'usable': bool(_key(item))}


def get_settings(user_id):
    result = dict.fromkeys(SLOTS)
    for item in repository.list_user_model_configs(user_id):
        result[item['slot']] = _meta(item)
    return result


def _draft(user_id, slot, payload, *, require_model=True):
    from videotranscriber.services.model_urls import validate_base_url
    _slot(slot)
    provider = payload.get('provider', '')
    if provider not in ('dashscope', 'openai_compatible') or (slot == 'ai' and provider != 'openai_compatible'):
        raise ValueError('服务商无效')
    model = validate_model(payload.get('model', '')).strip()
    if provider == 'dashscope':
        base_url = 'https://dashscope.aliyuncs.com'
        model = model or 'qwen-audio-3.0-asr-flash'
    else:
        base_url = validate_base_url(payload.get('base_url', '').strip())
        if not base_url or (require_model and not model):
            raise ValueError('请填写接口地址和模型' if require_model else '请填写接口地址')
    key = payload.get('key', '').strip()
    if len(key) > 512:
        raise ValueError('Key 不能超过 512 个字符')
    old = _stored(user_id, slot)
    if not key:
        if old and (old['provider'], old['base_url']) != (provider, base_url):
            # 否则拿到会话的人把地址改成自己的服务器再点测试，就能收到已保存的 Key。
            raise ValueError('更换服务商或接口地址后，请重新填写 Key')
        key = _key(old) if old else None
    if not key:
        raise ValueError('请重新填写 Key')
    return dict(provider=provider, base_url=base_url, model=model, key=key)


def save_config(user_id, slot, payload):
    config = _draft(user_id, slot, payload)
    key = config.pop('key')
    repository.save_user_model_config(user_id, slot, {**config, 'key_ciphertext': secrets.encrypt(key), 'key_hint': key[-4:]})
    _clear_alert(user_id, slot)
    return _meta(_stored(user_id, slot))


def delete_config(user_id, slot):
    _slot(slot)
    repository.delete_user_model_config(user_id, slot)
    _clear_alert(user_id, slot)


def _clear_alert(user_id, slot):
    if slot != 'ai':
        from videotranscriber.services import asr_notices
        asr_notices.clear_alert(user_id, slot)


def get_user_asr_configs(user_id):
    records = {item['slot']: item for item in repository.list_user_model_configs(user_id)}
    result = []
    for slot in SLOTS[:2]:
        item = records.get(slot)
        if item:
            key = _key(item)
            if key:
                result.append({**{field: item[field] for field in ('provider', 'base_url', 'model')}, 'slot': slot, 'key': key})
    return result


def get_user_ai_config(user_id):
    item = _stored(user_id, 'ai')
    key = _key(item) if item else None
    return {**{field: item[field] for field in ('base_url', 'model')}, 'key': key} if key else None


def test_config(user_id, slot, payload, ai_connectivity_test):
    from videotranscriber.integrations import dashscope_asr, openai_asr
    config = _draft(user_id, slot, payload)
    from videotranscriber.domain.asr_errors import CloudASRError, classify_error
    import urllib.error
    try:
        if slot == 'ai':
            ai_connectivity_test({field: config[field] for field in ('base_url', 'model', 'key')} | {'_settings_probe': '1'})
            return {}
        elif config['provider'] == 'dashscope':
            dashscope_asr.test_connection(config['key'], model=config['model'])
            return {}
        else:
            # 硅基流动不带 sub_type 的列表未必含语音模型，会误报「平台上没有这个模型」。
            sub_type = _siliconflow_sub_type(slot, config['base_url'])
            return openai_asr.test_connection(config['key'], base_url=config['base_url'], model=config['model'],
                                              **({'sub_type': sub_type} if sub_type else {}))
    except CloudASRError:
        raise
    except Exception as error:
        if getattr(error, 'kind', None) in {'billing', 'credential', 'transient', 'invalid'}:
            raise CloudASRError(config['provider'], error.kind, getattr(error, 'code', 'InvalidResponse')) from None
        cause = error.__cause__ or error
        if isinstance(cause, urllib.error.HTTPError):
            raise classify_error(config['provider'], cause.code) from None
        if isinstance(cause, (urllib.error.URLError, TimeoutError, OSError)):
            raise CloudASRError(config['provider'], 'transient', 'NetworkError') from None
        raise CloudASRError(config['provider'], 'invalid', 'InvalidResponse') from None


def _siliconflow_sub_type(slot, base_url):
    if base_url.rstrip('/') != _SILICONFLOW_BASE:
        return None
    return 'chat' if slot == 'ai' else 'speech-to-text'


def _clean_model_ids(values):
    return sorted({value for value in values if isinstance(value, str) and _MODEL_ID.fullmatch(value)})


def list_config_models(user_id, slot, payload):
    from videotranscriber.integrations import openai_asr
    config = _draft(user_id, slot, payload, require_model=False)
    if config['provider'] == 'dashscope':
        return {'models': ['qwen-audio-3.0-asr-flash'], 'filtered': True}

    base_url = config['base_url']
    sub_type = _siliconflow_sub_type(slot, base_url)
    models = _clean_model_ids(openai_asr.list_models(config['key'], base_url=base_url, sub_type=sub_type))
    if sub_type:
        return {'models': models[:1000], 'filtered': True}

    matching = [model for model in models if (_AI_EXCLUDED.search(model) is None if slot == 'ai' else _ASR_MODEL.search(model))]
    return {'models': (matching or models)[:1000], 'filtered': bool(matching)}
