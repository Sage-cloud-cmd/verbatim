"""Engine readiness follows only the selected engine's actual dependencies."""
import builtins
from types import SimpleNamespace

import pytest

from videotranscriber.infrastructure import storage


@pytest.mark.parametrize('missing', [None,'model.int8.onnx','tokens.txt','silero_vad.onnx','sherpa_onnx'])
def test_sensevoice_ready_without_whisper(monkeypatch,tmp_path,missing):
    monkeypatch.setenv('TRANSCRIBE_ENGINE','sensevoice')
    monkeypatch.setenv('SENSEVOICE_DIR',str(tmp_path))
    for name in ('model.int8.onnx','tokens.txt','silero_vad.onnx'):
        if name != missing: (tmp_path/name).touch()
    original=builtins.__import__
    def imports(name,*args,**kwargs):
        if name=='faster_whisper': raise AssertionError('SenseVoice must not import Whisper')
        if name=='sherpa_onnx':
            if missing=='sherpa_onnx': raise ImportError('missing test dependency')
            return SimpleNamespace()
        return original(name,*args,**kwargs)
    monkeypatch.setattr(builtins,'__import__',imports)
    assert storage.capabilities()['whisper'] is (missing is None)


@pytest.mark.parametrize('available',[False,True])
def test_whisper_readiness_still_checks_whisper(monkeypatch,available):
    monkeypatch.setenv('TRANSCRIBE_ENGINE','faster-whisper')
    original=builtins.__import__
    def imports(name,*args,**kwargs):
        if name=='faster_whisper':
            if not available: raise ImportError('missing test dependency')
            return SimpleNamespace()
        if name=='sherpa_onnx': raise AssertionError('Whisper must not import SenseVoice')
        return original(name,*args,**kwargs)
    monkeypatch.setattr(builtins,'__import__',imports)
    assert storage.capabilities()['whisper'] is available
