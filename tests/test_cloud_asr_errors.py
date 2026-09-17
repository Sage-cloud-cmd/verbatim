import io
import json
import urllib.error
from unittest.mock import Mock

import pytest

from videotranscriber.domain.asr_errors import CloudASRError, classify_error
from videotranscriber.integrations import dashscope_asr as ds
from videotranscriber.integrations import openai_asr as sf


@pytest.mark.parametrize('provider,status,code,kind', [
    ('dashscope',400,'Arrearage','billing'),
    ('dashscope',403,'AllocationQuota.FreeTierOnly','billing'),
    ('dashscope',400,'InvalidApiKey','credential'),
    *[(p,s,None,k) for p in ('dashscope','openai_compatible') for s,k in (
        (401,'credential'),(403,'credential'),(429,'transient'),(500,'transient'),
        (503,'transient'),(599,'transient'),(400,'invalid'),(302,'invalid'),(None,'transient'))],
    ('openai_compatible',402,None,'billing'),
])
def test_classification(provider,status,code,kind):
    error = classify_error(provider,status,code)
    assert (error.provider,error.kind,error.code) == (provider,kind,code or (str(status) if status else 'NetworkError'))


@pytest.mark.parametrize('bad', ['https://private?signature=secret','message with spaces','Arrearage\n','a'*65,'123','',None,{},True])
def test_unsafe_codes_are_discarded(bad):
    error = classify_error('dashscope',400,bad)
    assert error.code == '400' and str(error) == 'HTTP 400'
    assert CloudASRError('dashscope',code=bad).code == ('123' if bad == '123' else 'InvalidResponse')


@pytest.mark.parametrize('payload,expected', [
    ({'code':'Arrearage','message':'PRIVATE TEXT'},('billing','Arrearage')),
    ({'code':'PRIVATE TEXT','message':'PRIVATE TEXT'},('invalid','400')),
    ('not json',('invalid','400')),
])
def test_dashscope_reads_bounded_error_code(monkeypatch,payload,expected):
    class Body(io.BytesIO):
        def read(self,size=-1):
            assert size == 16384
            return super().read(size)
    body=Body((json.dumps(payload) if isinstance(payload,dict) else payload).encode())
    opener=Mock()
    opener.open.side_effect=urllib.error.HTTPError('https://dashscope.aliyuncs.com',400,'PRIVATE TEXT',{},body)
    monkeypatch.setattr(ds.urllib.request,'build_opener',lambda *a:opener)
    with pytest.raises(ds.DashScopeError) as caught:
        ds._request(ds.urllib.request.Request('https://dashscope.aliyuncs.com'))
    assert (caught.value.kind,caught.value.code)==expected
    assert 'PRIVATE' not in str(caught.value)
    assert opener.open.call_count == 1


@pytest.mark.parametrize('status,kind,calls',[(402,'billing',1),(401,'credential',1),(403,'credential',1),(429,'transient',3),(503,'transient',3),(302,'invalid',1)])
def test_openai_compatible_http_errors_and_retry(monkeypatch,status,kind,calls):
    opener=Mock()
    opener.open.side_effect=lambda *a,**kw: (_ for _ in ()).throw(urllib.error.HTTPError('https://api.example.com/v1/audio/transcriptions',status,'PRIVATE',{},io.BytesIO(b'PRIVATE')))
    monkeypatch.setattr(sf.urllib.request,'build_opener',lambda *a:opener)
    delays=[]
    monkeypatch.setattr(sf.time,'sleep',delays.append)
    with pytest.raises(sf.OpenAIASRError) as caught:
        sf._request(sf.urllib.request.Request('https://api.example.com/v1/audio/transcriptions'))
    assert (caught.value.provider,caught.value.kind,caught.value.code)==('openai_compatible',kind,str(status))
    assert opener.open.call_count==calls
    assert delays==([2,4] if calls==3 else [])
    assert 'PRIVATE' not in str(caught.value)


def test_openai_compatible_network_retry_and_safe_error(monkeypatch):
    opener=Mock()
    opener.open.side_effect=OSError('PRIVATE KEY')
    monkeypatch.setattr(sf.urllib.request,'build_opener',lambda *a:opener)
    sleeps=[]
    monkeypatch.setattr(sf.time,'sleep',sleeps.append)
    with pytest.raises(sf.OpenAIASRError) as caught:
        sf._request(sf.urllib.request.Request('https://api.example.com/v1/audio/transcriptions'))
    assert (caught.value.kind,caught.value.code)==('transient','NetworkError')
    assert opener.open.call_count==3 and sleeps==[2,4]
    assert 'PRIVATE' not in str(caught.value)
