#!/usr/bin/env python3
"""J2（详情页阅读与播放）专用种子：一条带真实可播放 MP4 的长转录任务。

基础 seed.py 建的 success 任务只有 4-5 句、且没有 media_path，播放器只能落到
「没有可播放的媒体」卡片上，量不到播放跟随、seek、快捷键这些 J2 的核心动作。
这里补一条：
  j2-video   720 秒 testsrc MP4（ffmpeg 生成，见 README 同级的命令），600 条
             片段（1.2s/条）、10 个章节、summary_md、预存 en 译文（默认隐藏）。
  j2-short   同一份 MP4，只有 24 条片段：对照组，用于「短转录冷加载」。

幂等：先按 id 删，再建。挂在 member-active-2 名下（与基础 seed 一致）。
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

HARNESS_DIR = Path(__file__).resolve().parent
REPO = HARNESS_DIR / "repo"
DATA_DIR = HARNESS_DIR / "data"
UPLOADS = DATA_DIR / "uploads"

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", str(DATA_DIR))
sys.path.insert(0, str(REPO))

MEDIA = UPLOADS / "j2-video.mp4"
MEDIA_SECONDS = 720.0
SPAN = 1.2

OPENERS = [
    "我们先回到刚才那个问题。",
    "这一段的重点是转录的准确率。",
    "注意看时间轴上的这个位置。",
    "很多人第一次用都会卡在这一步。",
    "接下来讲一下导出格式的差别。",
    "这里有一个容易被忽略的细节。",
    "如果你只想要纯文本，选第二个。",
    "字幕文件和纯文本的换行规则不一样。",
    "我把速度调慢一点再演示一遍。",
    "这个按钮的位置在右上角。",
    "转录完成之后会自动生成章节。",
    "笔记是根据转录内容再总结一次的。",
    "问答可以直接引用某一句话。",
    "思维导图适合用来回顾整体结构。",
    "最后我们对比一下三种方案。",
    "补充一句，长视频建议分段处理。",
]


def make_segments(count: int) -> list[dict]:
    out = []
    t = 0.0
    for i in range(count):
        text = OPENERS[i % len(OPENERS)]
        if i % 7 == 3:
            text = text + "这一句稍微长一点，用来让阅读分段有机会在这里断开，也方便观察折叠与展开。"
        out.append({"start": round(t, 2), "end": round(t + SPAN, 2), "text": f"{text}（第 {i + 1} 句）"})
        t += SPAN
    return out


def make_chapters(total_seconds: float, n: int) -> list[dict]:
    step = total_seconds / n
    return [
        {
            "start": round(i * step, 1),
            "title": f"第 {i + 1} 节 · 转录流程要点",
            "summary": f"这一节讲第 {i + 1} 组要点：从音频提取到导出的关键取舍。",
        }
        for i in range(n)
    ]


def main() -> None:
    from videotranscriber.infrastructure import storage

    storage.init_db()
    if not MEDIA.is_file():
        raise SystemExit(f"缺少媒体文件 {MEDIA}，先用 ffmpeg 生成")

    user = storage.get_user_by_email("member-active-2@example.test")
    if not user:
        raise SystemExit("先跑 seed.py 建账号")

    long_segments = make_segments(600)
    short_segments = make_segments(24)

    plans = [
        {
            "id": "j2-video",
            "title": "边听边读 · 长转录（600 句 / 12 分钟）",
            "segments": long_segments,
            "chapters": make_chapters(MEDIA_SECONDS, 10),
            "summary_md": "## 概要\n\n这条任务用于验证详情页的边听边读主流程。\n\n- 播放跟随\n- 点句跳转\n- 转录内搜索\n",
            "translations": [f"[EN] line {i + 1}: back to the earlier question." for i in range(len(long_segments))],
            "translation_lang": "en",
            "translation_generation": "seedgen-j2-en-0001",
            "translation_visible": False,
        },
        {
            "id": "j2-short",
            "title": "边听边读 · 短转录（24 句）",
            "segments": short_segments,
            "chapters": [],
            "summary_md": "",
            "translations": [],
            "translation_lang": None,
            "translation_generation": None,
            "translation_visible": False,
        },
    ]

    for plan in plans:
        if storage.get_task(plan["id"]):
            storage.delete_task(plan["id"])
        storage.create_task({
            "owner_id": user["id"],
            "id": plan["id"],
            "title": plan["title"],
            "source_type": "upload",
            "source": "j2-video.mp4",
            "media_path": str(MEDIA),
            "status": "success",
            "progress": 100,
            "stage": "已完成",
            "duration": MEDIA_SECONDS,
            "language": "zh",
            "segments": plan["segments"],
            "chapters": plan["chapters"],
            "summary_md": plan["summary_md"],
            "translations": plan["translations"],
            "translation_lang": plan["translation_lang"],
            "translation_generation": plan["translation_generation"],
            "translation_visible": plan["translation_visible"],
            "completed_at": storage.now_iso(),
        })
        print(f"建好 {plan['id']}：{len(plan['segments'])} 句，章节 {len(plan['chapters'])}")

    print("媒体：", MEDIA, MEDIA.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
