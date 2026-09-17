"""Per-owner ordered ASR routing and source provenance contracts."""
from pathlib import Path
from unittest.mock import Mock

import pytest

from videotranscriber.domain.asr_errors import CloudASRError
from videotranscriber.integrations import bilibili
from videotranscriber.services import transcription as pipeline

SEGS = [{'start': 0.0, 'end': 2.0, 'text': '你好 Coding'}]
FALLBACKS = [{'slot': 'asr_primary', 'provider': 'dashscope', 'kind': 'billing'}]


def config(provider, slot='asr_primary', suffix=''):
    return dict(slot=slot, provider=provider, key='fake-'+provider+suffix,
                base_url='https://asr.example.com/v1', model='model-'+provider+suffix)


@pytest.fixture
def routing(monkeypatch, tmp_path):
    monkeypatch.setenv('SENSEVOICE_DIR', str(tmp_path))
    monkeypatch.setenv('TRANSCRIBE_ENGINE', 'sensevoice')
    (tmp_path / 'silero_vad.onnx').touch()
    configs = Mock(return_value=[config('dashscope'), config('openai_compatible', 'asr_backup')])
    monkeypatch.setattr(pipeline.user_models, 'get_user_asr_configs', configs)
    calls, adapters = [], {}
    for name, module in [('dashscope',pipeline.dashscope_asr),('openai_compatible',pipeline.openai_asr)]:
        def transcribe(*args, _name=name, **kwargs):
            calls.append(_name)
            kwargs['on_progress'](1.0)
            return SEGS
        adapters[name] = Mock(side_effect=transcribe)
        monkeypatch.setattr(module, 'transcribe', adapters[name])
    local = Mock(return_value=(SEGS, {'en': 20.0}))
    whisper = Mock(return_value=(SEGS, 'en'))
    monkeypatch.setattr(pipeline, '_transcribe_sensevoice', local)
    monkeypatch.setattr(pipeline, '_transcribe_whisper', whisper)
    success, failure = Mock(), Mock()
    monkeypatch.setattr(pipeline.asr_notices, 'record_success', success)
    monkeypatch.setattr(pipeline.asr_notices, 'record_failure', failure)
    monkeypatch.setattr(pipeline.urllib.request.OpenerDirector, 'open', Mock(side_effect=AssertionError('network prohibited')))
    return adapters, calls, local, whisper, success, failure, configs


@pytest.mark.parametrize('order', [('dashscope', 'openai_compatible'), ('openai_compatible', 'dashscope')])
def test_cloud_priority_and_whole_file_provider_fallback(routing, order):
    adapters, calls, local, whisper, success, failure, configs = routing
    configs.return_value = [config(order[0]),config(order[1],'asr_backup')]
    def fail(*args, **kwargs):
        calls.append(order[0])
        kwargs['on_progress'](0.5)
        raise CloudASRError(order[0], 'billing', '402')
    adapters[order[0]].side_effect = fail
    result = pipeline.transcribe_media(Path('audio.wav'), 'en', owner_id='owner-a')
    assert result == (SEGS, 'en', [], order[1], [{'slot':'asr_primary','provider':order[0],'kind':'billing'}], 'model-'+order[1])
    assert calls == list(order)
    assert adapters[order[1]].call_args.args[:2] == (Path('audio.wav'), 'fake-'+order[1])
    assert adapters[order[1]].call_args.kwargs['model'] == 'model-'+order[1]
    if order[1]=='openai_compatible':
        assert adapters[order[1]].call_args.kwargs['base_url']=='https://asr.example.com/v1'
    configs.assert_called_once_with('owner-a')
    success.assert_called_once_with('owner-a','asr_backup')
    failure.assert_called_once_with('owner-a','asr_primary',order[0],'billing','402')
    local.assert_not_called()
    whisper.assert_not_called()


def test_first_success_stops_routing(routing):
    adapters, calls, local, whisper, success, failure, configs = routing
    result = pipeline.transcribe_media(Path('audio.wav'), 'auto',owner_id='owner-a')
    assert (result.engine,result.fallbacks,result.model)==('dashscope',[],'model-dashscope')
    assert calls == ['dashscope']
    adapters['openai_compatible'].assert_not_called()
    success.assert_called_once_with('owner-a','asr_primary')
    failure.assert_not_called()
    local.assert_not_called()
    whisper.assert_not_called()


def test_missing_primary_uses_backup_without_failure(routing):
    adapters,calls,local,whisper,success,failure,configs=routing
    configs.return_value=[config('openai_compatible','asr_backup')]
    result=pipeline.transcribe_media(Path('audio.wav'),'auto',owner_id='owner-a')
    assert result.engine=='openai_compatible' and result.fallbacks==[]
    assert calls==['openai_compatible']
    failure.assert_not_called()
    success.assert_called_once_with('owner-a','asr_backup')


def test_two_slots_may_use_same_provider(routing):
    adapters,calls,local,whisper,success,failure,configs=routing
    configs.return_value=[config('dashscope'),config('dashscope','asr_backup','-backup')]
    adapters['dashscope'].side_effect=[CloudASRError('dashscope','billing','Arrearage'),SEGS]
    result=pipeline.transcribe_media(Path('audio.wav'),'zh',owner_id='owner-a')
    assert result.model=='model-dashscope-backup' and result.fallbacks==FALLBACKS
    assert [call.args[1] for call in adapters['dashscope'].call_args_list]==['fake-dashscope','fake-dashscope-backup']
    success.assert_called_once_with('owner-a','asr_backup')


@pytest.mark.parametrize('language',['auto','zh','yue','en','ja'])
@pytest.mark.parametrize('configured',[False,True])
def test_sensevoice_never_routes_to_whisper(routing, language, configured):
    adapters,calls,local,whisper,success,failure,configs=routing
    if not configured: configs.return_value=[]
    else:
        for provider, adapter in adapters.items():
            adapter.side_effect=CloudASRError(provider,'transient','503')
    result=pipeline.transcribe_media(Path('audio.wav'),language,owner_id='owner-a')
    expected=[{'slot':slot,'provider':provider,'kind':'transient'} for slot,provider in
              [('asr_primary','dashscope'),('asr_backup','openai_compatible')]] if configured else []
    assert result==(SEGS,'en' if language=='auto' else language,[],'sensevoice',expected,'')
    local.assert_called_once_with(Path('audio.wav'),None,None)
    whisper.assert_not_called()
    assert failure.call_count==(2 if configured else 0)
    success.assert_not_called()


def test_owner_isolation_and_legacy_environment_has_no_effect(routing,monkeypatch):
    adapters,calls,local,whisper,success,failure,configs=routing
    monkeypatch.setenv('ASR_CLOUD','dashscope')
    monkeypatch.setenv('DASHSCOPE_API_KEY','legacy-not-for-user')
    configs.side_effect=lambda owner:[config('dashscope')] if owner=='owner-a' else []
    a=pipeline.transcribe_media(Path('audio.wav'),'en',owner_id='owner-a')
    b=pipeline.transcribe_media(Path('audio.wav'),'en',owner_id='owner-b')
    anonymous=pipeline.transcribe_media(Path('audio.wav'),'en')
    assert (a.engine,b.engine,anonymous.engine)==('dashscope','sensevoice','sensevoice')
    assert [call.args[0] for call in configs.call_args_list]==['owner-a','owner-b']
    assert adapters['dashscope'].call_count==1 and local.call_count==2


def test_other_local_engine_is_preserved(routing,monkeypatch):
    adapters,calls,local,whisper,success,failure,configs=routing
    monkeypatch.setenv('TRANSCRIBE_ENGINE','faster-whisper')
    configs.return_value=[]
    assert pipeline.transcribe_media(Path('audio.wav'),'en',owner_id='owner-a')==(SEGS,'en',[],'faster-whisper',[],'')
    local.assert_not_called()
    whisper.assert_called_once()


@pytest.mark.parametrize('provider',['dashscope','openai_compatible'])
def test_lease_loss_stops_chain_and_is_not_a_provider_failure(routing,provider):
    adapters,calls,local,whisper,success,failure,configs=routing
    if provider=='openai_compatible':
        adapters['dashscope'].side_effect=CloudASRError('dashscope','billing','Arrearage')
    adapters[provider].side_effect=pipeline.ClaimLost('lease lost')
    with pytest.raises(pipeline.ClaimLost):
        pipeline.transcribe_media(Path('audio.wav'),'auto',owner_id='owner-a')
    success.assert_not_called()
    assert failure.call_count==(1 if provider=='openai_compatible' else 0)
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
    monkeypatch.setattr(pipeline, 'transcribe_media', Mock(return_value=(SEGS, 'zh', [], 'openai_compatible', FALLBACKS, 'chosen-model')))
    monkeypatch.setattr(bilibili, 'resolve', lambda *args: dict(aid=1, cid=2, title='title', duration=2.0))
    monkeypatch.setattr(bilibili, 'download_audio', lambda *args: media)
    monkeypatch.setattr(bilibili, 'fetch_subtitle_segments', lambda *args, **kwargs: (SEGS, 'ai') if source == 'bilibili_subtitle' else None)
    pipeline.process_task('test', 'worker')
    subtitle = source in {'imported', 'bilibili_subtitle'}
    provenance = [update for update in updates if 'asr_engine' in update]
    assert len(provenance) == 1
    assert provenance[0]['asr_engine'] == ('subtitle' if subtitle else 'openai_compatible')
    assert provenance[0]['asr_fallbacks'] == ([] if subtitle else FALLBACKS)
    assert provenance[0]['asr_model'] == ('' if subtitle else 'chosen-model')
    if subtitle:
        pipeline.transcribe_media.assert_not_called()
    else:
        assert pipeline.transcribe_media.call_args.kwargs['owner_id'] == 'owner'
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
