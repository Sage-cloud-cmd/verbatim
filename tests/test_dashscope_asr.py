"""Cloud ASR contracts; every network boundary is mocked."""
import io
import json
import logging
import sys
import threading
import urllib.error
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest

from videotranscriber.integrations import dashscope_asr as cloud
from videotranscriber.services import transcription as pipeline

KEY = 'fake-cloud-key-not-a-credential'
TEXT = 'private-recognized-content'
HOST = 'https://test-bucket.oss-cn-beijing.aliyuncs.com'
SIGNED = HOST + '/private?signature=fake-signature'
POLICY = {'policy': 'fake-policy', 'signature': 'fake-signature', 'upload_dir': 'private-upload-dir',
          'upload_host': HOST, 'oss_access_key_id': 'fake-access-id',
          'x_oss_object_acl': 'private', 'x_oss_forbid_overwrite': 'true'}


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    monkeypatch.setattr(cloud.urllib.request.OpenerDirector, 'open',
                        Mock(side_effect=AssertionError('Unexpected network request')))


def word(text='Hello', start=0, end=1000, punctuation='.'):
    return dict(text=text, begin_time=start, end_time=end, punctuation=punctuation)


def payload(words=None, text='Hello.'):
    return {'output': {'text': text, 'sentence': {'words': [word()] if words is None else words},
                       'output': {'text': 'ignore this duplicate'}}}


def chunks(*spans):
    return [(int(start * 16000), int(end * 16000)) for start, end in spans]


def test_chunking_preserves_all_speech_and_discards_between_chunk_silence():
    speech = chunks((3, 23), (270, 283), (284, 304), (560, 580), (900, 920))
    merged = cloud._merge_speech(speech)
    assert merged == chunks((3, 283), (284, 304), (560, 580), (900, 920))
    assert all(end - begin <= 280 * 16000 for begin, end in merged)
    assert [span for group in merged for span in speech if group[0] <= span[0] < span[1] <= group[1]] == speech


def test_pcm_vad_and_memory_encoding(monkeypatch, tmp_path):
    pcm = b'\x00\x40' * 160000
    configs, accepted, calls = [], [], []

    class Vad:
        def __init__(self, config, **kwargs):
            configs.append((config, kwargs))
            self.queue = []

        def accept_waveform(self, samples):
            accepted.extend(samples)

        def flush(self):
            self.queue = [NS(start=16000, samples=[0] * 32000), NS(start=80000, samples=[0] * 32000)]

        def empty(self):
            return not self.queue

        @property
        def front(self):
            return self.queue[0]

        def pop(self):
            self.queue.pop(0)

    monkeypatch.setitem(sys.modules, 'sherpa_onnx', NS(
        VadModelConfig=lambda: NS(silero_vad=NS()), VoiceActivityDetector=Vad))

    def run(command, **kwargs):
        calls.append((command, kwargs))
        return NS(stdout=pcm if '-i' in command and command[command.index('-i') + 1] != 'pipe:0' else b'mp3-audio')

    monkeypatch.setattr(cloud.subprocess, 'run', run)
    uploaded = []
    monkeypatch.setattr(cloud, '_upload', lambda audio, key, model: uploaded.append((audio, key)) or 'oss://fake')
    monkeypatch.setattr(cloud, '_request', lambda req: json.dumps(payload()).encode())
    segments = cloud.transcribe(tmp_path / 'private-title.wav', KEY, vad_model=tmp_path / 'vad.onnx')
    config, kwargs = configs[0]
    assert (config.sample_rate, config.silero_vad.threshold, config.silero_vad.min_silence_duration,
            config.silero_vad.max_speech_duration, config.silero_vad.model, kwargs) == (
                16000, 0.5, 0.25, 20.0, str(tmp_path / 'vad.onnx'), {'buffer_size_in_seconds': 180})
    assert len(accepted) == 160000 and min(accepted) == max(accepted) == 0.5
    assert calls[0][0][-7:] == ['-f', 's16le', '-ac', '1', '-ar', '16000', '-']
    assert calls[1][1]['input'] == pcm[32000:224000]
    assert calls[1][0][-9:] == ['-f', 'mp3', '-ac', '1', '-ar', '16000', '-b:a', '48k', 'pipe:1']
    assert uploaded == [(b'mp3-audio', KEY)]
    assert segments == [{'start': 1.0, 'end': 2.0, 'text': 'Hello.'}]
    assert list(tmp_path.iterdir()) == []


def test_concurrent_chunks_reassemble_in_source_order_and_report_completion(monkeypatch):
    spans = chunks(*[(i * 300, i * 300 + 10) for i in range(8)])
    monkeypatch.setattr(cloud, '_prepare', lambda *a: (b'', spans))
    first_wave = threading.Barrier(4)
    lock = threading.Lock()
    state = NS(active=0, peak=0)
    release_first = threading.Event()

    def recognize(pcm, begin, end, key, model):
        index = begin // (300 * 16000)
        with lock:
            state.active += 1
            state.peak = max(state.peak, state.active)
        # Keep calls in flight long enough to observe an accidentally enlarged pool.
        threading.Event().wait(0.05)
        if index < 4:
            first_wave.wait(timeout=5)
            if index == 0:
                assert release_first.wait(5)
        with lock:
            state.active -= 1
        return cloud._words(payload([word(f' Chunk{index}')]), begin / 16000, 10)

    monkeypatch.setattr(cloud, '_transcribe_chunk', recognize)
    progress, callback_threads = [], []

    def report(value):
        progress.append(value)
        callback_threads.append(threading.get_ident())
        release_first.set()

    segments = cloud.transcribe(Path('fake.wav'), KEY, vad_model=Path('vad'), on_progress=report)
    assert segments == [{'start': float(i * 300), 'end': float(i * 300 + 1), 'text': f'Chunk{i}.'} for i in range(8)]
    assert state.peak == 4
    assert progress == [i / 8 for i in range(1, 9)]
    assert callback_threads == [threading.get_ident()] * 8


def test_sentence_contract_filename_spaces_and_empty_spans():
    raw = [word(' ', 0, 0, ''), word('AppState', 0, 100, '.'), word('swift', 100, 300, ''),
           word(' Code', 300, 500, '.'), word(' ', 500, 500, ''), word(' Next', 500, 700, '!'),
           word(' tail ', 700, 900, ''), word(' ', 900, 1000, '')]
    result = cloud._sentences(cloud._words(payload(raw), 300, 2))
    assert result == [{'start': 300.0, 'end': 300.5, 'text': 'AppState.swift Code.'},
                      {'start': 300.5, 'end': 300.7, 'text': 'Next!'},
                      {'start': 300.7, 'end': 301.0, 'text': 'tail'}]
    assert all(type(s['start']) is float and type(s['end']) is float and s['end'] > s['start'] for s in result)
    assert cloud._sentences(cloud._words(payload([word(' ', 0, 100, '')], text=''), 0, 1)) == []
    with pytest.raises(cloud.DashScopeError):
        cloud._sentences(cloud._words(payload([word(end=0)]), 0, 1))


@pytest.mark.parametrize('bad', [
    {}, {'output': {'text': TEXT}}, payload([], TEXT),
    payload([word(start=float('nan'))]), payload([word(end=float('inf'))]),
    payload([word(start=-1)]), payload([word(start=2000, end=1000)]),
    payload([word(end=11000)]), payload([word(), word(start=500, end=1500)]),
    payload([word(start='0')]), payload([word(start=True)]),
    payload([word(text=None)]), payload([word(punctuation=None)]),
    payload([{'text': TEXT, 'begin_time': 0, 'end_time': 1000}]),
    {'output': {'text': 4, 'sentence': {'words': [word()]}}},
    {'output': {'text': TEXT, 'sentence': {'words': {}}}},
])
def test_bad_response_is_a_safe_cloud_error(monkeypatch, bad):
    monkeypatch.setattr(cloud, '_prepare', lambda *a: (b'', chunks((0, 10))))
    monkeypatch.setattr(cloud.subprocess, 'run', lambda *a, **kw: NS(stdout=b'mp3'))
    monkeypatch.setattr(cloud, '_upload', lambda *a: 'oss://fake')
    monkeypatch.setattr(cloud, '_request', lambda *a: json.dumps(bad).encode())
    with pytest.raises(cloud.DashScopeError) as caught:
        cloud.transcribe(Path('fake.wav'), KEY, vad_model=Path('vad'))
    assert all(secret not in str(caught.value) for secret in (KEY, TEXT, 'oss://', SIGNED))


def test_empty_word_duration_boundary():
    assert cloud._words(payload([], ''), 0, 5) == []
    with pytest.raises(cloud.DashScopeError):
        cloud._words(payload([], ''), 0, 5.001)


@pytest.mark.parametrize('host', ['http://bucket.aliyuncs.com', 'https://evil.example',
                                  'https://aliyuncs.com', 'https://bucket.aliyuncs.com.evil.example',
                                  'https://bucket.aliyuncs.com@evil.example',
                                  'https://user@bucket.aliyuncs.com', 'https://bucket.aliyuncs.com:8080'])
def test_invalid_upload_host_never_receives_audio(monkeypatch, host):
    calls = []

    def request(req):
        calls.append(req)
        return json.dumps({'data': dict(POLICY, upload_host=host)}).encode()

    monkeypatch.setattr(cloud, '_request', request)
    with pytest.raises(cloud.DashScopeError):
        cloud._safe_call(cloud._upload, b'audio', KEY)
    assert len(calls) == 1


def test_policy_upload_and_model_request_contract(monkeypatch):
    calls = []
    responses = [json.dumps({'data': POLICY}).encode(), b'', json.dumps(payload()).encode()]

    def request(req):
        calls.append(req)
        return responses[len(calls) - 1]

    monkeypatch.setattr(cloud, '_request', request)
    monkeypatch.setattr(cloud.subprocess, 'run', lambda *a, **kw: NS(stdout=b'mp3-content'))
    result = cloud._transcribe_chunk(b'pcm', 16000, 176000, KEY)
    policy, upload, generation = calls
    assert policy.full_url == 'https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model=qwen-audio-3.0-asr-flash'
    assert policy.get_header('Authorization') == f'Bearer {KEY}'
    assert upload.full_url == HOST and upload.get_header('Authorization') is None
    # Parse actual multipart bytes, including the final file part.
    from email.parser import BytesParser
    from email.policy import default
    message = BytesParser(policy=default).parsebytes(
        ('Content-Type: ' + upload.get_header('Content-type') + '\r\n\r\n').encode() + upload.data)
    parts = list(message.iter_parts())
    fields = {p.get_param('name', header='content-disposition'): p.get_payload(decode=True).decode() for p in parts[:-1]}
    key = fields.pop('key')
    assert fields == {'OSSAccessKeyId': POLICY['oss_access_key_id'], 'Signature': POLICY['signature'],
                      'policy': POLICY['policy'], 'x-oss-object-acl': 'private',
                      'x-oss-forbid-overwrite': 'true', 'success_action_status': '200'}
    assert key.startswith(POLICY['upload_dir'] + '/') and key.endswith('.mp3')
    assert parts[-1].get_param('name', header='content-disposition') == 'file'
    assert parts[-1].get_payload(decode=True) == b'mp3-content'
    assert generation.full_url == 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
    assert dict(generation.header_items()) == {
        'Authorization': f'Bearer {KEY}', 'Content-type': 'application/json',
        'X-dashscope-sse': 'disable', 'X-dashscope-ossresourceresolve': 'enable'}
    assert json.loads(generation.data) == {
        'model': 'qwen-audio-3.0-asr-flash',
        'input': {'messages': [{'role': 'user', 'content': [{'type': 'input_audio', 'input_audio': {'data': 'oss://' + key}}]}]},
        'parameters': {'format': 'mp3', 'sample_rate': '16000'}}
    assert result[0]['start'] == 1.0


@pytest.mark.parametrize('failure', [429, 500, 503, 'network'])
def test_retry_count_backoff_timeout_and_success(monkeypatch, failure):
    waits, timeouts = [], []

    def open_request(req, timeout):
        timeouts.append(timeout)
        if len(timeouts) < 3:
            if failure == 'network':
                raise urllib.error.URLError(SIGNED)
            raise urllib.error.HTTPError(SIGNED, failure, TEXT, {}, io.BytesIO())
        response = io.BytesIO(b'ok')
        response.status = 200
        return response

    monkeypatch.setattr(cloud.urllib.request.OpenerDirector, 'open', lambda self, req, timeout: open_request(req, timeout))
    monkeypatch.setattr(cloud.time, 'sleep', waits.append)
    assert cloud._request(cloud.urllib.request.Request(HOST)) == b'ok'
    assert waits == [2, 4] and timeouts == [60, 60, 60]


@pytest.mark.parametrize('status,retries', [(401, 0), (402, 0), (201, 0), (302, 0), (429, 2), (503, 2)])
def test_non_200_and_exhausted_retries_are_safe(monkeypatch, status, retries):
    response = io.BytesIO(b'unexpected success status')
    response.status = status
    open_request = (Mock(return_value=response) if 200 <= status < 300 else
                    Mock(side_effect=urllib.error.HTTPError(SIGNED, status, TEXT, {}, io.BytesIO())))
    monkeypatch.setattr(cloud.urllib.request.OpenerDirector, 'open', open_request)
    sleep = Mock()
    monkeypatch.setattr(cloud.time, 'sleep', sleep)
    with pytest.raises(cloud.DashScopeError, match=f'^HTTP {status}$'):
        cloud._request(cloud.urllib.request.Request(HOST))
    assert open_request.call_count == retries + 1 and sleep.call_count == retries


@pytest.mark.parametrize('during_read', [False, True])
def test_network_failure_including_response_read_retries_then_fails_safely(monkeypatch, during_read):
    class BrokenResponse(io.BytesIO):
        status = 200

        def read(self, *args):
            raise OSError(SIGNED + KEY)

        read1 = read

    open_request = Mock(return_value=BrokenResponse()) if during_read else Mock(side_effect=OSError(SIGNED + KEY))
    if during_read:
        open_request.side_effect = lambda *a, **kw: BrokenResponse()
    monkeypatch.setattr(cloud.urllib.request.OpenerDirector, 'open', open_request)
    waits = []
    monkeypatch.setattr(cloud.time, 'sleep', waits.append)
    with pytest.raises(cloud.DashScopeError, match='^NetworkError$'):
        cloud._request(cloud.urllib.request.Request(HOST))
    assert open_request.call_count == 3 and waits == [2, 4]


@pytest.mark.parametrize('field', list(POLICY))
@pytest.mark.parametrize('value', [None, ''])
def test_missing_or_empty_upload_policy_fields_fail_before_upload(monkeypatch, field, value):
    data = dict(POLICY)
    if value is None:
        del data[field]
    else:
        data[field] = value
    request = Mock(return_value=json.dumps({'data': data}).encode())
    monkeypatch.setattr(cloud, '_request', request)
    with pytest.raises(cloud.DashScopeError):
        cloud._safe_call(cloud._upload, b'audio', KEY)
    request.assert_called_once()


def test_upload_policy_must_keep_audio_private(monkeypatch):
    request = Mock(return_value=json.dumps({'data': dict(POLICY, x_oss_object_acl='public-read')}).encode())
    monkeypatch.setattr(cloud, '_request', request)
    with pytest.raises(cloud.DashScopeError):
        cloud._safe_call(cloud._upload, b'audio', KEY)
    request.assert_called_once()


def test_redirect_does_not_create_a_followup_request():
    req = cloud.urllib.request.Request(HOST, headers={'Authorization': KEY})
    opener = cloud.urllib.request.build_opener(cloud._NoRedirect)
    with pytest.raises(urllib.error.HTTPError):
        opener.error('http', req, io.BytesIO(), 302, 'Found', {'location': 'https://evil.example'})


@pytest.fixture
def route(monkeypatch, tmp_path, caplog):
    monkeypatch.setattr(pipeline.user_models, 'get_user_asr_configs', Mock(return_value=[dict(
        slot='asr_primary', provider='dashscope', key=KEY, model='chosen-model', base_url='')]))
    monkeypatch.setenv('SENSEVOICE_DIR', str(tmp_path))
    monkeypatch.setenv('TRANSCRIBE_ENGINE', 'faster-whisper')
    (tmp_path / 'silero_vad.onnx').touch()
    monkeypatch.setattr(pipeline._logger, 'propagate', True)
    caplog.set_level(logging.INFO, logger=pipeline.__name__)
    local = Mock(return_value=([{'start': 0.0, 'end': 2.0, 'text': 'local'}], 'en'))
    monkeypatch.setattr(pipeline, '_transcribe_whisper', local)
    monkeypatch.setattr(pipeline.asr_notices, 'record_failure', Mock())
    monkeypatch.setattr(pipeline.asr_notices, 'record_success', Mock())
    return local


@pytest.mark.parametrize('setting', ['unconfigured', 'no-vad'])
def test_disabled_cloud_preserves_local_route(monkeypatch, route, setting, tmp_path):
    if setting == 'unconfigured':
        pipeline.user_models.get_user_asr_configs.return_value = []
    else:
        (tmp_path / 'silero_vad.onnx').unlink()
    recognize = Mock(side_effect=AssertionError('cloud must be disabled'))
    monkeypatch.setattr(cloud, 'transcribe', recognize)
    # 缺 VAD 模型时不能悄悄跳过用户配置：记进转录记录，本人能在铃铛里看到。
    skipped = [] if setting == 'unconfigured' else [
        {'slot': c['slot'], 'provider': c['provider'], 'kind': 'invalid'}
        for c in pipeline.user_models.get_user_asr_configs.return_value]
    assert skipped or setting == 'unconfigured'
    assert pipeline.transcribe_media(Path('fake.wav'), 'auto', owner_id='owner') == (*route.return_value, [], 'faster-whisper', skipped, '')
    recognize.assert_not_called()
    route.assert_called_once()


def test_unexpected_cloud_error_falls_back_without_logging_its_message(monkeypatch, route, caplog):
    recognize = Mock(side_effect=RuntimeError(KEY + ' oss://private ' + SIGNED + TEXT))
    monkeypatch.setattr(cloud, 'transcribe', recognize)
    assert pipeline.transcribe_media(Path('fake.wav'), 'auto', owner_id='owner') == (*route.return_value, [], 'faster-whisper', [{'slot': 'asr_primary', 'provider': 'dashscope', 'kind': 'invalid'}], '')
    assert 'engine=dashscope fallback=invalid:InvalidResponse' in caplog.text
    assert all(secret not in caplog.text for secret in (KEY, 'oss://', SIGNED, TEXT))


@pytest.mark.parametrize('engine', ['faster-whisper', 'sensevoice'])
def test_any_chunk_failure_discards_completed_cloud_results(monkeypatch, route, caplog, engine):
    monkeypatch.setenv('TRANSCRIBE_ENGINE', engine)
    sensevoice = Mock(return_value=([{'start': 0.0, 'end': 2.0, 'text': '本地'}], {'zh': 2}))
    monkeypatch.setattr(pipeline, '_transcribe_sensevoice', sensevoice)
    monkeypatch.setattr(cloud, '_prepare', lambda *a: (b'', chunks((0, 10), (300, 310))))
    first_reported = threading.Event()

    def recognize(pcm, begin, end, key, model):
        if begin:
            assert first_reported.wait(5)
            raise ValueError(KEY + ' oss://private ' + SIGNED + TEXT)
        return cloud._words(payload([word(TEXT)]), 0, 10)

    monkeypatch.setattr(cloud, '_transcribe_chunk', recognize)
    progress = []
    def report(value):
        progress.append(value)
        first_reported.set()
    result = pipeline.transcribe_media(Path('fake.wav'), 'zh', report, 310, owner_id='owner')
    expected = (*route.return_value, [], engine, [{'slot': 'asr_primary', 'provider': 'dashscope', 'kind': 'invalid'}], '') if engine == 'faster-whisper' else (sensevoice.return_value[0], 'zh', [], engine, [{'slot': 'asr_primary', 'provider': 'dashscope', 'kind': 'invalid'}], '')
    assert result == expected
    (route if engine == 'faster-whisper' else sensevoice).assert_called_once_with(Path('fake.wav'), *(
        ('zh', report, 310) if engine == 'faster-whisper' else (report, 310)))
    assert progress[0] == 0.5
    assert 'engine=dashscope fallback=invalid:CloudASRError' in caplog.text
    assert all(secret not in caplog.text for secret in (KEY, 'oss://', SIGNED, TEXT, POLICY['upload_dir']))


@pytest.mark.parametrize('language,text,detected', [('auto', '你好世界A1', 'zh'), ('auto', '你好AB12', 'en'),
                                                   ('auto', '你好呀AB12', 'en'), ('auto', '你好AB', 'en'),
                                                   ('en', '你好世界', 'en'), ('yue', 'hello', 'yue')])
def test_cloud_success_language_references_and_safe_logs(monkeypatch, route, caplog, language, text, detected):
    expected = [{'start': 0.0, 'end': 2.0, 'text': text}]
    def recognize(path, key, *, model, vad_model, on_progress):
        assert key == KEY and model == 'chosen-model' and vad_model.name == 'silero_vad.onnx'
        on_progress(0.5)
        on_progress(1)
        return expected
    monkeypatch.setattr(cloud, 'transcribe', recognize)
    assert pipeline.transcribe_media(Path('private-title.wav'), language, owner_id='owner') == (expected, detected, [], 'dashscope', [], 'chosen-model')
    route.assert_not_called()
    assert 'engine=dashscope chunks=2 seconds=' in caplog.text
    assert all(secret not in caplog.text for secret in (KEY, 'oss://', SIGNED, text, 'private-title'))


def test_claim_lost_from_real_progress_path_is_not_wrapped_or_swallowed(monkeypatch, route):
    monkeypatch.setattr(cloud, '_prepare', lambda *a: (b'', chunks((0, 10))))
    monkeypatch.setattr(cloud, '_transcribe_chunk', lambda *a: cloud._words(payload(), 0, 10))
    lost = pipeline.ClaimLost('lease expired')
    def report(value):
        raise lost
    with pytest.raises(pipeline.ClaimLost) as caught:
        pipeline.transcribe_media(Path('fake.wav'), 'auto', report, owner_id='owner')
    assert caught.value is lost
    route.assert_not_called()


def test_block_end_overshoot_is_clamped_and_never_drops_text():
    # 实测百炼块尾最后几个词会超出块时长约 0.1 秒；截到块尾，零长度的尾句并进上一句。
    raw = [word(' Hello', 0, 9800, ','), word(' tail', 10050, 10300, '.')]
    assert cloud._sentences(cloud._words(payload(raw), 20, 10)) == [
        {'start': 20.0, 'end': 30.0, 'text': 'Hello, tail.'}]
    with pytest.raises(cloud.DashScopeError):
        cloud._words(payload([word(' late', 0, 10600, '.')]), 0, 10)


@pytest.mark.parametrize('code, kind, passes', [('CLIENT_ERROR', 'invalid', True), ('Arrearage', 'billing', False)])
def test_connection_probe_accepts_speechless_audio_rejection_only(monkeypatch, code, kind, passes):
    def request(req):
        if 'getPolicy' in req.full_url:
            return json.dumps({'data': POLICY}).encode()
        if req.full_url == POLICY['upload_host']:
            return b''
        raise cloud.DashScopeError(code, kind=kind)
    monkeypatch.setattr(cloud, '_probe_request', lambda req, *, deadline: request(req))
    if passes:
        assert cloud.test_connection(KEY) is None
    else:
        with pytest.raises(cloud.DashScopeError) as caught:
            cloud.test_connection(KEY)
        assert caught.value.kind == 'billing'


def test_probe_request_is_single_attempt_with_ten_second_socket_budget(monkeypatch):
    calls = []
    def fail(self, request, timeout):
        calls.append(timeout)
        raise urllib.error.URLError('offline')
    monkeypatch.setattr(cloud.urllib.request.OpenerDirector, 'open', fail)
    with pytest.raises(cloud.DashScopeError) as caught:
        cloud._probe_request(cloud.urllib.request.Request(HOST), deadline=cloud.time.monotonic() + 20)
    assert caught.value.kind == 'transient'
    assert len(calls) == 1 and 0 < calls[0] <= 10
