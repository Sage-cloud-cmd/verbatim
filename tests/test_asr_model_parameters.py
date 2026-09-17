import io
import json
import urllib.error
import wave
from unittest.mock import Mock

import pytest

from videotranscriber.integrations import dashscope_asr as ds
from videotranscriber.integrations import openai_asr as oa


def test_dashscope_connection_uses_custom_model_and_silence(monkeypatch):
    requests=[]
    def request(req):
        requests.append(req)
        if 'getPolicy' in req.full_url:
            assert 'model=custom%2Fmodel' in req.full_url
            return json.dumps({'data':{'policy':'p','signature':'s','upload_dir':'d','upload_host':'https://bucket.aliyuncs.com',
                'oss_access_key_id':'id','x_oss_object_acl':'private','x_oss_forbid_overwrite':'true'}}).encode()
        if req.full_url=='https://bucket.aliyuncs.com':
            assert b'Content-Type: audio/wav' in req.data
            raw=req.data.split(b'Content-Type: audio/wav\r\n\r\n')[1].split(b'\r\n--')[0]
            with wave.open(io.BytesIO(raw),'rb') as wav:
                assert (wav.getframerate(),wav.getnchannels(),wav.getnframes())==(16000,1,16000)
                assert wav.readframes(16000)==b'\0'*32000
            return b''
        assert req.full_url.startswith('https://dashscope.aliyuncs.com/')
        body=json.loads(req.data)
        assert body['model']=='custom/model' and body['parameters']['format']=='wav'
        return b''  # A 200 with no words is valid for a connection check.
    monkeypatch.setattr(ds,'_request',request)
    assert ds.test_connection('mock',model='custom/model') is None
    assert len(requests)==3


def test_openai_connection_parameters_and_empty_response(monkeypatch):
    def request(req):
        assert req.full_url=='https://custom.example.com/v2/audio/transcriptions'
        assert b'\r\nmy-model\r\n' in req.data
        raw=req.data.split(b'Content-Type: audio/wav\r\n\r\n')[1].split(b'\r\n--')[0]
        with wave.open(io.BytesIO(raw),'rb') as wav:
            assert (wav.getframerate(),wav.getnchannels(),wav.getnframes())==(16000,1,16000)
            assert wav.readframes(16000)==b'\0'*32000
        return b''
    monkeypatch.setattr(oa,'_request',request)
    assert oa.test_connection('mock',base_url='https://custom.example.com/v2/',model='my-model') is None


@pytest.mark.parametrize('url',['http://127.0.0.1','http://2130706433','http://[::1]','http://10.2.3.4','http://localhost','file:///tmp/file'])
def test_openai_rejects_internal_endpoints_before_request(monkeypatch,url):
    request=Mock()
    monkeypatch.setattr(oa,'_request',request)
    with pytest.raises(oa.OpenAIASRError,match='InvalidEndpoint'):
        oa.test_connection('mock',base_url=url,model='test')
    request.assert_not_called()


@pytest.mark.parametrize('payload,kind,code',[
    ({'error':{'code':'insufficient_quota','message':'PRIVATE'}},'billing','insufficient_quota'),
    ({'code':'insufficient_quota','message':'PRIVATE'},'billing','insufficient_quota'),
    ({'error':{'code':'insufficient_quota\n','message':'PRIVATE'}},'transient','429'),
    ({'code':'https://PRIVATE'},'transient','429'),
])
def test_openai_quota_classification_bounded_and_safe(monkeypatch,payload,kind,code):
    sizes=[]
    class Body(io.BytesIO):
        def read(self,size=-1):
            sizes.append(size)
            return super().read(size)
    opener=Mock()
    def fail(*a,**kw):
        raise urllib.error.HTTPError('https://custom.example.com',429,'PRIVATE',{},Body(json.dumps(payload).encode()))
    opener.open.side_effect=fail
    monkeypatch.setattr(oa.urllib.request,'build_opener',lambda *a:opener)
    monkeypatch.setattr(oa.time,'sleep',lambda _:None)
    with pytest.raises(oa.OpenAIASRError) as error:
        oa.test_connection('mock',base_url='https://custom.example.com',model='m')
    assert (error.value.provider,error.value.kind,error.value.code)==('openai_compatible',kind,code)
    assert 'PRIVATE' not in str(error.value)
    assert sizes==[16384]*(1 if kind=='billing' else 3)


@pytest.mark.parametrize('adapter',[ds,oa])
def test_transcribe_passes_selected_model_to_chunks(monkeypatch,adapter):
    from pathlib import Path
    monkeypatch.setattr(adapter,'_prepare',lambda *a:(b'\0'*32000,[(0,16000)]))
    seen=[]
    def chunk(pcm,begin,end,key,*configuration):
        seen.append(configuration)
        if adapter is ds:
            return [{'start':0.0,'end':1.0,'text':'成功','punctuation':'。'}]
        return [{'start':0.0,'end':1.0,'text':'成功。'}]
    monkeypatch.setattr(adapter,'_transcribe_chunk',chunk)
    extra={'base_url':'https://custom.example.com/v1'} if adapter is oa else {}
    result=adapter.transcribe(Path('test'), 'mock',model='chosen-model',vad_model=Path('vad'),**extra)
    assert seen==[('https://custom.example.com/v1','chosen-model')] if adapter is oa else seen==[('chosen-model',)]
    assert result==[{'start':0.0,'end':1.0,'text':'成功。'}]
