from __future__ import annotations

import json
import socket

import pytest

import content_service as service


TASK = {
    "title": "推进器简报",
    "segments": [
        {"start": 0, "end": 8, "text": "欢迎参加任务简报。"},
        {"start": 65, "end": 75, "text": "第一阶段检查推进器和通信系统。"},
        {"start": 245, "end": 260, "text": "最后进行轨道校准。"},
    ],
}


class FakeResponse:
    def __init__(self, body: bytes):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self) -> bytes:
        return self.body


def _configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AI_API_KEY", "test-only-key")
    monkeypatch.setenv("AI_BASE_URL", "https://provider.invalid/v1")


def test_local_notes_have_markdown_and_strict_ordered_chapters(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AI_API_KEY", raising=False)
    result = service.generate_notes(TASK)
    assert result["mode"] == "local"
    assert result["summary_md"].startswith("# 推进器简报\n")
    assert "\n## 要点\n" in result["summary_md"]
    chapters = result["chapters"]
    assert chapters
    assert [chapter["start"] for chapter in chapters] == sorted(chapter["start"] for chapter in chapters)
    assert all(set(chapter) == {"title", "start", "end", "summary"} for chapter in chapters)
    assert all(isinstance(chapter["title"], str) and chapter["title"].strip() for chapter in chapters)
    assert all(0 <= chapter["start"] <= chapter["end"] for chapter in chapters)


def test_empty_inputs_are_rejected() -> None:
    with pytest.raises(ValueError, match="总结"):
        service.generate_notes({"segments": []})
    with pytest.raises(ValueError, match="不能为空"):
        service.answer_question(TASK, "  ")
    with pytest.raises(ValueError, match="问答"):
        service.answer_question({"segments": []}, "推进器")


def test_long_transcript_sent_to_ai_is_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    _configured(monkeypatch)
    captured = {}

    def fake_request(system: str, user: str) -> str:
        captured["user"] = user
        return "# 标题\n\n## 要点\n- [00:00] 内容"

    monkeypatch.setattr(service, "_ai_request", fake_request)
    task = {"segments": [{"start": index, "end": index + 1, "text": "长内容" * 300} for index in range(100)]}
    result = service.generate_notes(task)
    assert result["mode"] == "ai"
    assert len(captured["user"]) <= service.AI_CONTEXT_MAX_CHARS


def test_question_with_no_evidence_has_explicit_answer_and_skips_ai(monkeypatch: pytest.MonkeyPatch) -> None:
    _configured(monkeypatch)
    monkeypatch.setattr(service, "_ai_request", lambda *_: pytest.fail("无证据时不应调用 AI"))
    result = service.answer_question(TASK, "天气预报温度是多少？")
    assert result == {
        "answer": "视频中无法确认",
        "mode": "local",
        "notice": "当前转录中没有支撑该问题的证据",
        "sources": [],
    }


def test_grounded_question_uses_only_matching_sources(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AI_API_KEY", raising=False)
    result = service.answer_question(TASK, "推进器检查什么？")
    assert result["mode"] == "local"
    assert result["sources"] == [TASK["segments"][1]]
    assert "[01:05]" in result["answer"]


@pytest.mark.parametrize(
    ("failure", "error_type", "code"),
    [
        (socket.timeout("late"), service.AITimeoutError, "timeout"),
        (OSError("offline"), service.AIUpstreamError, "upstream_error"),
    ],
)
def test_provider_failures_are_typed_and_not_returned_as_success(monkeypatch, failure, error_type, code) -> None:
    _configured(monkeypatch)

    def fail(*args, **kwargs):
        raise failure

    monkeypatch.setattr(service.urllib.request, "urlopen", fail)
    with pytest.raises(error_type) as caught:
        service.generate_notes(TASK)
    assert caught.value.code == code
    assert "test-only-key" not in str(caught.value)


@pytest.mark.parametrize(
    ("body", "message"),
    [
        (b"not-json", "非法 JSON"),
        (json.dumps({"choices": []}).encode(), "非法 JSON"),
        (json.dumps({"choices": [{"message": {"content": ""}}]}).encode(), "空内容"),
    ],
)
def test_invalid_provider_results_are_rejected(monkeypatch, body, message) -> None:
    _configured(monkeypatch)
    monkeypatch.setattr(service.urllib.request, "urlopen", lambda *args, **kwargs: FakeResponse(body))
    with pytest.raises(service.AIInvalidResponseError, match=message) as caught:
        service.generate_notes(TASK)
    assert caught.value.code == "invalid_response"


def test_non_markdown_summary_is_rejected_before_normal_result(monkeypatch: pytest.MonkeyPatch) -> None:
    _configured(monkeypatch)
    monkeypatch.setattr(service, "_ai_request", lambda *_: "只有普通文本，没有标题结构")
    with pytest.raises(service.AIInvalidResponseError, match="Markdown"):
        service.generate_notes(TASK)
