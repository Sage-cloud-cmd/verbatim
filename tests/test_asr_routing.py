"""Ordered cloud routing, local-only SenseVoice fallback, and source provenance."""
from pathlib import Path
from unittest.mock import Mock

import pytest

from videotranscriber.domain.asr_errors import CloudASRError
from videotranscriber.integrations import bilibili
from videotranscriber.services import transcription as pipeline

SEGS = [{'start': 0.0, 'end': 2.0, 'text': '你好 Coding'}]
FALLBACKS = [{'provider': 'dashscope', 'kind': 'billing'}]


@pytest.fixture
def routing(monkeypatch, tmp_path):
    monkeypatch.setenv('ASR_CLOUD', 'dashscope,siliconflow')
    monkeypatch.setenv('DASHSCOPE_API_KEY', 'fake-dashscope')
    monkeypatch.setenv('SILICONFLOW_API_KEY', 'fake-siliconflow')
    monkeypatch.setenv('SENSEVOICE_DIR', str(tmp_path))
    monkeypatch.setenv('TRANSCRIBE_ENGINE', 'sensevoice')
    (tmp_path / 'silero_vad.onnx').touch()
    calls = []
    adapters = {}
    for name in ('dashscope', 'siliconflow'):
        def transcribe(*args, _name=name, **kwargs):
            calls.append(_name)
            kwargs['on_progress'](1.0)
            return SEGS
        adapters[name] = Mock(side_effect=transcribe)
        monkeypatch.setattr(getattr(pipeline, f'{name}_asr'), 'transcribe', adapters[name])
    local = Mock(return_value=(SEGS, {'en': 20.0}))
    whisper = Mock(return_value=(SEGS, 'en'))
    monkeypatch.setattr(pipeline, '_transcribe_sensevoice', local)
    monkeypatch.setattr(pipeline, '_transcribe_whisper', whisper)
    success, failure = Mock(), Mock()
    monkeypatch.setattr(pipeline.asr_notices, 'record_success', success)
    monkeypatch.setattr(pipeline.asr_notices, 'record_failure', failure)
    monkeypatch.setattr(pipeline.urllib.request.OpenerDirector, 'open', Mock(side_effect=AssertionError('network prohibited')))
    return adapters, calls, local, whisper, success, failure


@pytest.mark.parametrize('order', [('dashscope', 'siliconflow'), ('siliconflow', 'dashscope')])
def test_cloud_priority_and_whole_file_provider_fallback(routing, monkeypatch, order):
    adapters, calls, local, whisper, success, failure = routing
    monkeypatch.setenv('ASR_CLOUD', ','.join(order))
    def fail(path, key, *, vad_model, on_progress):
        calls.append(order[0])
        on_progress(0.5)
        raise CloudASRError(order[0], 'billing', 'Arrearage' if order[0] == 'dashscope' else '402')
    adapters[order[0]].side_effect = fail
    result = pipeline.transcribe_media(Path('audio.wav'), 'en')
    assert result == (SEGS, 'en', [], order[1], [{'provider': order[0], 'kind': 'billing'}])
    assert calls == list(order)
    assert adapters[order[1]].call_args.args[:2] == (Path('audio.wav'), f'fake-{order[1]}')
    success.assert_called_once_with(order[1])
    failure.assert_called_once_with(order[0], 'billing', 'Arrearage' if order[0] == 'dashscope' else '402')
    local.assert_not_called()
    whisper.assert_not_called()


def test_first_success_stops_routing(routing):
    adapters, calls, local, whisper, success, failure = routing
    result = pipeline.transcribe_media(Path('audio.wav'), 'auto')
    assert result.engine == 'dashscope' and result.fallbacks == []
    assert calls == ['dashscope']
    adapters['siliconflow'].assert_not_called()
    success.assert_called_once_with('dashscope')
    failure.assert_not_called()
    local.assert_not_called()
    whisper.assert_not_called()


def test_unconfigured_key_is_not_a_failure(routing, monkeypatch):
    adapters, calls, local, whisper, success, failure = routing
    monkeypatch.setenv('DASHSCOPE_API_KEY', ' ')
    result = pipeline.transcribe_media(Path('audio.wav'), 'auto')
    assert result.engine == 'siliconflow' and result.fallbacks == []
    assert calls == ['siliconflow']
    adapters['dashscope'].assert_not_called()
    failure.assert_not_called()
    success.assert_called_once_with('siliconflow')


@pytest.mark.parametrize('language', ['auto', 'zh', 'yue', 'en', 'ja'])
@pytest.mark.parametrize('missing_keys', [False, True])
def test_configured_cloud_never_routes_sensevoice_to_whisper(routing, monkeypatch, language, missing_keys, caplog):
    adapters, calls, local, whisper, success, failure = routing
    monkeypatch.setattr(pipeline._logger, 'propagate', True)
    # This setting is irrelevant after enabling cloud routing, even if it is invalid.
    monkeypatch.setenv('SENSEVOICE_LATIN_LIMIT', 'invalid')
    if missing_keys:
        monkeypatch.delenv('DASHSCOPE_API_KEY')
        monkeypatch.delenv('SILICONFLOW_API_KEY')
    else:
        adapters['dashscope'].side_effect = CloudASRError('dashscope', 'credential', '401')
        adapters['siliconflow'].side_effect = CloudASRError('siliconflow', 'transient', '503')
    result = pipeline.transcribe_media(Path('audio.wav'), language)
    assert result == (SEGS, 'en' if language == 'auto' else language, [], 'sensevoice', [] if missing_keys else [
        {'provider': 'dashscope', 'kind': 'credential'}, {'provider': 'siliconflow', 'kind': 'transient'}])
    local.assert_called_once_with(Path('audio.wav'), None, None)
    whisper.assert_not_called()
    assert 'gates=cloud_configured' in caplog.text
    assert failure.call_count == (0 if missing_keys else 2)
    success.assert_not_called()


def test_cloud_disabled_keeps_existing_latin_fallback(routing, monkeypatch):
    adapters, calls, local, whisper, success, failure = routing
    monkeypatch.setenv('ASR_CLOUD', '')
    monkeypatch.setenv('SENSEVOICE_LATIN_LIMIT', '0.08')
    result = pipeline.transcribe_media(Path('audio.wav'), 'auto')
    assert result == (SEGS, 'en', SEGS, 'faster-whisper', [])
    local.assert_called_once()
    whisper.assert_called_once()
    assert calls == []


def test_other_local_engine_is_preserved(routing, monkeypatch):
    adapters, calls, local, whisper, success, failure = routing
    monkeypatch.setenv('TRANSCRIBE_ENGINE', 'faster-whisper')
    for provider, adapter in adapters.items():
        adapter.side_effect = CloudASRError(provider, 'invalid', 'InvalidResponse')
    result = pipeline.transcribe_media(Path('audio.wav'), 'en')
    assert result == (SEGS, 'en', [], 'faster-whisper', [
        {'provider': 'dashscope', 'kind': 'invalid'}, {'provider': 'siliconflow', 'kind': 'invalid'}])
    local.assert_not_called()
    whisper.assert_called_once()


@pytest.mark.parametrize('config', [' ', ',dashscope', 'dashscope,', 'dashscope,,siliconflow',
                                    'dashscope, dashscope', ' dashscope', 'dashscope,siliconflow ', 'dashscope,dashscope', 'siliconflow,siliconflow',
                                    'openai', 'DASHSCOPE', 'dashscope;siliconflow'])
def test_cloud_order_configuration_rejects_other_spellings(routing, monkeypatch, config):
    monkeypatch.setenv('ASR_CLOUD', config)
    with pytest.raises(pipeline.PipelineError, match='ASR_CLOUD'):
        pipeline.transcribe_media(Path('audio.wav'), 'auto')
    assert routing[1] == []
    routing[2].assert_not_called()


@pytest.mark.parametrize('provider', ['dashscope', 'siliconflow'])
def test_lease_loss_stops_chain_and_is_not_a_provider_failure(routing, provider):
    adapters, calls, local, whisper, success, failure = routing
    if provider == 'siliconflow':
        adapters['dashscope'].side_effect = CloudASRError('dashscope', 'billing', 'Arrearage')
    adapters[provider].side_effect = pipeline.ClaimLost('lease lost')
    with pytest.raises(pipeline.ClaimLost):
        pipeline.transcribe_media(Path('audio.wav'), 'auto')
    success.assert_not_called()
    assert failure.call_count == (1 if provider == 'siliconflow' else 0)
    local.assert_not_called()
    whisper.assert_not_called()


@pytest.mark.parametrize('source', ['upload', 'url', 'douyin', 'bilibili_audio', 'imported', 'bilibili_subtitle'])
def test_each_pipeline_source_records_safe_provenance(monkeypatch, tmp_path, source):
    media = tmp_path / 'test.m4a'
    media.write_bytes(b'fake audio')
    task = dict(id='test', owner_id='owner', source_type='bilibili' if source.startswith('bilibili') else source,
                media_path=str(media), source='https://example.invalid', language='auto', title='title',
                status='processing', worker_id='worker', segments=SEGS if source == 'imported' else [])
    updates, finishes = [], []
    finalize = Mock()
    monkeypatch.setattr(pipeline, '_claim_update', lambda *args, **kwargs: updates.append(kwargs))
    monkeypatch.setattr(pipeline, 'update_claim', lambda *args, **kwargs: True)
    monkeypatch.setattr(pipeline, 'get_task', lambda *args: task)
    monkeypatch.setattr(pipeline, 'finish_claim', lambda *args: finishes.append(args))
    monkeypatch.setattr(pipeline, '_finalize_task', finalize)
    monkeypatch.setattr(pipeline, 'UPLOAD_DIR', tmp_path)
    monkeypatch.setattr(pipeline, 'probe_media', lambda *args: 2.0)
    monkeypatch.setattr(pipeline, 'download_public_media', lambda *args: media)
    monkeypatch.setattr(pipeline, 'transcribe_media', Mock(return_value=(SEGS, 'zh', [], 'siliconflow', FALLBACKS)))
    monkeypatch.setattr(bilibili, 'resolve', lambda *args: dict(aid=1, cid=2, title='title', duration=2.0))
    monkeypatch.setattr(bilibili, 'download_audio', lambda *args: media)
    monkeypatch.setattr(bilibili, 'fetch_subtitle_segments', lambda *args, **kwargs: (SEGS, 'ai') if source == 'bilibili_subtitle' else None)
    pipeline.process_task('test', 'worker')
    subtitle = source in {'imported', 'bilibili_subtitle'}
    provenance = [update for update in updates if 'asr_engine' in update]
    assert len(provenance) == 1
    assert provenance[0]['asr_engine'] == ('subtitle' if subtitle else 'siliconflow')
    assert provenance[0]['asr_fallbacks'] == ([] if subtitle else FALLBACKS)
    if source == 'bilibili_subtitle':
        assert provenance[0]['subtitle_origin'] == 'ai'
    assert finishes == [('test', 'worker', 'success')]
    assert finalize.call_args.args[3] == SEGS
    if source in {'douyin', 'bilibili_audio'}:
        assert not media.exists()
    else:
        assert media.exists()


@pytest.mark.parametrize('lan,ai_type,origin', [('zh-CN', 0, 'manual'), ('ai-zh', 0, 'ai'), ('en', 1, 'ai')])
def test_bilibili_server_subtitles_retain_actual_origin(monkeypatch, lan, ai_type, origin):
    import io
    import json
    monkeypatch.setattr(bilibili, '_api', lambda *args: {'code': 0, 'data': {'subtitle': {'subtitles': [
        {'lan': lan, 'ai_type': ai_type, 'subtitle_url': 'https://example.invalid/subtitle'}]}}})
    monkeypatch.setattr(bilibili, '_guest_buvid', lambda: '')
    monkeypatch.setattr(bilibili, '_request', lambda *args, **kwargs: io.BytesIO(json.dumps({
        'body': [{'from': 0, 'to': 2, 'content': 'subtitle'}]}).encode()))
    segments, actual = bilibili.fetch_subtitle_segments(1, 2, with_origin=True)
    assert actual == origin
    assert segments == [{'start': 0.0, 'end': 2.0, 'text': 'subtitle'}]
