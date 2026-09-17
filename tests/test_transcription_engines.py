"""Engine output and routing contracts; no downloads or real inference."""
from types import SimpleNamespace as NS
import sys

import pytest

from videotranscriber.services import transcription as pipeline


@pytest.fixture
def sensevoice(monkeypatch, tmp_path):
    state = NS(chunks=[], results=[], calls=0)

    class Recognizer:
        def create_stream(self):
            return NS(accept_waveform=lambda *args: None)

        def decode_stream(self, stream):
            stream.result = state.results[state.calls]
            state.calls += 1

    class Vad:
        def __init__(self, *args, **kwargs):
            self.queue = []

        def accept_waveform(self, samples):
            pass

        def flush(self):
            self.queue = list(state.chunks)

        def empty(self):
            return not self.queue

        @property
        def front(self):
            return self.queue[0]

        def pop(self):
            self.queue.pop(0)

    monkeypatch.setitem(sys.modules, 'sherpa_onnx', NS(
        VadModelConfig=lambda: NS(silero_vad=NS()), VoiceActivityDetector=Vad,
    ))
    monkeypatch.setattr(pipeline, '_load_sensevoice_model', lambda: (Recognizer(), tmp_path))
    monkeypatch.setattr(pipeline.subprocess, 'run', lambda *a, **kw: NS(stdout=b'\0\0' * 160000))
    monkeypatch.setenv('TRANSCRIBE_ENGINE', 'sensevoice')
    return state


def result(text, lang='zh'):
    return NS(text=text, tokens=list(text), timestamps=[i * 0.05 for i in range(len(text))], lang=f'<|{lang}|>')


def assert_contract(segments):
    previous = 0.0
    for segment in segments:
        assert set(segment) == {'start', 'end', 'text'}
        assert isinstance(segment['start'], float) and isinstance(segment['end'], float)
        assert previous <= segment['start'] < segment['end']
        assert segment['text'].strip()
        previous = segment['end']


def test_sensevoice_splits_sentences_with_absolute_timestamps(sensevoice):
    sensevoice.chunks = [NS(start=16000, samples=[0] * 32000), NS(start=80000, samples=[0] * 32000)]
    sensevoice.results = [result('你好，世界。'), result('第二段！尾句')]
    progress = []
    segments, language, references, _, _, _ = pipeline.transcribe_media('fake.wav', 'auto', progress.append, 10)
    assert_contract(segments)
    assert [s['text'] for s in segments] == ['你好，', '世界。', '第二段！', '尾句']
    assert segments[0]['start'] == 1.0 and segments[2]['start'] == 5.0
    assert language == 'zh'
    assert references == []
    assert progress == sorted(progress) and progress[-1] == 1


@pytest.mark.parametrize('texts,durations,langs', [
    (['嗯。', '好。', '长句。'], [1, 1, 7], ['en', 'en', 'zh']),
    (['你好。', '你好。', 'hello.'], [1, 1, 7], ['zh', 'zh', 'en']),
    (['这是技术API接口。'], [9], ['zh']),
])
def test_auto_keeps_sensevoice_for_all_languages_and_latin_density(monkeypatch, sensevoice, texts, durations, langs):
    offset = 0
    for text, duration, lang in zip(texts, durations, langs):
        sensevoice.chunks.append(NS(start=offset * 16000, samples=[0] * (duration * 16000)))
        sensevoice.results.append(result(text, lang))
        offset += duration
    calls = []
    def whisper(*args):
        calls.append(True)
        args[2](1)
        return [{'start': 0.0, 'end': 9.0, 'text': 'Whisper.'}], 'en'
    monkeypatch.setattr(pipeline, '_transcribe_whisper', whisper)
    progress = []
    segments, _, references, _, _, _ = pipeline.transcribe_media('fake.wav', 'auto', progress.append, 10)
    assert calls == [] and references == []
    assert "".join(s["text"] for s in segments) == "".join(texts)
    assert_contract(segments)
    assert progress == sorted(progress)


def test_explicit_english_keeps_sensevoice(monkeypatch, sensevoice):
    sensevoice.chunks = [NS(start=0, samples=[0] * 16000)]
    sensevoice.results = [result('Hello.', 'en')]
    def whisper(*a):
        raise AssertionError('SenseVoice must not route to Whisper')
    monkeypatch.setattr(pipeline, '_transcribe_whisper', whisper)
    actual = pipeline.transcribe_media('fake.wav', 'en')
    assert actual.engine == 'sensevoice' and actual.language == 'en'
    assert actual.reference_segments == [] and actual.model == ''
    assert sensevoice.calls == 1


@pytest.mark.parametrize('mode,prompt,want_words', [('on', '', True), ('off', '提示', False), ('auto', '', False), ('auto', '提示', True)])
def test_whisper_word_splitting_is_independent_of_prompt(monkeypatch, mode, prompt, want_words):
    words = [NS(start=0.0, end=1.0, word='你好，'), NS(start=1.0, end=2.0, word='世界。')]
    def transcribe(*args, **kwargs):
        assert kwargs['word_timestamps'] is want_words
        assert kwargs['hotwords'] == (prompt or None)
        assert kwargs['condition_on_previous_text'] is False
        assert 'initial_prompt' not in kwargs
        return iter([NS(start=0.0, end=2.0, text='你好，世界。', words=words if want_words else None)]), NS(language='zh')
    monkeypatch.setenv('TRANSCRIBE_ENGINE', 'faster-whisper')
    monkeypatch.setenv('WHISPER_WORD_TIMESTAMPS', mode)
    monkeypatch.setenv('WHISPER_INITIAL_PROMPT', prompt)
    monkeypatch.setattr(pipeline, '_load_whisper_model', lambda: ('faster-whisper', NS(transcribe=transcribe)))
    segments, _, references, _, _, _ = pipeline.transcribe_media('fake.wav', 'zh')
    assert_contract(segments)
    assert len(segments) == (2 if want_words else 1)


@pytest.mark.parametrize('unaligned_words', [None, []])
def test_word_splitting_keeps_segments_without_word_alignment(monkeypatch, unaligned_words):
    raw = [
        NS(start=0.0, end=1.0, text='First phrase', words=[NS(start=0.0, end=1.0, word=' First phrase')]),
        NS(start=1.0, end=2.0, text=' MCP and OAuth.', words=unaligned_words),
        NS(start=2.0, end=3.0, text='Next.', words=[NS(start=2.0, end=3.0, word=' Next.')]),
    ]
    monkeypatch.setenv('TRANSCRIBE_ENGINE', 'faster-whisper')
    monkeypatch.setenv('WHISPER_WORD_TIMESTAMPS', 'on')
    monkeypatch.setattr(pipeline, '_load_whisper_model', lambda: (
        'faster-whisper', NS(transcribe=lambda *a, **kw: (iter(raw), NS(language='en'))),
    ))
    segments, language, references, _, _, _ = pipeline.transcribe_media('fake.wav', 'en')
    assert_contract(segments)
    assert language == 'en'
    assert references == []
    assert [segment['text'] for segment in segments] == ['First phrase', 'MCP and OAuth.', 'Next.']
    assert [(segment['start'], segment['end']) for segment in segments] == [(0, 1), (1, 2), (2, 3)]


@pytest.mark.parametrize('parts,expected', [
    (['agents.', 'md,'], ['agents.md,']),
    (['AppState.', 'swift,'], ['AppState.swift,']),
    (['v1.', '2.', '3,'], ['v1.2.3,']),
    (['agents.', ' md,'], ['agents. md,']),
    (['结束。', 'md,'], ['结束。', 'md,']),
    (['Java.', 'Then'], ['Java.', 'Then']),
    (['结束.', '中文'], ['结束.', '中文']),
    (['agents.,', 'md,'], ['agents.,', 'md,']),
    (['Java.'], ['Java.']),
])
@pytest.mark.parametrize('cross_segment', [False, True])
def test_whisper_dot_lookahead(parts, expected, cross_segment):
    words = [NS(start=float(i), end=float(i + 1), word=part) for i, part in enumerate(parts)]
    raw = ([NS(words=[word]) for word in words] if cross_segment else [NS(words=words)])
    spans = pipeline._resplit_by_punctuation(raw)
    assert [span['text'] for span in spans] == expected
    assert spans[0]['start'] == 0 and spans[-1]['end'] == len(parts)


def test_whisper_does_not_look_past_unaligned_segment():
    raw = [NS(words=[NS(start=0, end=1, word='agents.')]),
           NS(words=None, start=1, end=2, text='中间'),
           NS(words=[NS(start=2, end=3, word='md,')])]
    assert [s['text'] for s in pipeline._resplit_by_punctuation(raw)] == ['agents.', '中间', 'md,']


@pytest.mark.parametrize('tokens,expected', [
    (['agents.', 'md,'], ['agents.md,']),
    (['agents.', '▁md,'], ['agents. md,']),
    (['AppState.', 'swift,'], ['AppState.swift,']),
    (['v1.', '2.', '3,'], ['v1.2.3,']),
    (['结束。', 'md,'], ['结束。', 'md,']),
    (['Java.', 'Then'], ['Java.', 'Then']),
    (['结束.', '中文'], ['结束.', '中文']),
    (['agents.,', 'md,'], ['agents.,', 'md,']),
    (['Java.'], ['Java.']),
])
def test_sensevoice_dot_lookahead(tokens, expected):
    result = NS(tokens=tokens, timestamps=list(range(len(tokens))), text=''.join(tokens))
    spans = pipeline._sensevoice_spans(result, 10, 10 + len(tokens))
    assert [span['text'] for span in spans] == expected
    assert spans[0]['start'] == 10 and spans[-1]['end'] == 10 + len(tokens)


def test_openai_whisper_arguments_unchanged(monkeypatch):
    calls = []

    def transcribe(path, **kwargs):
        calls.append((path, kwargs))
        return {'segments': [{'start': 0, 'end': 1, 'text': 'Hello.'}], 'language': 'en'}

    monkeypatch.setattr(pipeline, '_load_whisper_model', lambda: ('openai-whisper', NS(transcribe=transcribe)))
    monkeypatch.setenv('WHISPER_INITIAL_PROMPT', '提示')
    assert pipeline._transcribe_whisper('fake.wav', 'auto')[1] == 'en'
    assert calls == [('fake.wav', {'language': None})]
