#!/usr/bin/env python3
"""把 data/ai-timing.log 读成一句能下判断的结论。

用法：
    .venv/bin/python -m scripts.ai_timing_report                 # 读默认数据目录
    .venv/bin/python -m scripts.ai_timing_report 路径/ai-timing.log

日志由内容服务在 VIDEO_TRANSCRIBER_AI_TIMING=1 时追加，每行是
    时间  阶段标签  输入字符  输出字符  耗时秒  ok|fail
只有规模和耗时，没有任何转录内容、prompt 正文、密钥或地址。

要量准，按这个顺序做：
    1. .env 里加 VIDEO_TRANSCRIBER_AI_TIMING=1
    2. 先跑一遍串行基线：VIDEO_TRANSCRIBER_AI_PARALLEL=0，重启 worker，转一个长视频
    3. 记下本脚本输出，再把 VIDEO_TRANSCRIBER_AI_PARALLEL 去掉（默认并发 2），
       重启 worker，转同一个视频（先在「数据与空间」删掉上一次任务，避免命中证据缓存）
    4. 对比两次的「墙上时间」
"""
from __future__ import annotations

import os
import re
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

_STAGE = re.compile(r"^(语义分段|笔记证据|笔记综合|问答|翻译|连接测试)")


def _default_log() -> Path:
    root = Path(__file__).resolve().parents[1]
    return Path(os.getenv("VIDEO_TRANSCRIBER_DATA_DIR", root / "data")).resolve() / "ai-timing.log"


def _rows(path: Path) -> list[dict]:
    rows = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.split("\t")
        if len(parts) != 6:
            continue
        stamp, label, chars_in, chars_out, seconds, status = parts
        try:
            rows.append({
                "at": datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%S"),
                "label": label,
                "in": int(chars_in),
                "out": int(chars_out),
                "sec": float(seconds),
                "ok": status == "ok",
            })
        except ValueError:
            continue
    return rows


def _group(label: str) -> str:
    match = _STAGE.match(label)
    return match.group(1) if match else label.split()[0] if label.split() else "未标注"


def _fmt(seconds: float) -> str:
    if seconds < 60:
        return f"{seconds:.1f}s"
    return f"{int(seconds // 60)}m{int(seconds % 60):02d}s"


def main() -> int:
    path = Path(sys.argv[1]).expanduser() if len(sys.argv) > 1 else _default_log()
    if not path.is_file():
        print(f"没有找到计时日志：{path}")
        print("请先在 .env 里设置 VIDEO_TRANSCRIBER_AI_TIMING=1，重启 worker 后再跑一个视频。")
        return 1
    rows = _rows(path)
    if not rows:
        print(f"{path} 里没有可解析的记录。")
        return 1

    by_group: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        by_group[_group(row["label"])].append(row)

    total_sec = sum(row["sec"] for row in rows)
    wall = (max(row["at"] for row in rows) - min(row["at"] for row in rows)).total_seconds()
    failed = [row for row in rows if not row["ok"]]

    print(f"日志：{path}")
    print(f"记录：{len(rows)} 次调用，其中失败 {len(failed)} 次")
    print(f"耗时累加：{_fmt(total_sec)}    首尾墙上时间：{_fmt(wall)}")
    if wall > 0:
        ratio = total_sec / wall
        print(f"并行度：{ratio:.2f}x（接近 1 = 基本在排队串行；越大说明并发真的在起作用）")
    print()

    print(f"{'阶段':<10}{'次数':>6}{'总耗时':>10}{'中位':>9}{'最慢':>9}{'平均输入':>10}")
    for group, items in sorted(by_group.items(), key=lambda kv: -sum(r["sec"] for r in kv[1])):
        times = sorted(row["sec"] for row in items)
        median = times[len(times) // 2]
        avg_in = sum(row["in"] for row in items) // len(items)
        print(f"{group:<10}{len(items):>6}{_fmt(sum(times)):>10}{_fmt(median):>9}{_fmt(times[-1]):>9}{avg_in:>10}")
    print()

    hot = max(by_group.items(), key=lambda kv: sum(r["sec"] for r in kv[1]))
    hot_sec = sum(r["sec"] for r in hot[1])
    print(f"结论：时间主要花在「{hot[0]}」，{len(hot[1])} 次调用共 {_fmt(hot_sec)}"
          f"，占累加耗时的 {hot_sec / total_sec * 100:.0f}%。")
    if hot[0] == "语义分段":
        print("      语义分段目前仍是串行的。若这一项占比高，值得考虑把并发也扩展到分段窗口。")
    if failed:
        print(f"      有 {len(failed)} 次失败，先看失败原因再谈优化——失败会拖长总时间且照样计费。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
