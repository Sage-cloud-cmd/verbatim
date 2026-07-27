#!/usr/bin/env python3
"""服务器转录速度基准:决定该用 small 还是 large-v3-turbo。

用法(在项目根目录,逐个模型跑,内存统计才准):
    .venv/bin/python deploy/benchmark_whisper.py --file 你的测试音频.mp3 --model small
    .venv/bin/python deploy/benchmark_whisper.py --file 你的测试音频.mp3 --model large-v3-turbo

建议用一段 1~3 分钟、说话清楚的真实音频(scp 上传到服务器)。
"""
from __future__ import annotations

import argparse
import resource
import sys
import time


def peak_rss_mb() -> float:
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # Linux 单位是 KB,macOS 是字节
    return peak / 1024 if sys.platform.startswith("linux") else peak / (1024 * 1024)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--file", required=True, help="测试音频/视频路径")
    parser.add_argument("--model", default="small", help="模型名,如 small / large-v3-turbo")
    parser.add_argument("--prompt", default="以下是普通话内容，请使用标点符号。", help="initial_prompt(空字符串=关闭)")
    args = parser.parse_args()

    from faster_whisper import WhisperModel

    print(f"模型 = {args.model}")
    t0 = time.time()
    model = WhisperModel(args.model, device="cpu", compute_type="int8")
    load_seconds = time.time() - t0
    print(f"加载耗时 = {load_seconds:.1f}s (首次含下载)")

    prompt = args.prompt.strip() or None
    t1 = time.time()
    segments, info = model.transcribe(
        args.file, language=None, vad_filter=True,
        initial_prompt=prompt, word_timestamps=bool(prompt),
    )
    seg_list = list(segments)
    transcribe_seconds = time.time() - t1

    text = "".join(s.text for s in seg_list).strip()
    ratio = transcribe_seconds / info.duration if info.duration else float("inf")
    print(f"音频时长 = {info.duration:.1f}s | 识别语言 = {info.language}")
    print(f"转录耗时 = {transcribe_seconds:.1f}s (约为音频时长的 {ratio:.2f} 倍)")
    print(f"峰值内存 ≈ {peak_rss_mb():.0f} MB")
    print(f"片段数 = {len(seg_list)}")
    print("---- 转录开头 200 字 ----")
    print(text[:200])
    print()
    if ratio <= 0.5:
        print("结论参考:很快,可以考虑更大的模型换质量。")
    elif ratio <= 1.2:
        print("结论参考:接近实时,日常可用。")
    else:
        print(f"结论参考:偏慢(1 小时视频约需 {ratio:.1f} 小时),建议换小一号模型。")


if __name__ == "__main__":
    main()
