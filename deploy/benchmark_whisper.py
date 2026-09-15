#!/usr/bin/env python3
"""转录引擎基准:在**你自己的真实音频**上决定用哪个模型/引擎。

为什么一定要用真实音频:公开榜单和模型卡的字错率来自 AISHELL/WenetSpeech 这类语料,
换成你的口音、录音设备和内容领域后排名经常反过来。合成语音和网上找的干净样本同样不作数。

用法(在项目根目录,**逐个跑**,内存数字才准):

    # 现状基线
    .venv/bin/python deploy/benchmark_whisper.py --file 测试音频.mp3 --model large-v3-turbo

    # 中文微调版(注意 --prompt '' ,这个模型自带标点,给 prompt 反而更差)
    .venv/bin/python deploy/benchmark_whisper.py --file 测试音频.mp3 \
        --model wolfofbackstreet/faster-whisper-belle-whisper-large-v3-turbo-zh-ct2-int8 \
        --prompt '' --word-timestamps on

    # SenseVoice(需先装 sherpa-onnx 并下载模型,见 --engine sensevoice 的报错提示)
    .venv/bin/python deploy/benchmark_whisper.py --file 测试音频.mp3 \
        --engine sensevoice --sensevoice-dir ~/sensevoice --vad ~/sensevoice/silero_vad.onnx

加 `--reference 参考文本.txt` 可以算字错率;没有参考文本时只报速度和内存,文本靠肉眼看。
建议准备 3~5 段 1~3 分钟的真实音频(讲座/访谈/带口音各一段),人工校对出参考文本。
"""
from __future__ import annotations

import argparse
import re
import resource
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

# 句读符号。全角半角都算,因为不同模型输出习惯不同。
SENTENCE_MARKS = "，。！？；：、,.!?;:"
# 算字错率前要去掉的字符:标点和空白本身不该计入识别错误。
IGNORED = SENTENCE_MARKS + "\"'“”‘’（）()《》〈〉【】…— \n\t"
_DIGITS = {"0": "零", "1": "一", "2": "二", "3": "三", "4": "四",
           "5": "五", "6": "六", "7": "七", "8": "八", "9": "九"}

SHERPA_HINT = """缺少 sherpa-onnx。安装并下载 SenseVoice 模型:

    .venv/bin/pip install sherpa-onnx
    mkdir -p ~/sensevoice && cd ~/sensevoice
    curl -LO https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2
    tar xjf sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2
    curl -LO https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx

注意必须用 2024-07-17 这个版本:2025-09-09 版不输出标点。"""


def peak_rss_mb() -> float:
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # Linux 单位是 KB,macOS 是字节
    return peak / 1024 if sys.platform.startswith("linux") else peak / (1024 * 1024)


def expand_itn(text: str) -> str:
    """把 `8%` 这类反向文本规范化写法还原成中文读法。

    不做这一步,字错率就会把「格式偏好」当成「识别错误」:同一段音频,
    输出「百分之八」和输出「8%」内容完全一样,但对着中文参考文本逐字比,
    后者凭空多出好几个错字,于是排名被记号习惯决定,而不是被听得准不准决定。
    """
    return re.sub(r"(\d+)%", lambda m: "百分之" + "".join(_DIGITS.get(c, c) for c in m.group(1)), text)


def normalize(text: str) -> str:
    return "".join(c for c in expand_itn(text) if c not in IGNORED)


def char_error_rate(reference: str, hypothesis: str) -> tuple[float, int, int]:
    """字符级编辑距离 / 参考字数。返回 (百分比, 错字数, 参考字数)。"""
    ref, hyp = normalize(reference), normalize(hypothesis)
    if not ref:
        return float("nan"), 0, 0
    previous = list(range(len(hyp) + 1))
    for i, ref_char in enumerate(ref, 1):
        current = [i]
        for j, hyp_char in enumerate(hyp, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1,
                               previous[j - 1] + (ref_char != hyp_char)))
        previous = current
    return previous[-1] / len(ref) * 100, previous[-1], len(ref)


def punctuation_density(text: str) -> float:
    """句读符号数 / 正文字数。太低说明这个模型基本不给标点,详情页会是一堵字墙。"""
    marks = sum(text.count(c) for c in SENTENCE_MARKS)
    return marks / max(len(normalize(text)), 1)


def probe_duration(path: str) -> float | None:
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=nk=1:nw=1", path],
            check=True, capture_output=True, text=True, timeout=60,
        )
        return float(result.stdout.strip())
    except (subprocess.SubprocessError, ValueError, FileNotFoundError):
        return None


def run_faster_whisper(args: argparse.Namespace) -> dict[str, Any]:
    from faster_whisper import WhisperModel

    t0 = time.time()
    model = WhisperModel(args.model, device="cpu", compute_type=args.compute_type,
                         cpu_threads=args.threads)
    load_seconds = time.time() - t0

    prompt = args.prompt.strip() or None
    if args.word_timestamps == "auto":
        want_words = bool(prompt)   # 与 services/transcription.py 现行行为一致
    else:
        want_words = args.word_timestamps == "on"

    t1 = time.time()
    raw, info = model.transcribe(
        args.file, language=None if args.language == "auto" else args.language,
        vad_filter=True, initial_prompt=prompt, word_timestamps=want_words,
        beam_size=args.beam_size,
    )
    segments = list(raw)
    elapsed = time.time() - t1
    words = [w for s in segments for w in (getattr(s, "words", None) or [])]
    return {
        "label": f"faster-whisper / {args.model}",
        "detail": (f"prompt={'有' if prompt else '无'} word_timestamps={'开' if want_words else '关'} "
                   f"beam={args.beam_size} threads={args.threads} compute={args.compute_type}"),
        "load_seconds": load_seconds,
        "elapsed": elapsed,
        "duration": info.duration,
        "language": info.language,
        "segments": len(segments),
        "words": len(words),
        "text": "".join(s.text for s in segments).strip(),
    }


def run_sensevoice(args: argparse.Namespace) -> dict[str, Any]:
    try:
        import numpy as np
        import sherpa_onnx
    except ImportError:
        raise SystemExit(SHERPA_HINT)

    model_dir = Path(args.sensevoice_dir).expanduser()
    model_path = model_dir / "model.int8.onnx"
    tokens_path = model_dir / "tokens.txt"
    vad_path = Path(args.vad).expanduser() if args.vad else model_dir / "silero_vad.onnx"
    for required in (model_path, tokens_path, vad_path):
        if not required.is_file():
            raise SystemExit(f"找不到 {required}\n\n{SHERPA_HINT}")

    t0 = time.time()
    recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(model_path), tokens=str(tokens_path),
        num_threads=args.threads, use_itn=bool(args.use_itn),
    )
    vad_config = sherpa_onnx.VadModelConfig()
    vad_config.silero_vad.model = str(vad_path)
    vad_config.silero_vad.threshold = args.vad_threshold
    vad_config.silero_vad.min_silence_duration = 0.25
    # SenseVoice 是非流式模型,一段喂太长会拖慢也会丢字;20 秒是 sherpa 示例的常用上限。
    vad_config.silero_vad.max_speech_duration = 20.0
    vad_config.sample_rate = 16000
    vad = sherpa_onnx.VoiceActivityDetector(vad_config, buffer_size_in_seconds=180)
    load_seconds = time.time() - t0

    # 与 Whisper 路径一致:交给 ffmpeg 解码,不额外引入音频库。
    pcm = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", args.file, "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
        check=True, capture_output=True,
    ).stdout
    samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    duration = len(samples) / 16000

    t1 = time.time()
    chunks: list[tuple[float, float, Any]] = []
    pad = int(args.vad_pad * 16000)

    def drain() -> None:
        # --vad-pad 只在前缘补留白,尾部不补。两条实测结论:
        #   1) 前后都补 0.5 秒,相邻段会把对方的头尾一起喂进来,输出重复内容,
        #      字错率从 4.8% 涨到 15%。所以尾部绝不能补。
        #   2) 只补前缘对「整句被 VAD 漏掉」没有用——漏掉的段压根没被检出,
        #      补的是别人的边界。真正管用的旋钮是 --vad-threshold(实测 0.5→0.2
        #      才让开头那句被检出来)。默认因此是 0,这个参数留着在真实音频上试。
        # 时间戳按 VAD 的原始边界报,不受 pad 影响,免得点击跳转落到上一句尾巴上。
        while not vad.empty():
            speech = vad.front
            begin_sample = speech.start
            end_sample = speech.start + len(speech.samples)
            padded = samples[max(0, begin_sample - pad):end_sample]
            chunks.append((begin_sample / 16000, end_sample / 16000,
                           np.asarray(padded, dtype=np.float32)))
            vad.pop()

    for offset in range(0, len(samples), 512):
        vad.accept_waveform(samples[offset:offset + 512])
        drain()
    vad.flush()
    drain()

    segments = []
    for begin, end, audio in chunks:
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, audio)
        recognizer.decode_stream(stream)
        text = stream.result.text.strip()
        if text:
            segments.append({"start": round(begin, 3), "end": round(end, 3), "text": text})
    elapsed = time.time() - t1

    return {
        "label": "sherpa-onnx / SenseVoice-Small int8",
        "detail": (f"use_itn={'开' if args.use_itn else '关'} threads={args.threads} "
                   f"vad_threshold={args.vad_threshold}"),
        "load_seconds": load_seconds,
        "elapsed": elapsed,
        "duration": duration,
        "language": "zh/auto",
        "segments": len(segments),
        "words": 0,
        "text": "".join(s["text"] for s in segments),
        "first_segments": segments[:3],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="转录引擎基准")
    parser.add_argument("--file", required=True, help="测试音频/视频路径")
    parser.add_argument("--engine", default="faster-whisper",
                        choices=["faster-whisper", "sensevoice"])
    parser.add_argument("--reference", help="人工校对的参考文本,给了才算字错率")
    parser.add_argument("--threads", type=int, default=2, help="推理线程数")
    parser.add_argument("--language", default="auto")
    # faster-whisper
    parser.add_argument("--model", default="small", help="模型名或 HF 仓库 id / 本地目录")
    parser.add_argument("--prompt", default="以下是普通话内容，请使用标点符号。",
                        help="initial_prompt(传空字符串关闭)")
    parser.add_argument("--word-timestamps", default="auto", choices=["auto", "on", "off"],
                        help="auto=跟随 prompt(现行行为)")
    parser.add_argument("--beam-size", type=int, default=1)
    parser.add_argument("--compute-type", default="int8")
    # sensevoice
    parser.add_argument("--sensevoice-dir", default="~/sensevoice")
    parser.add_argument("--vad", default=None, help="silero_vad.onnx 路径")
    parser.add_argument("--use-itn", type=int, default=1)
    parser.add_argument("--vad-threshold", type=float, default=0.5)
    parser.add_argument("--vad-pad", type=float, default=0.0,
                        help="每个 VAD 语音段前缘补多少秒再送去识别(只补前缘;实测默认 0 即可)")
    args = parser.parse_args()

    if not Path(args.file).is_file():
        raise SystemExit(f"找不到音频文件: {args.file}")

    result = run_sensevoice(args) if args.engine == "sensevoice" else run_faster_whisper(args)

    duration = result["duration"] or probe_duration(args.file) or 0.0
    ratio = result["elapsed"] / duration if duration else float("inf")
    text = result["text"]

    print(f"引擎/模型 = {result['label']}")
    print(f"参数     = {result['detail']}")
    print(f"加载耗时 = {result['load_seconds']:.1f}s (首次含下载)")
    print(f"音频时长 = {duration:.1f}s | 识别语言 = {result['language']}")
    print(f"转录耗时 = {result['elapsed']:.1f}s (约为音频时长的 {ratio:.3f} 倍)")
    print(f"峰值内存 ≈ {peak_rss_mb():.0f} MB")
    print(f"片段数   = {result['segments']}" + (f" | 词级时间戳 = {result['words']}" if result["words"] else ""))
    print(f"标点密度 = {punctuation_density(text):.3f}（低于 0.02 基本等于没标点）")

    if args.reference:
        reference = Path(args.reference).read_text(encoding="utf-8")
        rate, edits, ref_len = char_error_rate(reference, text)
        print(f"字错率   = {rate:.2f}% ({edits}/{ref_len} 字;已抵消 8% ↔ 百分之八 这类记号差异)")

    for segment in result.get("first_segments", [])[:3]:
        print(f"  [{segment['start']:.2f}s → {segment['end']:.2f}s] {segment['text'][:60]}")

    print("---- 转录开头 200 字 ----")
    print(text[:200])
    print()
    if ratio <= 0.5:
        print("结论参考:很快,并发槽可以开满,也有余量换更大的模型。")
    elif ratio <= 1.2:
        print("结论参考:接近实时,日常可用。")
    else:
        print(f"结论参考:偏慢(1 小时视频约需 {ratio:.1f} 小时),建议换小一号模型或换引擎。")
    print("提醒:单段音频的字错率差几个字没有意义,至少跑 3~5 段真实音频再比。")


if __name__ == "__main__":
    main()
