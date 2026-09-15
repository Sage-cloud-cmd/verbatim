"""上游中途断流时的行为契约。

真实故障（2026-09-15，共享 AI 指向某中转站的 Gemini 通路）：同一份笔记提示词每次都在
约 2.4k 字符处以 `upstream_error` 结束，从不发 `[DONE]`；而只回一句「OK」的旧版连通性
自检照样报「连接正常」。两件事合起来的后果是——每条视频转录完成后自动生成的 AI 笔记
都被整份丢掉，详情页只显示「还没有 AI 笔记」，站长手里却拿着一个绿灯。

这里钉住三条：
  1. 没有 on_delta（笔记通路）时，已经收到的正文**不丢**，完整性交给上层质检；
  2. 有 on_delta（流式问答）时照旧抛错——半截答案已经送到用户眼前，不能当成完整回答；
  3. 自检必须真的跑一次长文流式，并如实报告断在第几字符。
"""

from __future__ import annotations

import io
import json
import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-stream-pytest-"))

import pytest

from videotranscriber.services import content as se


def sse(*events: dict) -> io.BytesIO:
    body = "".join(f"data: {json.dumps(event, ensure_ascii=False)}\n\n" for event in events)
    return io.BytesIO(body.encode())


def chunk(text: str) -> dict:
    return {"choices": [{"index": 0, "delta": {"content": text}}]}


def test_interrupted_stream_keeps_the_text_already_received() -> None:
    response = sse(chunk("## 内容总结\n"), chunk("这一段已经写完了。"),
                   {"error": {"message": "Gemini upstream error", "code": "protocol_error"}})
    assert se._streamed_chat_content(response, 60.0) == "## 内容总结\n这一段已经写完了。"


def test_interrupted_stream_without_any_text_still_fails_with_the_upstream_reason() -> None:
    response = sse({"error": {"message": "Gemini upstream error", "code": "protocol_error"}})
    with pytest.raises(se.AIServiceError) as caught:
        se._streamed_chat_content(response, 60.0)
    message = str(caught.value)
    # 前缀被 _question_fallback_reason 按子串匹配；上游原话要带上，否则站长无从判断换什么。
    assert message.startswith("AI API 流式返回错误")
    assert "protocol_error" in message and "Gemini upstream error" in message


def test_streaming_answer_never_passes_off_a_half_sentence_as_complete() -> None:
    """问答把增量逐字送给用户，中断必须抛错走降级，不能把半句话当成答案留下。"""
    response = sse(chunk("答案的前半句"),
                   {"error": {"message": "upstream died", "code": "stream_interrupted"}})
    with pytest.raises(se.AIServiceError):
        se._streamed_chat_content(response, 60.0, lambda _text: None)


def test_error_text_keeps_only_message_and_code() -> None:
    """中转站会把整个上游请求塞进 error 里回显，凭据可能在其中；只取这两个字段。"""
    detail = se._provider_error_text({
        "message": "bad upstream", "code": "protocol_error",
        "request": {"headers": {"Authorization": "Bearer sk-should-never-appear"}},
    })
    assert "sk-should-never-appear" not in detail
    assert "bad upstream" in detail and "protocol_error" in detail


class _Opener:
    def __init__(self, response_factory) -> None:
        self._response_factory = response_factory

    def open(self, request, timeout=None):
        return self._response_factory()


def test_stream_probe_reports_where_a_long_answer_broke(monkeypatch) -> None:
    def truncated():
        return sse(chunk("字" * 800),
                   {"error": {"message": "Gemini upstream error", "code": "protocol_error"}})

    monkeypatch.setattr(se.urllib.request, "build_opener", lambda *a: _Opener(truncated))
    result = se._stream_probe("https://relay.example/v1", "sk-x", "m1")
    assert result["ok"] is False
    assert result["chars"] == 800
    assert "800" in result["detail"] and "protocol_error" in result["detail"]


def test_stream_probe_passes_only_when_a_long_answer_completes(monkeypatch) -> None:
    def complete():
        body = "".join([
            f"data: {json.dumps(chunk('字' * 700))}\n\n",
            "data: [DONE]\n\n",
        ])
        return io.BytesIO(body.encode())

    monkeypatch.setattr(se.urllib.request, "build_opener", lambda *a: _Opener(complete))
    result = se._stream_probe("https://relay.example/v1", "sk-x", "m1")
    assert result["ok"] is True and result["chars"] == 700 and result["detail"] == ""


def test_stream_probe_rejects_a_stream_that_ends_too_short(monkeypatch) -> None:
    """写不完一份笔记的配置不算通过——旧自检正是因为只要一句「OK」就放行才漏掉故障。"""
    def tiny():
        return io.BytesIO(f"data: {json.dumps(chunk('OK'))}\n\ndata: [DONE]\n\n".encode())

    monkeypatch.setattr(se.urllib.request, "build_opener", lambda *a: _Opener(tiny))
    result = se._stream_probe("https://relay.example/v1", "sk-x", "m1")
    assert result["ok"] is False and result["chars"] == 2


def test_connectivity_test_carries_the_long_output_verdict(monkeypatch) -> None:
    calls = {"n": 0}

    def responses():
        calls["n"] += 1
        if calls["n"] == 1:
            return io.BytesIO(json.dumps({"choices": [{"message": {"content": "OK"}}]}).encode())
        return sse(chunk("字" * 300),
                   {"error": {"message": "upstream died", "code": "protocol_error"}})

    monkeypatch.setattr(se.urllib.request, "build_opener", lambda *a: _Opener(responses))
    output = se.ai_connectivity_test({"key": "sk-x", "base_url": "https://relay.example/v1", "model": "m1"})
    assert output["reply"] == "OK"
    assert output["stream_ok"] is False
    assert output["stream_chars"] == 300
    assert "protocol_error" in output["stream_detail"]
