from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-paras-pytest-"))

from videotranscriber.services.content import build_obsidian_note, group_segments_for_reading


def test_close_segments_merge_into_one_paragraph():
    segments = [
        {"start": 0.0, "end": 2.0, "text": "第一句。"},
        {"start": 2.0, "end": 4.0, "text": "第二句。"},
        {"start": 4.2, "end": 6.0, "text": "第三句。"},
    ]
    paras = group_segments_for_reading(segments)
    assert len(paras) == 1
    assert paras[0]["start"] == 0.0
    assert paras[0]["text"] == "第一句。 第二句。 第三句。"


def test_long_pause_starts_new_paragraph():
    segments = [
        {"start": 0.0, "end": 2.0, "text": "上一段。"},
        {"start": 10.0, "end": 12.0, "text": "停顿之后新的一段。"},
    ]
    paras = group_segments_for_reading(segments)
    assert len(paras) == 2
    assert paras[1]["start"] == 10.0


def test_long_continuous_speech_splits_near_target():
    # 96 秒连续讲话:DP 应选出贴近 45s 目标的均衡两段,断点落在句号处,不出孤儿短段
    segments = [{"start": float(i * 4), "end": float(i * 4 + 4), "text": f"句{i}。"} for i in range(24)]
    paras = group_segments_for_reading(segments)
    assert len(paras) == 2
    assert 40.0 <= paras[1]["start"] <= 56.0


def test_boundary_prefers_question_mark():
    # 问句是强收束信号:即使离 45s 目标更远,断点也应被 25s 处的问号吸过去
    segments = [
        {"start": float(i * 5), "end": float(i * 5 + 5), "text": (f"句{i}？" if i == 4 else f"句{i}。")}
        for i in range(12)
    ]
    paras = group_segments_for_reading(segments)
    assert len(paras) == 2
    assert paras[1]["start"] == 25.0


def test_obsidian_transcript_uses_paragraphs():
    item = {
        "title": "分段测试", "source_type": "upload", "source": "demo.mp4",
        "segments": [
            {"start": 0.0, "end": 2.0, "text": "第一句。"},
            {"start": 2.0, "end": 4.0, "text": "第二句。"},
        ],
        "summary_md": "", "duration": 4.0, "language": "zh", "created_at": "2026-07-21T00:00:00Z",
    }
    _, content = build_obsidian_note(item)
    assert "- [00:00:00] 第一句。 第二句。" in content
    assert "- [00:00:02]" not in content  # 已并段,不再逐句一行
