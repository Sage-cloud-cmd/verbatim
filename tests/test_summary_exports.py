from __future__ import annotations

import os
import re

import pytest

from summary_exports import answer_question, export_content, generate_notes, local_notes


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
        import urllib.error
        raise urllib.error.URLError("offline")

    monkeypatch.setattr("summary_exports.urllib.request.urlopen", fail)
    notes = generate_notes("火星任务", SEGMENTS)
    result = answer_question("轨道校准？", SEGMENTS)
    assert notes["mode"] == "local" and result["mode"] == "local"
    assert "fixture-secret-must-not-appear" not in str(notes) + str(result)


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
