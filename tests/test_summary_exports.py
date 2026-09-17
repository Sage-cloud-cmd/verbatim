from __future__ import annotations

import os
import re

import pytest

from videotranscriber.services import content as se
from videotranscriber.services.content import AIServiceError, answer_question, classify_notes_summary, export_content, generate_notes, local_notes


SEGMENTS = [
    {"start": 0.25, "end": 4.75, "text": "欢迎参加火星任务简报。"},
    {"start": 60.0, "end": 68.125, "text": "第一阶段将检查推进器和通信系统。"},
    {"start": 181.5, "end": 190.0, "text": "第二阶段进行轨道校准。"},
    {"start": 367.001, "end": 372.6, "text": "最后确认返航窗口。"},
]


def test_local_notes_are_traceable_and_chapters_stay_in_range(monkeypatch) -> None:
    monkeypatch.delenv("AI_API_KEY", raising=False)
    notes = generate_notes("火星任务", SEGMENTS)
    assert notes["mode"] == "local" and notes["summary_md"]
    assert "00:00:00" in notes["summary_md"] and SEGMENTS[0]["text"] in notes["summary_md"]
    assert len(notes["chapters"]) >= 2
    for chapter in notes["chapters"]:
        assert SEGMENTS[0]["start"] <= chapter["start"] <= chapter["end"] <= SEGMENTS[-1]["end"]


def test_local_generation_is_deterministic() -> None:
    assert local_notes("火星任务", SEGMENTS) == local_notes("火星任务", SEGMENTS)


def test_question_falls_back_without_api_key(monkeypatch) -> None:
    monkeypatch.delenv("AI_API_KEY", raising=False)
    result = answer_question("推进器检查什么？", SEGMENTS)
    assert result["mode"] == "local"
    assert "00:01:00" in result["answer"] and "推进器" in result["answer"]


def test_api_error_falls_back_without_leaking_key(monkeypatch) -> None:
    monkeypatch.setenv("AI_API_KEY", "fixture-secret-must-not-appear")

    def fail(*args, **kwargs):
        raise AIServiceError("AI API 无法连接：offline")

    monkeypatch.setattr(se, "_api_request", fail)
    monkeypatch.setattr(se.time, "sleep", lambda _: None)
    with pytest.raises(AIServiceError) as exc_info:
        generate_notes("火星任务", SEGMENTS, ai_config={"key": "fixture-secret-must-not-appear"})
    result = answer_question("轨道校准？", SEGMENTS)
    assert result["mode"] == "local"
    assert "fixture-secret-must-not-appear" not in str(exc_info.value) + str(result)


def test_stream_reader_joins_content_and_discards_reasoning_metadata() -> None:
    class Response:
        def __init__(self):
            self.lines = iter([
                'data: {"choices":[{"delta":{"reasoning_content":"private chain"}}]}\n'.encode(),
                'data: {"choices":[{"delta":{"content":"结构化"}}]}\n'.encode(),
                'data: {"choices":[{"delta":{"content":"笔记"}}]}\n'.encode(),
                b'data: [DONE]\n',
            ])

        def readline(self, limit=-1):
            return next(self.lines, b"")

    assert se._streamed_chat_content(Response(), 30) == "结构化笔记"


def test_local_fallback_is_classified_by_exact_content() -> None:
    fallback = local_notes("火星任务", SEGMENTS)["summary_md"]
    assert classify_notes_summary("火星任务", SEGMENTS, "") == "none"
    assert classify_notes_summary("火星任务", SEGMENTS, fallback) == "local_fallback"
    assert classify_notes_summary("火星任务", SEGMENTS, fallback + "\n用户补充") == "ai_or_edited"


def test_configured_ai_does_not_repeat_an_ambiguous_timeout(monkeypatch) -> None:
    calls = []
    good = """# 火星任务

## 内容总结
任务围绕火星飞行前的系统检查、轨道校准和返航窗口展开。它强调每个阶段都有不同目标，必须按顺序完成验证。最后的结论是，只有确认返航条件后任务才形成闭环。[00:00]

## 任务阶段

### 发射前检查
- 检查推进器与通信系统，确保基础链路可靠。[01:00]

### 轨道与返航
- 完成轨道校准，并在最后确认返航窗口。[06:07]
"""

    def flaky(*_):
        calls.append(1)
        if len(calls) == 1:
            raise AIServiceError("AI API 超时（30 秒无响应）")
        return good

    monkeypatch.setattr(se, "_api_request", flaky)
    monkeypatch.setattr(se.time, "sleep", lambda _: None)
    with pytest.raises(AIServiceError, match="超时"):
        generate_notes("火星任务", SEGMENTS, ai_config={"key": "fixture"})
    assert len(calls) == 1


def test_configured_ai_retries_a_connection_failure_once(monkeypatch) -> None:
    calls = []
    good = """# 火星任务

## 内容总结
任务围绕系统检查、轨道校准和返航窗口展开，并强调按阶段完成验证。推进器和通信系统构成发射前的基础检查，轨道校准负责进入下一阶段，返航窗口则完成最后闭环。核心结论是各项验证必须按顺序通过，只有最后确认返航条件，任务才真正完整。[00:00]

## 任务阶段
### 发射前检查
- 检查推进器与通信系统，确保基础链路可靠，再进入后续轨道步骤。[01:00]

## 返航闭环
### 最终确认
- 完成轨道校准，并在最后确认返航窗口，使整个任务从准备到返回形成闭环。[06:07]
"""

    def flaky(*_):
        calls.append(1)
        if len(calls) == 1:
            raise AIServiceError("AI API 无法连接：offline")
        return good

    monkeypatch.setattr(se, "_api_request", flaky)
    monkeypatch.setattr(se.time, "sleep", lambda _: None)
    notes = generate_notes("火星任务", SEGMENTS, ai_config={"key": "fixture"})
    assert notes["mode"] == "ai" and notes["summary_md"] == good.strip()
    assert len(calls) == 2


def test_long_transcript_is_chunked_before_final_synthesis(monkeypatch) -> None:
    segments = [
        {"start": i * 30.0, "end": i * 30.0 + 20, "text": f"第{i}段内容" + "行动方法与原因分析" * 12}
        for i in range(12)
    ]
    monkeypatch.setattr(se, "_NOTES_DIRECT_MAX_CHARS", 500)
    monkeypatch.setattr(se, "_NOTES_CHUNK_MAX_CHARS", 520)
    monkeypatch.setattr(se, "_NOTES_CHUNK_MAX_SEGMENTS", 4)
    prompts = []

    def fake_api(_system, user, _config):
        prompts.append(user)
        if "逐段证据提纲" in user:
            return """# 长视频总结

## 内容总结
视频分析了行动方法、拖延原因与执行策略，核心是把抽象目标转为可以马上开始的小步骤。各段证据共同说明，行动依靠环境、反馈和持续复盘，而不是等待情绪到位。最后给出完整的实践闭环。[00:00]

## 核心机制
### 启动行动
- 把任务拆小并立即开始，用真实反馈替代空想。[01:00]

## 实践闭环
### 持续修正
- 根据执行结果复盘方法，在视频后半段形成可持续策略。[05:30]
"""
        stamps = re.findall(r"\[(\d{2}:\d{2}:\d{2})\]", user)
        first, last = stamps[0], stamps[-1]
        return (f"- [{first}] 提炼本段的核心问题、论据和方法，保留观点之间的因果关系。\n"
                f"- [{last}] 提炼本段结论和与下一阶段的衔接，覆盖本段末尾证据。\n" + "证据说明。" * 20)

    monkeypatch.setattr(se, "_api_request", fake_api)
    notes = generate_notes("长视频", segments, ai_config={"key": "fixture"})
    chunk_prompts = [prompt for prompt in prompts if "这是第" in prompt]
    assert len(chunk_prompts) >= 2
    assert "段证据提炼后综合" in notes["notice"]
    assert notes["mode"] == "ai" and "## 实践闭环" in notes["summary_md"]


def test_long_summary_retry_reuses_completed_chunk_evidence(monkeypatch) -> None:
    segments = [
        {"start": i * 40.0, "end": i * 40.0 + 30, "text": f"第{i}段" + "目标拆解执行反馈复盘" * 18}
        for i in range(15)
    ]
    monkeypatch.setattr(se, "_NOTES_DIRECT_MAX_CHARS", 400)
    monkeypatch.setattr(se, "_NOTES_CHUNK_MAX_CHARS", 430)
    monkeypatch.setattr(se, "_NOTES_CHUNK_MAX_SEGMENTS", 3)
    cache = {}
    calls = []

    def evidence_get(index, total, signature):
        return cache.get((index, total, signature))

    def evidence_save(index, total, signature, evidence):
        cache[(index, total, signature)] = evidence

    def fail_final(_system, user, _config):
        calls.append(user)
        if "逐段证据提纲" in user:
            raise AIServiceError("AI API 连续 30 秒没有返回数据，本次已停止")
        stamps = re.findall(r"\[(\d{2}:\d{2}:\d{2})\]", user)
        return f"- [{stamps[0]}] 本段核心方法和原因。\n- [{stamps[-1]}] 本段结论和后续衔接。\n" + "证据提炼。" * 20

    monkeypatch.setattr(se, "_api_request", fail_final)
    with pytest.raises(AIServiceError, match="没有返回数据"):
        generate_notes(
            "可恢复长视频", segments, ai_config={"key": "fixture"},
            evidence_get=evidence_get, evidence_save=evidence_save,
        )
    chunk_calls = len([value for value in calls if "这是第" in value])
    assert chunk_calls == len(cache) >= 2

    calls.clear()
    final = """# 可恢复长视频

## 内容总结
视频围绕目标拆解、执行反馈和持续复盘展开，说明行动不是等待状态，而是通过小步骤得到真实反馈。各阶段共同构成从启动到修正的完整闭环，结论是持续行动依靠结构而不是短暂情绪。[00:00]

## 启动方法
### 目标拆解
- 把抽象目标变成可以立刻执行的小步骤，并用反馈校正方向。[02:00]

## 复盘闭环
### 持续修正
- 在后半段根据执行结果调整方法，形成可以重复使用的行动系统。[09:20]
"""
    monkeypatch.setattr(se, "_api_request", lambda _s, user, _c: calls.append(user) or final)
    notes = generate_notes(
        "可恢复长视频", segments, ai_config={"key": "fixture"},
        evidence_get=evidence_get, evidence_save=evidence_save,
    )
    assert notes["mode"] == "ai"
    assert len(calls) == 1 and "逐段证据提纲" in calls[0]
    assert "复用" in notes["notice"]


def test_quality_gate_rejects_subtitle_copy_and_requests_a_synthesis(monkeypatch) -> None:
    segments = [
        {"start": i * 50, "end": i * 50 + 40, "text": f"这是第{i}条很长的原始字幕内容，主要是在连续讲述同一句话而没有归纳。"}
        for i in range(6)
    ]
    copied = "# 原样笔记\n\n## 内容总结\n" + "\n".join(
        f"- [{i * 50 // 60:02d}:{i * 50 % 60:02d}] {item['text']}" for i, item in enumerate(segments)
    ) + "\n\n## 其他要点\n仍然只是原句排列。"
    synthesized = """# 综合笔记

## 内容总结
视频持续展示了未经整理的信息为什么难以形成有效笔记，并据此强调归纳的重要性。核心结论是，应当合并重复表达、梳理因果关系，再用少量证据支持结论，而不是重新排列字幕。[00:00]

## 主要问题
### 信息重复
- 多段内容表达相似，若逐句保留会掩盖真正的主题。[01:40]

## 改进方向
### 综合提炼
- 将重复信息合并为主题，并保留后半段证据来检查覆盖范围。[04:10]
"""
    replies = iter((copied, synthesized))
    monkeypatch.setattr(se, "_api_request", lambda *_: next(replies))
    notes = generate_notes("归纳测试", segments, ai_config={"key": "fixture"})
    assert notes["summary_md"] == synthesized.strip()


def test_txt_and_markdown_exports_are_traceable() -> None:
    item = {"title": "火星任务", "segments": SEGMENTS, "summary_md": "# 已存摘要"}
    txt, txt_type = export_content(item, "txt")
    markdown, md_type = export_content(item, "md")
    assert txt.startswith("[00:00:00]") and "text/plain" in txt_type
    assert "# 已存摘要" in markdown and "## 完整转录" in markdown
    assert SEGMENTS[-1]["text"] in markdown and "text/markdown" in md_type


def test_srt_and_vtt_timestamps_are_valid() -> None:
    item = {"segments": SEGMENTS}
    srt, _ = export_content(item, "srt")
    vtt, _ = export_content(item, "vtt")
    srt_times = re.findall(r"(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3})", srt)
    vtt_times = re.findall(r"(\d{2}:\d{2}:\d{2}\.\d{3}) --> (\d{2}:\d{2}:\d{2}\.\d{3})", vtt)
    assert len(srt_times) == len(SEGMENTS)
    assert vtt.startswith("WEBVTT\n\n") and len(vtt_times) == len(SEGMENTS)
    assert "00:00:00,250 --> 00:00:04,750" in srt
    assert "00:06:07.001 --> 00:06:12.600" in vtt


def test_empty_and_unknown_exports_rejected() -> None:
    with pytest.raises(ValueError, match="没有可导出"):
        export_content({"segments": []}, "txt")
    with pytest.raises(ValueError, match="不支持"):
        export_content({"segments": SEGMENTS}, "pdf")


def test_stream_answer_prefix_handles_split_escapes_without_json_or_reasoning():
    assert se._question_answer_prefix('{"answer":"第一行\\n\\u4f') == '第一行\n'
    assert se._question_answer_prefix('{"answer":"第一行\\n\\u4f60","followups":["隐藏"]}') == '第一行\n你'
    assert se._question_answer_prefix('{"reasoning_content":"隐藏"') == ''


def test_upstream_delta_arrives_before_done_and_truncation_is_rejected():
    import io
    parts = []
    raw = b'data: {"choices":[{"delta":{"content":"one"}}]}\n\ndata: {"choices":[{"delta":{"content":"two"}}]}\n\ndata: [DONE]\n'
    stream = io.BytesIO(raw)
    se._streamed_chat_content(stream, 30, lambda text: parts.append((text, stream.tell() < len(raw))))
    assert parts == [('one', True), ('onetwo', True)]
    with pytest.raises(AIServiceError, match='流式连接中断'):
        se._streamed_chat_content(io.BytesIO(raw.split(b'data: [DONE]')[0]), 30, lambda _: None)


def test_incomplete_question_json_replaces_partial_with_local_fallback(monkeypatch):
    def incomplete(*args, **kwargs):
        kwargs['on_delta']('{"answer":"未完成')
        return '{"answer":"未完成'
    monkeypatch.setattr(se, '_api_request', incomplete)
    partial = []
    result = answer_question('证据', SEGMENTS, on_delta=partial.append)
    assert partial == ['未完成']
    assert result['mode'] == 'local' and '未完成' not in result['answer']
