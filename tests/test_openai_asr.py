import io
import json
import threading
import wave
from pathlib import Path

import pytest

from videotranscriber.integrations import openai_asr as sf


def compact(value):
    return ''.join(value.split())


def test_sentence_proportions_and_lossless_nonwhitespace():
    text=' 测试 agents.md 很好！Next: 3.14; 最后一段 '
    result=sf._sentences(text,12,32)
    assert compact(''.join(s['text'] for s in result))==compact(text)
    assert len(result)==3 and 'agents.md' in result[0]['text'] and '3.14' in result[1]['text']
    assert result[0]['start']==12.0 and result[-1]['end']==32.0
    for index,segment in enumerate(result):
        assert isinstance(segment['start'],float) and isinstance(segment['end'],float)
        assert segment['end']>segment['start'] and segment['text'].strip()
        assert segment['end']-segment['start']==pytest.approx(20*len(compact(segment['text']))/len(compact(text)))
        if index: assert result[index-1]['end']==segment['start']


def test_request_contains_only_model_and_inmemory_wav(monkeypatch):
    def request(req):
        assert req.full_url=='https://api.example.com/v1/audio/transcriptions' and req.get_header('Authorization')=='Bearer mock-key'
        assert b'custom-asr' in req.data
        audio=req.data.split(b'Content-Type: audio/wav\r\n\r\n')[1].split(b'\r\n--')[0]
        with wave.open(io.BytesIO(audio),'rb') as wav:
            assert (wav.getnchannels(),wav.getsampwidth(),wav.getframerate())==(1,2,16000)
            assert wav.readframes(10)==b'\x01\x02'*10
        return json.dumps({'text':'测试。'}).encode()
    monkeypatch.setattr(sf,'_request',request)
    result=sf._transcribe_chunk(b'\x01\x02'*20,5,15,'mock-key','https://api.example.com/v1','custom-asr')
    assert result==[{'start':5/16000,'end':15/16000,'text':'测试。'}]


def setup_chunks(monkeypatch):
    monkeypatch.setattr(sf,'_prepare',lambda *a:(b'\0'*sf._RATE*2*10,[(0,16000),(32000,48000)]))


def test_ordered_results_and_caller_thread_progress(monkeypatch):
    setup_chunks(monkeypatch)
    barrier=threading.Barrier(2)
    def chunk(pcm,begin,end,key,base_url,model):
        barrier.wait(timeout=5)
        return sf._sentences(str(begin),begin/sf._RATE,end/sf._RATE)
    monkeypatch.setattr(sf,'_transcribe_chunk',chunk)
    calls=[]
    caller=threading.get_ident()
    result=sf.transcribe(Path('private'), 'mock',base_url='https://api.example.com/v1',model='custom-asr',vad_model=Path('vad'),on_progress=lambda n:calls.append((threading.get_ident(),n)))
    assert [s['text'] for s in result]==['0','32000']
    assert calls==[(caller,.5),(caller,1.0)]


def test_progress_cancellation_propagates(monkeypatch):
    setup_chunks(monkeypatch)
    monkeypatch.setattr(sf,'_transcribe_chunk',lambda *a:[])
    class ClaimLost(Exception): pass
    def cancel(n): raise ClaimLost()
    with pytest.raises(ClaimLost):
        sf.transcribe(Path('x'),'mock',base_url='https://api.example.com/v1',model='custom-asr',vad_model=Path('vad'),on_progress=cancel)


@pytest.mark.parametrize('seconds,fail',[(5,False),(5.01,True)])
def test_empty_audio_threshold(monkeypatch,seconds,fail):
    monkeypatch.setattr(sf,'_prepare',lambda *a:(b'\0'*int(sf._RATE*2*seconds),[]))
    if fail:
        with pytest.raises(sf.OpenAIASRError) as caught:
            sf.transcribe(Path('x'),'mock',base_url='https://api.example.com/v1',model='custom-asr',vad_model=Path('vad'))
        assert caught.value.kind=='invalid' and caught.value.code=='EmptyText'
    else:
        assert sf.transcribe(Path('x'),'mock',base_url='https://api.example.com/v1',model='custom-asr',vad_model=Path('vad'))==[]


def test_one_failed_chunk_discards_success(monkeypatch):
    setup_chunks(monkeypatch)
    def chunk(pcm,begin,end,key,base_url,model):
        if begin: raise ValueError('PRIVATE KEY TEXT')
        return sf._sentences('成功',0,1)
    monkeypatch.setattr(sf,'_transcribe_chunk',chunk)
    with pytest.raises(sf.OpenAIASRError) as caught:
        sf.transcribe(Path('x'),'mock',base_url='https://api.example.com/v1',model='custom-asr',vad_model=Path('vad'))
    assert str(caught.value)=='InvalidResponse'


def test_redirect_is_rejected():
    assert sf._NoRedirect().redirect_request(None,None,302,'',{},'https://other.invalid') is None


def test_prepare_enforces_twenty_second_chunks(monkeypatch):
    import sys
    from types import SimpleNamespace
    import numpy as np
    segments=[SimpleNamespace(start=0,samples=np.zeros(21*sf._RATE)),SimpleNamespace(start=22*sf._RATE,samples=np.zeros(sf._RATE))]
    class VAD:
        def __init__(self,config,buffer_size_in_seconds):
            assert config.silero_vad.threshold==.5
            assert config.silero_vad.min_silence_duration==.25
            assert config.silero_vad.max_speech_duration==20
            assert config.sample_rate==16000
            self.queue=[]
        def empty(self): return not self.queue
        @property
        def front(self): return self.queue[0]
        def pop(self): self.queue.pop(0)
        def accept_waveform(self,samples): pass
        def flush(self): self.queue.extend(segments)
    monkeypatch.setitem(sys.modules,'sherpa_onnx',SimpleNamespace(VadModelConfig=lambda:SimpleNamespace(silero_vad=SimpleNamespace()),VoiceActivityDetector=VAD))
    pcm=b'\0'*(23*sf._RATE*2)
    monkeypatch.setattr(sf.subprocess,'run',lambda *a,**kw:SimpleNamespace(stdout=pcm))
    actual,spans=sf._prepare(Path('x'),Path('vad'))
    assert actual==pcm and spans==[(0,20*sf._RATE),(20*sf._RATE,21*sf._RATE),(22*sf._RATE,23*sf._RATE)]


@pytest.mark.parametrize('error_name,code,kind', [('ResponseDeadline', 'ReadDeadline', 'transient'),
                                                  ('ResponseTooLarge', 'ResponseTooLarge', 'invalid')])
def test_slow_or_oversized_response_fails_once_without_retry(monkeypatch, error_name, code, kind):
    from videotranscriber.infrastructure import http_limits

    class Response(io.BytesIO):
        status = 200

    opens, sleeps, budgets = [], [], []
    monkeypatch.setattr(sf.urllib.request.OpenerDirector, 'open',
                        lambda self, req, timeout: opens.append(timeout) or Response(b'{"text":""}'))

    def limited(response, *, max_bytes, deadline):
        budgets.append(max_bytes)
        raise getattr(http_limits, error_name)('stalled')

    monkeypatch.setattr(sf, 'read_limited', limited)
    monkeypatch.setattr(sf.time, 'sleep', sleeps.append)
    with pytest.raises(sf.OpenAIASRError) as caught:
        sf._request(sf.urllib.request.Request('https://api.example.com/v1/audio/transcriptions'))
    assert (caught.value.code, caught.value.kind, opens, sleeps, budgets) == (code, kind, [60], [], [5 * 1024 * 1024])
