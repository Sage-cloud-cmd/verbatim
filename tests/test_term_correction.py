"""Term-correction rules and failure isolation, with no real AI requests."""
import json

import pytest

from videotranscriber.services import content


def segment(text, start=0, end=1):
    return {'start': start, 'end': end, 'text': text}


def run(monkeypatch, texts, changes, references=None):
    monkeypatch.setattr(content, '_api_request', lambda *a, **kw: json.dumps(changes, ensure_ascii=False))
    segments = [segment(text, i + 0.125, i + 0.875) for i, text in enumerate(texts)]
    result = content.correct_transcript_terms('标题', segments, {}, references)
    assert [(s['start'], s['end']) for s in result[0]] == [(s['start'], s['end']) for s in segments]
    assert [s['text'] for s in segments] == texts
    return result


@pytest.mark.parametrize('text,change,next_text,reference', [
    ('bad', {'i': -1, 'from': 'bad', 'to': 'Good'}, '', ''),
    ('bad', {'i': 3, 'from': 'bad', 'to': 'Good'}, '', ''),
    ('bad bad', {'i': 0, 'from': 'bad', 'to': 'Good'}, '', ''),
    ('bad', {'i': 0, 'from': 'missing', 'to': 'Good'}, '', ''),
    ('a' * 25, {'i': 0, 'from': 'a' * 25, 'to': 'a' * 24 + 'b'}, '', ''),
    ('a' * 13, {'i': 0, 'from': 'a' * 13, 'to': 'b'}, '', ''),
    ('a', {'i': 0, 'from': 'a', 'to': 'b' * 41}, '', ''),
    ('bad', {'i': 0, 'from': 'bad', 'to': ' \t'}, '', ''),
    ('删字', {'i': 0, 'from': '删字', 'to': '删'}, '', ''),
    ('agents.', {'i': 0, 'from': 'agents.', 'to': 'agents.md'}, 'md,', ''),
    ('绘画', {'i': 0, 'from': '绘画', 'to': '会话'}, '', '其他参考'),
    ('原码', {'i': 0, 'from': '原码', 'to': '源码'}, '', ''),
    ('原码', {'i': 0, 'from': '原码', 'to': '源码'}, '', '源'),
    ('bad', {'i': True, 'from': 'bad', 'to': 'Good'}, '', ''),
    ('bad', {'i': 0.0, 'from': 'bad', 'to': 'Good'}, '', ''),
    ('bad', {'i': 0, 'from': None, 'to': 'Good'}, '', ''),
    ('bad', {'i': 0, 'from': 'bad', 'to': None}, '', ''),
    ('bad', {}, '', ''),
    ('bad', 'malformed', '', ''),
])
def test_rejects_invalid_entry_without_losing_valid_neighbor(monkeypatch, text, change, next_text, reference):
    good = {'i': 2, 'from': 'View', 'to': 'Vue'}
    refs = [segment(reference)] if reference else []
    corrected, applied, rejected = run(monkeypatch, [text, next_text, 'View'], [change, good], refs)
    assert [s['text'] for s in corrected] == [text, next_text, 'Vue']
    assert applied == [{'start': 2.125, 'from': 'View', 'to': 'Vue'}]
    assert rejected == 1


def test_six_edits_per_sentence_and_sequential_current_text(monkeypatch):
    changes = [{'i': 0, 'from': a, 'to': b} for a, b in zip('abcdefg', 'bcdefgh')]
    corrected, applied, rejected = run(monkeypatch, ['a'], changes)
    assert corrected[0]['text'] == 'g'
    assert len(applied) == 6 and rejected == 1


def test_uniqueness_is_checked_after_previous_edit(monkeypatch):
    corrected, applied, rejected = run(monkeypatch, ['View Vue'], [
        {'i': 0, 'from': 'View', 'to': 'Vue'},
        {'i': 0, 'from': 'Vue', 'to': 'Vue.js'},
    ])
    assert corrected[0]['text'] == 'Vue Vue'
    assert len(applied) == 1 and rejected == 1


@pytest.mark.parametrize('before,after,reference', [
    ('原码', '源码', '这里是源码'),  # one-character core needs the right neighbor
    ('初始话', '初始化', '初始化'),  # one-character core needs the left neighbor
    ('出手化', '初始化', '初始化'),
    ('某块', '模块', '模块'),
    ('xx', '模块', '模块'),
    ('AEI', 'AI', ''),
    ('家', 'Java', ''),
    ('ready', 'Redis', ''),
    ('abc', '源abcd', ''),  # CJK ratio exactly 0.2 is allowed
    ('a' * 24, 'a' * 23 + 'b', ''),
    ('a' * 12, 'b' * 40, ''),
    ('ababa', 'aba', ''),  # common prefix and suffix must not overlap
])
def test_allowed_changes(monkeypatch, before, after, reference):
    corrected, applied, rejected = run(monkeypatch, [before], [{'i': 0, 'from': before, 'to': after}], [segment(reference)])
    assert corrected[0]['text'] == after
    assert applied == [{'start': 0.125, 'from': before, 'to': after}]
    assert rejected == 0


@pytest.mark.parametrize('char', ['㐀', '鿿', '豈', '﫿', '。', '＀', '￯'])
def test_full_cjk_ranges_require_reference(monkeypatch, char):
    corrected, applied, rejected = run(monkeypatch, ['ab'], [{'i': 0, 'from': 'ab', 'to': char + 'cd'}])
    assert corrected[0]['text'] == 'ab' and applied == [] and rejected == 1


def test_reference_alignment_order_and_message_format(monkeypatch):
    captured = []
    monkeypatch.setattr(content, '_api_request', lambda system, user, config: captured.append(user) or '[]')
    segments = [segment('原码', 61.25, 62), segment('某块', 62, 63), segment('尾句', 65, 66)]
    refs = [segment('模块', 61.5, 64), segment('不重叠', 60, 61.25), segment('源码', 61, 64), segment('边界', 66, 67)]
    assert content.correct_transcript_terms('视频', segments, {}, refs) == (segments, [], 0)
    assert captured == ['视频标题：视频\n共 3 句（编号 0~2）：\n0|01:01|原码\n   参考：源码模块\n1|01:02|某块\n   参考：同上\n2|01:05|尾句']


def test_reference_from_non_overlapping_sentence_cannot_authorize_change(monkeypatch):
    corrected, applied, rejected = run(monkeypatch, ['原码'], [{'i': 0, 'from': '原码', 'to': '源码'}], [segment('源码', 1, 2)])
    assert corrected[0]['text'] == '原码' and applied == [] and rejected == 1


def test_windows_use_local_indices_and_cross_window_duplicate_guard(monkeypatch):
    calls = []
    responses = iter([
        '[{"i":79,"from":"agents.","to":"agents.md"},{"i":80,"from":"md","to":"MD"}]',
        '[{"i":1,"from":"View","to":"Vue"}]',
    ])
    monkeypatch.setattr(content, '_api_request', lambda system, user, config: calls.append(user) or next(responses))
    segments = [segment('句子', i, i + 1) for i in range(79)] + [segment('agents.', 79, 80), segment('md', 80, 81), segment('View', 81, 82)]
    corrected, applied, rejected = content.correct_transcript_terms('标题', segments, {})
    assert len(calls) == 2 and '共 80 句（编号 0~79）：' in calls[0] and '共 2 句（编号 0~1）：' in calls[1]
    assert corrected[-3]['text'] == 'agents.' and corrected[-1]['text'] == 'Vue'
    assert applied == [{'start': 81, 'from': 'View', 'to': 'Vue'}] and rejected == 2


@pytest.mark.parametrize('responses,raises', [(['invalid', '[]'], False), (['invalid', 'still invalid'], True)])
def test_parse_failure_retries_once(monkeypatch, responses, raises):
    calls = []
    answers = iter(responses)
    monkeypatch.setattr(content, '_api_request', lambda *a: calls.append(1) or next(answers))
    if raises:
        with pytest.raises(content.AIServiceError):
            content.correct_transcript_terms('标题', [segment('View')], {})
    else:
        assert content.correct_transcript_terms('标题', [segment('View')], {})[1:] == ([], 0)
    assert len(calls) == 2


def test_later_window_failure_does_not_mutate_original(monkeypatch):
    calls = []

    def request(*args):
        calls.append(1)
        if len(calls) == 1:
            return '[{"i":0,"from":"View","to":"Vue"}]'
        raise content.AIServiceError('provider unavailable')

    monkeypatch.setattr(content, '_api_request', request)
    segments = [segment('View', i, i + 1) for i in range(81)]
    with pytest.raises(content.AIServiceError):
        content.correct_transcript_terms('标题', segments, {})
    assert all(s['text'] == 'View' for s in segments)
