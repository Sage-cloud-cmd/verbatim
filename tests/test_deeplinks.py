from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-deeplink-pytest-"))

from videotranscriber.services.content import build_obsidian_note, export_content, link_timestamps, origin_deeplink

SEGMENTS = [
    {"start": 0.0, "end": 4.0, "text": "第一句"},
    {"start": 125.4, "end": 130.0, "text": "第二句"},
]


def _item(source_type, source, summary_md=""):
    return {
        "title": "测试视频", "source_type": source_type, "source": source,
        "segments": SEGMENTS, "summary_md": summary_md, "duration": 130.0,
        "language": "zh", "created_at": "2026-07-21T00:00:00Z",
    }


def test_bilibili_deeplink_appends_t_with_existing_query():
    item = _item("bilibili", "https://www.bilibili.com/video/BV1xx/?spm_id_from=333")
    assert origin_deeplink(item, 125.4) == "https://www.bilibili.com/video/BV1xx/?spm_id_from=333&t=125"


def test_youtube_deeplink_uses_seconds_suffix():
    item = _item("youtube", "https://youtu.be/abc123")
    assert origin_deeplink(item, 61) == "https://youtu.be/abc123?t=61s"


def test_douyin_falls_back_to_plain_source():
    item = _item("douyin", "https://www.douyin.com/video/123")
    assert origin_deeplink(item, 61) == "https://www.douyin.com/video/123"


def test_upload_has_no_deeplink():
    assert origin_deeplink(_item("upload", "demo.mp4"), 10) is None


def test_obsidian_note_links_transcript_for_bilibili():
    _, content = build_obsidian_note(_item("bilibili", "https://www.bilibili.com/video/BV1xx"))
    assert "- [00:02:05](https://www.bilibili.com/video/BV1xx?t=125) 第二句" in content


def test_obsidian_note_plain_for_upload():
    _, content = build_obsidian_note(_item("upload", "demo.mp4"))
    assert "- [00:02:05] 第二句" in content
    assert "](http" not in content


def test_summary_timestamps_get_linked_but_not_double_linked():
    item = _item("bilibili", "https://www.bilibili.com/video/BV1xx")
    linked = link_timestamps("要点 [00:30] 与已链 [01:00](https://x.com)", item)
    assert "[00:30](https://www.bilibili.com/video/BV1xx?t=30)" in linked
    assert "[01:00](https://x.com)" in linked
    assert "[01:00](https://www.bilibili.com" not in linked


def test_md_export_links_but_txt_stays_plain():
    item = _item("bilibili", "https://www.bilibili.com/video/BV1xx", summary_md="# 总结\n要点 [00:30]")
    md, _ = export_content(item, "md")
    assert "?t=125) 第二句" in md and "[00:30](https://www.bilibili.com/video/BV1xx?t=30)" in md
    txt, _ = export_content(item, "txt")
    assert "](http" not in txt
    srt, _ = export_content(item, "srt")
    assert "](http" not in srt
