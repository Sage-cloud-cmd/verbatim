"""AI-assisted notes, questions, translation, and export implementation."""

from __future__ import annotations

import json
import hashlib
import os
import re
import socket
import threading
import time
import urllib.error
import urllib.request
from collections import Counter
from contextvars import ContextVar
from pathlib import Path
from typing import Any, Callable, Optional

from videotranscriber.infrastructure.http_limits import OUTBOUND_UA as _OUTBOUND_UA, read_limited
from videotranscriber.services.model_urls import validate_base_url


class AIServiceError(Exception):
    """An expected, safe AI-provider failure."""


# ---------------------------------------------------------------------------
# 调用计时(默认关闭)。
# AI 阶段的总耗时几乎完全由「串行往返次数 × 每次往返延迟」决定,而这两个量光看代码
# 只能估。打开 VIDEO_TRANSCRIBER_AI_TIMING=1 后,每次 API 调用会往
# <数据目录>/ai-timing.log 追加一行:时间、阶段标签、输入/输出字符数、耗时、是否成功。
# 只记规模与耗时,不记任何转录内容、prompt 正文、密钥或地址。
# ---------------------------------------------------------------------------

_timing_label: ContextVar[str] = ContextVar("ai_timing_label", default="未标注")
_timing_lock = threading.Lock()


def _timing_enabled() -> bool:
    return os.getenv("VIDEO_TRANSCRIBER_AI_TIMING", "").strip().lower() in {"1", "true", "yes", "on"}


def _timing_path() -> Path:
    root = Path(__file__).resolve().parents[2]
    return Path(os.getenv("VIDEO_TRANSCRIBER_DATA_DIR", root / "data")).resolve() / "ai-timing.log"


def _record_call(label: str, seconds: float, chars_in: int, chars_out: int, ok: bool) -> None:
    if not _timing_enabled():
        return
    line = "\t".join((
        time.strftime("%Y-%m-%dT%H:%M:%S"), label.replace("\t", " ")[:80],
        str(int(chars_in)), str(int(chars_out)), f"{seconds:.2f}", "ok" if ok else "fail",
    ))
    try:
        path = _timing_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        with _timing_lock, path.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")
    except OSError:
        pass  # 计时是诊断辅助,绝不能因为写不进文件而影响转录本身


class timing_label:
    """Tag every AI call made inside this block, so the log shows which stage paid the cost."""

    def __init__(self, label: str) -> None:
        self.label = label
        self._token = None

    def __enter__(self) -> "timing_label":
        self._token = _timing_label.set(self.label)
        return self

    def __exit__(self, *exc_info: Any) -> None:
        if self._token is not None:
            _timing_label.reset(self._token)


def _timestamp(seconds: float) -> str:
    total = max(0, int(seconds))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}"


def _clean_segments(segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cleaned = []
    for segment in segments:
        text = " ".join(str(segment.get("text", "")).split())
        try:
            start = max(0.0, float(segment.get("start", 0)))
            end = max(start, float(segment.get("end", start)))
        except (TypeError, ValueError):
            continue
        if text:
            cleaned.append({"start": start, "end": end, "text": text})
    return sorted(cleaned, key=lambda item: (item["start"], item["end"]))


_DEEPLINK_TYPES = {"bilibili", "youtube", "douyin", "xiaoe"}
# 只匹配还没带链接的 [mm:ss]/[HH:MM:SS](后面不能紧跟"(",防止二次加链)
_TS_LINK_RE = re.compile(r"\[(\d{1,2}:\d{2}(?::\d{2})?)\](?!\()")


def origin_deeplink(item: dict[str, Any], seconds: float | None = None) -> str | None:
    """原站深链:B站/YouTube 支持 t= 秒级定位;抖音无公开定位参数,退回原链接。
    深链是普通超链接(新标签页打开原站),不是 iframe、不依赖本地媒体。"""
    source = str(item.get("source") or "").strip()
    if not source or item.get("source_type") not in _DEEPLINK_TYPES:
        return None
    if seconds is None:
        return source
    stamp = max(0, int(seconds))
    separator = "&" if "?" in source else "?"
    if item.get("source_type") == "bilibili":
        return f"{source}{separator}t={stamp}"
    if item.get("source_type") == "youtube":
        return f"{source}{separator}t={stamp}s"
    return source


def _ts_seconds(stamp: str) -> int:
    total = 0
    for part in stamp.split(":"):
        total = total * 60 + int(part)
    return total


def link_timestamps(markdown: str, item: dict[str, Any]) -> str:
    """把笔记正文里的 [mm:ss] 变成指向原站对应秒的 markdown 链接(仅平台任务)。"""
    if origin_deeplink(item) is None:
        return markdown
    return _TS_LINK_RE.sub(
        lambda m: f"[{m.group(1)}]({origin_deeplink(item, _ts_seconds(m.group(1)))})", markdown
    )


# ---- 阅读分段 v3:类 Knuth–Plass 全局最优断段(与前端 frontend/src/transcript/grouping.ts 逻辑镜像) ----
_PARA_TARGET_SECONDS = 45.0   # 理想段长(参考站实测均值≈54s,我们取稍紧的 45s)
_PARA_TARGET_WEIGHT = 320.0   # 理想阅读量(中文字符=1,拉丁单词=2,防中英混排误切)
_PARA_HARD_SECONDS = 95.0
_PARA_HARD_WEIGHT = 650.0
_PARA_BLOCK_GAP = 6.0         # 超长停顿:先切成独立块,块内再做 DP
_END_STRONG = "？?！!…"
_END_MED = "。."
_END_WEAK = "，,、;；"
_TRANSITIONS = (
    "所以", "但是", "不过", "接下来", "接着", "首先", "其次", "再来", "最后", "总结一下",
    "另外", "回到", "我们再", "我们来", "第二", "第三", "换句话说", "举个例子", "比如说",
    "OK", "Okay", "So ", "Now ", "But ", "Next ", "First", "Finally", "Let's",
)


def _reading_weight(text: str) -> float:
    """中英混排的阅读量:CJK 字符计 1,拉丁/数字单词计 2(英文 300 字符≠中文 300 字)。"""
    cjk = len(re.findall(r"[一-鿿]", text))
    words = len(re.findall(r"[A-Za-z0-9]+", text))
    return float(cjk + 2 * words)


def _boundary_reward(tail: str, gap: float, next_text: str) -> float:
    """断点质量:问句>句号>逗号;停顿越长越该断;下一句是转折词=语义换段信号。"""
    if tail and tail in _END_STRONG:
        punct = 5.0
    elif tail and tail in _END_MED:
        punct = 2.5
    elif tail and tail in _END_WEAK:
        punct = 0.8
    else:
        punct = 0.0
    reward = punct + 1.5 * min(max(gap, 0.0), 4.0)
    if next_text and next_text.lstrip(' "“”「」『』').startswith(_TRANSITIONS):
        reward += 2.0
    return reward


def _segment_block(block: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """块内动态规划:成本=长度偏离目标的平方惩罚+孤儿短段罚分-断点奖励,全局最优。"""
    n = len(block)
    starts = [float(s.get("start") or 0) for s in block]
    ends = [float(s.get("end") or starts[i]) for i, s in enumerate(block)]
    texts = [str(s.get("text") or "").strip() for s in block]
    weights = [_reading_weight(t) for t in texts]
    best = [0.0] + [float("inf")] * n
    cut = [0] * (n + 1)
    for i in range(1, n + 1):
        weight = 0.0
        for j in range(i - 1, -1, -1):
            weight += weights[j]
            duration = ends[i - 1] - starts[j]
            if duration > 110 and i - j > 1:
                break
            size = max(duration / _PARA_TARGET_SECONDS, weight / _PARA_TARGET_WEIGHT)
            cost = 12.0 * (size - 1.0) ** 2
            if size < 0.35 and not (j == 0 and i == n):
                cost += 6.0
            if duration > _PARA_HARD_SECONDS or weight > _PARA_HARD_WEIGHT:
                cost += 999.0
            if i < n:
                cost -= _boundary_reward(texts[i - 1][-1:], starts[i] - ends[i - 1], texts[i])
            if best[j] + cost < best[i]:
                best[i] = best[j] + cost
                cut[i] = j
    bounds: list[tuple[int, int]] = []
    i = n
    while i > 0:
        bounds.append((cut[i], i))
        i = cut[i]
    return [
        {"start": starts[j], "text": " ".join(t for t in texts[j:i] if t)}
        for j, i in reversed(bounds)
    ]


def group_segments_for_reading(segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """把逐句片段合并成阅读段落(仅展示用;存储与 srt/vtt 字幕保持逐句精度)。
    v3:先按超长停顿(>6s)切块,块内用类 Knuth–Plass 动态规划选全局最优分法——
    断点自动落在问句/句号/停顿/转折词处,段长围绕 45s 自然浮动,不产生孤儿短段。"""
    blocks: list[list[dict[str, Any]]] = []
    cur: list[dict[str, Any]] = []
    prev_end = 0.0
    for seg in segments:
        start = float(seg.get("start") or 0)
        if cur and start - prev_end > _PARA_BLOCK_GAP:
            blocks.append(cur)
            cur = []
        cur.append(seg)
        prev_end = float(seg.get("end") or start)
    if cur:
        blocks.append(cur)
    paras: list[dict[str, Any]] = []
    for block in blocks:
        paras.extend(_segment_block(block))
    return paras


_SEMANTIC_PARA_SYSTEM = (
    "你是转录编辑。给定带编号和时间戳的转录句子,按话题与语义把它们分成阅读段落。"
    "只返回一个 JSON 整数数组:每个元素是一个段落第一句的编号。"
    "要求:必须包含 0;严格递增;不得超出最大编号;段落通常覆盖 30~90 秒;"
    "明显换话题处、提出问题后开始回答处必须分段。除 JSON 数组外不要输出任何内容。"
)


def semantic_paragraphs(segments: list[dict[str, Any]], ai_config: dict[str, str] | None, batch_size: int = 80, on_window=None) -> list[int]:
    """真语义分段:让 LLM 只挑「每段第一句的编号」,一个字都不改——时间戳与文本全程
    由本地代码掌控,幻觉零风险。超长转录按 batch_size 分窗独立处理后拼接。

    batch_size 默认 80:一口喂 240 句会让思考型模型憋到超时(0.7.2 真实翻车)。
    on_window(done, total) 每完成一窗回调一次,供流水线上报真实进度。"""
    total = len(segments)
    if total == 0:
        raise AIServiceError("没有可分段的转录")
    boundaries: list[int] = []
    windows = range(0, total, batch_size)
    for window_index, base in enumerate(windows):
        window = segments[base : base + batch_size]
        lines = "\n".join(
            f"{i}|{_timestamp(float(s.get('start') or 0))}|{str(s.get('text') or '').strip()}"
            for i, s in enumerate(window)
        )
        got: list[int] | None = None
        for attempt in range(2):
            system = _SEMANTIC_PARA_SYSTEM if attempt == 0 else _SEMANTIC_PARA_SYSTEM + " 再次强调:只输出一个 JSON 整数数组。"
            with timing_label(f"语义分段 窗口{window_index + 1}/{len(windows)}" + ("(重试)" if attempt else "")):
                raw = _api_request(system, f"共 {len(window)} 句(编号 0~{len(window) - 1}):\n{lines}", ai_config)
            data = _extract_json_array(raw)
            if isinstance(data, list):
                clean = sorted({
                    int(x) for x in data
                    if isinstance(x, (int, float)) and not isinstance(x, bool) and 0 <= int(x) < len(window)
                })
                if clean:
                    got = clean
                    break
        if got is None:
            raise AIServiceError("AI 未返回有效的分段编号")
        if got[0] != 0:
            got = [0] + got
        boundaries.extend(base + g for g in got)
        if on_window:
            on_window(window_index + 1, len(windows))
    return sorted(set([0] + boundaries))


_TERM_CORRECTION_SYSTEM = """你是语音转录的术语校对器。输入是一段中文视频的自动转录，按句编号；部分句子下方附有另一个识别引擎对同一时间段的结果（记作「参考」）。两个引擎会在不同的地方出错。

你的唯一任务：找出被识别错的英文单词、技术术语、产品名、文件名、代码标识符，给出更正。

规则：
1. 只修正英文、术语、产品名、文件名、代码标识符。普通中文词语即使有错别字也不要改。
2. 如果某个汉字或中文片段明显是英文术语的误识别（技术名词被听成了同音汉字），可以把它改成英文术语。
3. 没有把握就不改。宁可漏改，不可错改。不要添加原文没有说过的内容，不要删除内容。
4. 结合上下文和「参考」判断：两个引擎的结果放在一起，通常能看出说话人原本说的词。
5. 更正后使用该术语的通行写法（例如 JavaScript、MySQL、package.json 这种大小写与拼写）。
6. from 必须是该句原文中逐字出现、且只出现一次的片段；如果目标片段太短会重复出现，就连带前后几个字一起写进 from 和 to。

只输出一个 JSON 数组，每项形如 {"i": 句号, "from": "原文片段", "to": "更正后"}。没有需要修改的就输出 []。不要输出任何解释。"""

_TERM_CJK = re.compile(r"[㐀-鿿豈-﫿　-〿＀-￯]")


def _term_change_core(before: str, after: str) -> tuple[str, str, int, int]:
    left = 0
    while left < min(len(before), len(after)) and before[left] == after[left]:
        left += 1
    right = 0
    while (right < min(len(before) - left, len(after) - left)
           and before[len(before) - right - 1] == after[len(after) - right - 1]):
        right += 1
    stop = len(after) - right
    return before[left:len(before) - right], after[left:stop], left, stop


def _valid_term_change(before: str, after: str, text: str, reference: str, next_text: str) -> bool:
    # Apply the handoff's local rules to the current sentence, after earlier edits.
    if text.count(before) != 1:
        return False
    old_core, new_core, left, stop = _term_change_core(before, after)
    if len(before) > 24 or len(old_core) > 12 or len(new_core) > 40:
        return False
    if not after.strip() or (not new_core and _TERM_CJK.search(old_core)):
        return False
    next_word = re.match(r"[A-Za-z0-9]+", next_text)
    if before.endswith(".") and next_word and new_core.endswith(next_word.group()):
        return False
    non_space = [char for char in new_core if not char.isspace()]
    if non_space and sum(bool(_TERM_CJK.fullmatch(char)) for char in non_space) / len(non_space) > 0.2:
        candidates = (after, new_core, after[max(0, left - 1):stop], after[left:stop + 1])
        if not any(len(candidate) >= 2 and candidate in reference for candidate in candidates):
            return False
    return True


def correct_transcript_terms(
    title: str, segments: list[dict[str, Any]], ai_config: dict[str, str] | None,
    reference_segments: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], int]:
    """Correct terms in 80-sentence windows; timestamps stay entirely local.

    Work on copies so a failed later window cannot leak partial corrections into
    the caller's original transcript. The pipeline handles AIServiceError softly.
    """
    corrected = [dict(segment) for segment in segments]
    references = sorted(reference_segments or [], key=lambda segment: segment["start"])
    reference_texts = [
        "".join(reference["text"] for reference in references
                if reference["start"] < segment["end"] and reference["end"] > segment["start"])
        for segment in segments
    ]
    applied: list[dict[str, Any]] = []
    rejected = 0
    for base in range(0, len(segments), 80):
        window = corrected[base:base + 80]
        lines = [f"视频标题：{title}", f"共 {len(window)} 句（编号 0~{len(window) - 1}）："]
        previous_reference = ""
        for i, segment in enumerate(window):
            minutes, seconds = divmod(max(0, int(segment["start"])), 60)
            lines.append(f"{i}|{minutes:02d}:{seconds:02d}|{segment['text']}")
            reference = reference_texts[base + i]
            if reference:
                lines.append("   参考：" + ("同上" if reference == previous_reference else reference))
            previous_reference = reference
        data = None
        for attempt in range(2):
            with timing_label(f"术语校正 窗口{base // 80 + 1}" + ("(重试)" if attempt else "")):
                raw = _api_request(_TERM_CORRECTION_SYSTEM, "\n".join(lines), ai_config)
            data = _extract_json_array(raw)
            if isinstance(data, list):
                break
        if data is None:
            raise AIServiceError("AI 未返回有效的术语校正数组")
        counts = [0] * len(window)
        for change in data:
            if not isinstance(change, dict):
                rejected += 1
                continue
            i, before, after = change.get("i"), change.get("from"), change.get("to")
            if (type(i) is not int or not 0 <= i < len(window)
                    or not isinstance(before, str) or not isinstance(after, str)):
                rejected += 1
                continue
            segment = window[i]
            next_text = corrected[base + i + 1]["text"] if base + i + 1 < len(corrected) else ""
            if counts[i] >= 6 or not _valid_term_change(
                before, after, segment["text"], reference_texts[base + i], next_text,
            ):
                rejected += 1
                continue
            segment["text"] = segment["text"].replace(before, after, 1)
            counts[i] += 1
            applied.append({"start": segment["start"], "from": before, "to": after})
    return corrected, applied, rejected


def reading_paragraphs(item: dict[str, Any]) -> list[dict[str, Any]]:
    """阅读段落:任务里存了 AI 语义断点(paragraphs=每段首句下标)就按断点分,
    否则退回启发式 DP(group_segments_for_reading)。前端 groupSegments 同此优先级。"""
    segments = list(item.get("segments") or [])
    stored = item.get("paragraphs")
    if isinstance(stored, list) and stored and segments:
        try:
            idxs = sorted({int(i) for i in stored if 0 <= int(i) < len(segments)})
        except (TypeError, ValueError):
            idxs = []
        if idxs:
            if idxs[0] != 0:
                idxs = [0] + idxs
            paras: list[dict[str, Any]] = []
            for pos, begin in enumerate(idxs):
                end = idxs[pos + 1] if pos + 1 < len(idxs) else len(segments)
                chunk = segments[begin:end]
                if not chunk:
                    continue
                text = " ".join(str(s.get("text") or "").strip() for s in chunk if str(s.get("text") or "").strip())
                paras.append({"start": float(chunk[0].get("start") or 0), "text": text})
            if paras:
                return paras
    return group_segments_for_reading(segments)


def _keywords(segments: list[dict[str, Any]], limit: int = 8) -> list[str]:
    text = " ".join(item["text"] for item in segments).lower()
    words = re.findall(r"[a-z0-9][a-z0-9_-]{2,}|[\u4e00-\u9fff]{2,6}", text)
    stop = {"这个", "那个", "我们", "你们", "他们", "然后", "就是", "可以", "以及", "一个", "the", "and", "that", "with", "from"}
    counts = Counter(word for word in words if word not in stop)
    return [word for word, _ in sorted(counts.items(), key=lambda pair: (-pair[1], pair[0]))[:limit]]


_NOTES_RULES = (
    "输出要求(务必遵守):\n"
    "1. 用多级 Markdown 标题组织(## 主干、### 分支),不要写成一层要点罗列。\n"
    "2. 开头先写一段 3~5 句的「内容总结」,说清这个视频到底讲了什么、结论是什么。\n"
    "3. **凡是出现并列比较的内容(多个方案/工具/框架/维度/优缺点),必须输出 Markdown 表格**,"
    "表头用比较维度,不要用长段落描述对比关系。\n"
    "4. 必须覆盖全片:结尾部分的内容同样要写进来,不能只详写开头。\n"
    # ⚠ 「只标一个」这三个字是必需的:不写死,模型会把一条结论的全部证据并排列出来
    #    (线上实测一句话后面挂 [00:00][00:18],甚至三个),读者根本看不出该点哪一个。
    #    时间戳在这里只有一个用途——跳到这条内容开始的地方。
    "5. 每条要点或结论**只标一个**时间点,写在句末的方括号里([mm:ss] 或 [h:mm:ss]),"
    "取这条内容在视频里**开始**的那一刻;不要在同一处并排列出多个时间点。"
    "一条内容跨了好几处时,拆成多条,各自标各自的起点。时间必须取自给定转录,不得编造。\n"
    "6. 只用转录里出现过的信息;转录没讲的,写「转录中未提及」,绝不脑补。\n"
    "7. 用中文书写(转录为外语时也用中文归纳),术语保留原文。\n"
)

SUMMARY_TEMPLATES = {
    "general": {
        "system": "你是资深的内容编辑,把视频转录整理成一份别人看了就不必再看视频的结构化笔记。"
                  "信息密度要高:能用表格就不用段落,能给结论就不含糊。只依据给定转录,不得补充转录之外的事实。",
        "overview": "概览", "points": "要点", "keywords": "关键词",
    },
    "meeting": {
        "system": "你是会议纪要助手,把转录整理成可执行的纪要:会议概览、讨论要点、"
                  "**行动项(用表格:事项/负责人/时间点)**、关键结论与待定问题。"
                  "只依据给定转录;转录里没有的信息写明「转录中未提及」,绝不编造。",
        "overview": "会议概览", "points": "讨论要点", "keywords": "关键词",
    },
    "study": {
        "system": "你是学习笔记助手,把转录整理成可复习的笔记:主题概览、核心知识点(分层展开)、"
                  "**概念/方法对比表**、重点术语表、易混淆点。只依据给定转录,不得补充转录之外的事实。",
        "overview": "内容概览", "points": "核心知识点", "keywords": "重点术语",
    },
}


def local_notes(title: str, segments: list[dict[str, Any]], chapter_seconds: float = 180.0, template: str = "general") -> dict[str, Any]:
    tpl = SUMMARY_TEMPLATES.get(template) or SUMMARY_TEMPLATES["general"]
    clean = _clean_segments(segments)
    if not clean:
        raise ValueError("当前任务没有可总结的转录片段")
    groups: list[list[dict[str, Any]]] = []
    for segment in clean:
        if not groups or segment["start"] - groups[-1][0]["start"] >= chapter_seconds:
            groups.append([segment])
        else:
            groups[-1].append(segment)
    chapters = []
    for index, group in enumerate(groups, 1):
        first = group[0]
        heading = first["text"][:36].rstrip("，。,.!?！？ ") or f"章节 {index}"
        chapters.append({
            "title": heading,
            "start": first["start"],
            "end": group[-1]["end"],
            "summary": " ".join(item["text"] for item in group)[:240],
        })
    points = clean[: min(6, len(clean))]
    keyword_list = _keywords(clean)
    lines = [f"# {title or '转录总结'}", "", f"## {tpl['overview']}", f"共 {len(clean)} 个转录片段，覆盖 {_timestamp(clean[0]['start'])}–{_timestamp(clean[-1]['end'])}。", "", f"## {tpl['points']}"]
    lines.extend(f"- [{_timestamp(item['start'])}] {item['text']}" for item in points)
    lines.extend(["", "## 时间轴"])
    lines.extend(f"- **{_timestamp(ch['start'])}–{_timestamp(ch['end'])} · {ch['title']}**：{ch['summary']}" for ch in chapters)
    lines.extend(["", f"## {tpl['keywords']}", "、".join(keyword_list) if keyword_list else "未提取到关键词"])
    return {"chapters": chapters, "summary_md": "\n".join(lines), "keywords": keyword_list, "mode": "local", "template": template, "notice": "使用确定性本地算法生成（未调用 AI API）"}


def classify_notes_summary(title: str, segments: list[dict[str, Any]], summary_md: str) -> str:
    """识别笔记正文的来源，不新增数据库状态，也不猜测用户编辑过的内容。

    旧版本在 AI 请求失败时会把 ``local_notes`` 的机械稿直接存进 ``summary_md``，
    详情页因此误把它当成真正的 AI 笔记，思维导图也继续放大了这份低质量输入。
    本地稿是完全确定性的，所以只做逐模板的精确比较；任何手工改动都归入
    ``ai_or_edited``，避免误伤用户内容。
    """
    value = str(summary_md or "").strip()
    if not value:
        return "none"
    for template in SUMMARY_TEMPLATES:
        try:
            if value == local_notes(title, segments, template=template)["summary_md"].strip():
                return "local_fallback"
        except ValueError:
            break
    return "ai_or_edited"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # 禁止跟随 3xx 重定向,防 base_url 经 302 跳内网(SSRF)


def _content_text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "".join(
            str(item.get("text") or "") if isinstance(item, dict) else str(item or "")
            for item in value
        )
    return ""


def _redact_ai_key(text: str, key: str = "") -> str:
    """Remove the actual request credential before any truncation or whitespace cleanup."""
    return text.replace(key, "[redacted]") if key else text


def _provider_error_text(error: Any, key: str = "") -> str:
    """把上游 SSE 里的 error 事件压成一句可读的原因，**只取 message/code 两个字段**。

    整包回显是危险的：中转站会把上游请求（含 Authorization 回声）塞进 error 里。
    """
    if isinstance(error, dict):
        message = " ".join(_redact_ai_key(str(error.get("message") or ""), key).split())[:200]
        code = " ".join(_redact_ai_key(str(error.get("code") or error.get("type") or ""), key).split())[:60]
        if message and code and code not in message:
            return f"{message}（{code}）"
        return message or code
    return " ".join(_redact_ai_key(str(error or ""), key).split())[:200]


def _streamed_chat_content(response: Any, total_timeout: float, on_delta: Callable[[str], None] | None = None, *, key: str = "") -> str:
    """Read OpenAI-compatible SSE without persisting reasoning or provider metadata.

    ⚠ 上游中断时**不丢已经收到的正文**。实测（2026-09-15，共享 AI 走某中转站的
    Gemini 通路）：同一份笔记提示词每次都在 ~2.4k 字符处以
    `upstream_error / protocol_error` 结束，从不发 `[DONE]`——旧实现在这里直接抛错，
    于是一份已经写完、质检也过得了的笔记被整份扔掉，用户看到的是「还没有 AI 笔记」。
    正文是不是完整由调用方判断（笔记有 `_notes_quality_problem` 这道闸），
    这里只负责如实交出「收到了什么 + 上游说了什么」。
    流式问答（`on_delta`）不适用：那半截答案已经逐字送到用户眼前了，
    必须照旧抛错走降级，否则会把半句话当成完整回答留在对话里。
    """
    started = time.monotonic()
    parts: list[str] = []
    finished = False
    provider_error = ""
    while True:
        if time.monotonic() - started > total_timeout:
            raise AIServiceError(f"AI API 总耗时超过 {int(total_timeout)} 秒，本次已停止")
        raw = response.readline(_MAX_AI_LINE_BYTES)
        if not raw:
            break
        line = raw.decode("utf-8", "replace").strip()
        if not line or line.startswith(":") or not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            finished = True
            break
        try:
            payload = json.loads(data)
        except (ValueError, json.JSONDecodeError):
            continue
        if isinstance(payload, dict) and payload.get("error"):
            provider_error = _provider_error_text(payload["error"], key)
            break
        try:
            choice = payload["choices"][0]
        except (KeyError, IndexError, TypeError):
            # Some reasoning models emit usage/heartbeat events without choices.
            continue
        if isinstance(choice, dict) and choice.get("finish_reason"):
            finished = True
        delta = choice.get("delta") if isinstance(choice, dict) else None
        message = choice.get("message") if isinstance(choice, dict) else None
        piece = _content_text((delta or {}).get("content")) or _content_text((message or {}).get("content"))
        if piece:
            parts.append(piece)
            if on_delta:
                on_delta("".join(parts))
    content = "".join(parts).strip()
    if not finished and (on_delta or not content):
        # ⚠ 这两句的前缀被 _question_fallback_reason 按子串匹配，改文案要同步那边。
        if provider_error:
            raise AIServiceError(f"AI API 流式返回错误：{provider_error}")
        raise AIServiceError("AI API 流式连接中断，本次回答未完成")
    return content


def _api_request(system: str, user: str, ai_config: dict[str, str] | None = None,
                 on_delta: Callable[[str], None] | None = None) -> str:
    """Time every provider round trip, then delegate.

    The wrapper exists so the log covers *all* call sites (notes, paragraphs, questions,
    translation) without each of them remembering to measure.
    """
    started = time.monotonic()
    try:
        result = _api_request_uncounted(system, user, ai_config, **({"on_delta": on_delta} if on_delta else {}))
    except Exception:
        _record_call(_timing_label.get(), time.monotonic() - started, len(system) + len(user), 0, False)
        raise
    _record_call(_timing_label.get(), time.monotonic() - started, len(system) + len(user), len(result), True)
    return result


_MAX_AI_RESPONSE_BYTES = 8 * 1024 * 1024
_MAX_AI_LINE_BYTES = 1024 * 1024


def _checked_base(value: str | None) -> str:
    """发送 Key 前再校验一次接口地址；保存时校验过也不能省（旧数据、请求头 BYOK）。"""
    try:
        return validate_base_url((value or "").strip()) or "https://api.openai.com/v1"
    except ValueError:
        raise AIServiceError("AI 接口地址无效或指向本机/内网") from None


def _api_request_uncounted(system: str, user: str, ai_config: dict[str, str] | None = None,
                           on_delta: Callable[[str], None] | None = None) -> str:
    """调用 OpenAI 兼容接口。ai_config 必须已经过用户配置及共享权限解析；这里不读取全站凭据。

    自带 key 只在本次请求内存中使用:不落库、不写日志、异常信息不含凭据。
    """
    config = ai_config or {}
    key = (config.get("key") or "").strip()
    if not key:
        raise AIServiceError("未配置 AI API（可返回首页，在侧栏「AI 设置」中填写个人 Key）")
    base = _checked_base(config.get("base_url"))
    model = (config.get("model") or "gpt-4o-mini").strip()
    stream = str(config.get("_stream") or "").lower() in {"1", "true", "yes", "on"}
    try:
        timeout = max(0.1, min(float(os.getenv("AI_TIMEOUT_SECONDS", "30")), 180.0))
    except ValueError:
        timeout = 30.0
    try:
        total_timeout = max(timeout, min(float(os.getenv("AI_TOTAL_TIMEOUT_SECONDS", str(max(180.0, timeout * 2)))), 600.0))
    except ValueError:
        total_timeout = max(180.0, timeout * 2)
    payload = {"model": model, "temperature": 0, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
    if stream:
        payload["stream"] = True
    body = json.dumps(payload).encode()
    request = urllib.request.Request(f"{base}/chat/completions", data=body, headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "User-Agent": _OUTBOUND_UA}, method="POST")
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=timeout) as response:
            headers = getattr(response, "headers", None)
            content_type = str(headers.get("content-type") or "").lower() if headers is not None else ""
            if stream and "text/event-stream" in content_type:
                return _streamed_chat_content(response, total_timeout, on_delta, key=key)
            # 非流式整段读取也要有总时长和大小上限：worker 会调用用户自选的接口。
            response_payload = json.loads(read_limited(response, max_bytes=_MAX_AI_RESPONSE_BYTES,
                                                       deadline=time.monotonic() + total_timeout))
        return _content_text(response_payload["choices"][0]["message"]["content"]).strip()
    # ⚠ 下面这几条消息的措辞被 _question_fallback_reason 按子串匹配，用来给问答降级
    #   分类出「可行动的原因」。改文案就要同步改那边，否则会静默退回泛化的兜底文案：
    #   pytest 不会红（那边的用例注入的是自己的字符串），只有浏览器探针
    #   scripts/ux-harness/probes/a1-workspace.mjs 走真实 401/429 时才看得出来。
    #   A2 流式中断/格式不完整目前归到该函数的通用服务不可用分支；细分时同步两处。
    except (TimeoutError, socket.timeout) as exc:  # Python 3.9 的 socket.timeout 还不是 TimeoutError,必须双写
        if stream:
            raise AIServiceError(f"AI API 连续 {int(timeout)} 秒没有返回数据，本次已停止") from None
        raise AIServiceError(f"AI API 超时（{int(timeout)} 秒无响应）：站点太慢或不可达") from None
    except urllib.error.HTTPError as exc:
        raise AIServiceError(f"AI API 返回 HTTP {exc.code}（返回首页，到「AI 设置」点「测试连接」查看原因）") from None
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        if isinstance(reason, (TimeoutError, socket.timeout)):
            if stream:
                raise AIServiceError(f"AI API 连续 {int(timeout)} 秒没有返回数据，本次已停止") from None
            raise AIServiceError(f"AI API 超时（{int(timeout)} 秒无响应）：站点太慢或不可达") from None
        raise AIServiceError("AI API 无法连接：网络连接失败，请稍后重试") from None
    except OSError:
        raise AIServiceError("AI API 无法连接：网络连接失败，请稍后重试") from None
    except (KeyError, IndexError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise AIServiceError("AI API 返回的不是 OpenAI 兼容格式") from None


_STREAM_PROBE_MIN_CHARS = 600


def _stream_probe(base: str, key: str, model: str) -> dict[str, Any]:
    """长文流式自检:这份配置能不能一口气吐完一份笔记那么长的内容。

    为什么「连得上」不等于「能用」:AI 笔记、章节和逐段证据全部走 SSE 长输出,
    而中转站最常见的坏法恰恰是**短请求正常、长输出中途断**(2026-09-15 实测:
    某中转站的 Gemini 通路每次都在 ~2.4k 字符处以 upstream_error 结束)。
    只发一句「回复 OK」的旧自检对这种配置会报「连接正常」,用户照着它保存,
    然后每条视频的笔记都悄悄失败——这一栏就是为了让那件事当场现形。

    自身不抛错:它是**诊断**,失败原因要连同基础连通性一起交给使用者看。
    """
    body = json.dumps({
        "model": model,
        "temperature": 0,
        "stream": True,
        "messages": [{
            "role": "user",
            "content": "请用 Markdown 写一份约 800 字的说明:如何把一段视频转录整理成结构化笔记。"
                       "要求包含两个二级标题和一个表格,必须完整写完。",
        }],
    }).encode()
    request = urllib.request.Request(
        f"{base}/chat/completions",
        data=body,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "User-Agent": _OUTBOUND_UA},
        method="POST",
    )
    chars = 0
    finished = False
    provider_error = ""
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=60) as response:
            started = time.monotonic()
            while True:
                if time.monotonic() - started > 90:
                    provider_error = "读取超过 90 秒仍未结束"
                    break
                raw = response.readline(_MAX_AI_LINE_BYTES)
                if not raw:
                    break
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    finished = True
                    break
                try:
                    payload = json.loads(data)
                except (ValueError, json.JSONDecodeError):
                    continue
                if isinstance(payload, dict) and payload.get("error"):
                    provider_error = _provider_error_text(payload["error"], key)
                    break
                try:
                    choice = payload["choices"][0]
                except (KeyError, IndexError, TypeError):
                    continue
                if isinstance(choice, dict) and choice.get("finish_reason"):
                    finished = True
                delta = choice.get("delta") if isinstance(choice, dict) else None
                message = choice.get("message") if isinstance(choice, dict) else None
                chars += len(
                    _content_text((delta or {}).get("content"))
                    or _content_text((message or {}).get("content"))
                )
    except urllib.error.HTTPError as exc:
        return {"ok": False, "chars": 0, "detail": f"流式请求被拒：HTTP {exc.code}"}
    except (urllib.error.URLError, TimeoutError, socket.timeout, OSError) as exc:
        reason = getattr(exc, "reason", exc)
        return {"ok": False, "chars": 0, "detail": "流式请求失败：网络连接失败或超时"}
    if finished and chars >= _STREAM_PROBE_MIN_CHARS:
        return {"ok": True, "chars": chars, "detail": ""}
    if provider_error:
        return {"ok": False, "chars": chars, "detail": f"上游在第 {chars} 字符处中断：{provider_error}"}
    if not finished:
        return {"ok": False, "chars": chars, "detail": f"上游在第 {chars} 字符处断流，没有正常结束"}
    return {"ok": False, "chars": chars, "detail": f"只返回了 {chars} 字符，写不完一份笔记"}


def ai_connectivity_test(ai_config: dict[str, str] | None) -> dict[str, Any]:
    """「AI 设置」的测试连接:先发一次最小请求,再做一次长文流式自检。

    与 _api_request 分开实现:那边为了稳把一切异常揉成一句降级提示,
    这里恰恰要区分 401/404/超时/格式不对,让使用者知道该改哪一项。
    """
    from videotranscriber.domain.asr_errors import classify_error

    def failure(message: str, kind: str, code: str) -> AIServiceError:
        error = AIServiceError(message)
        error.kind = kind
        error.code = code
        return error

    config = ai_config or {}
    key = (config.get("key") or "").strip()
    if not key:
        raise AIServiceError("未填写 API Key")
    if config.get("_settings_probe") == "1":
        from videotranscriber.integrations.openai_asr import test_chat_connection
        test_chat_connection(key, base_url=config.get("base_url") or "", model=config.get("model") or "")
        return {"model": config.get("model") or "", "base_url": config.get("base_url") or "", "reply": "OK"}
    try:
        base = _checked_base(config.get("base_url"))
    except AIServiceError:
        raise failure("AI 接口地址无效或指向本机/内网", "invalid", "InvalidEndpoint") from None
    model = (config.get("model") or "gpt-4o-mini").strip()
    body = json.dumps({
        "model": model,
        "temperature": 0,
        "max_tokens": 8,
        "messages": [{"role": "user", "content": "连通性测试，请只回复：OK"}],
    }).encode()
    request = urllib.request.Request(
        f"{base}/chat/completions",
        data=body,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "User-Agent": _OUTBOUND_UA},
        method="POST",
    )
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=30) as response:
            payload = json.loads(read_limited(response, max_bytes=_MAX_AI_RESPONSE_BYTES, deadline=time.monotonic() + 30))
        reply = str(payload["choices"][0]["message"]["content"]).strip()
    except urllib.error.HTTPError as exc:
        detail = ""
        code = None
        try:
            parsed = json.loads(exc.read(16 * 1024).decode("utf-8", "replace"))
            if isinstance(parsed, dict):
                upstream = parsed.get("error")
                code = upstream.get("code") if isinstance(upstream, dict) else None
                code = code or parsed.get("code")
                if isinstance(code, str) and key in code:
                    code = None
                if isinstance(upstream, dict):
                    detail = _redact_ai_key(str(upstream.get("message") or ""), key)[:160]
        except (OSError, ValueError):
            pass
        classified = classify_error("openai_compatible", exc.code, code)
        hint = {401: "key 无效或已过期", 402: "余额不足", 403: "key 没有权限", 404: "接口地址或模型名不对", 429: "限流或额度用完"}.get(exc.code, "")
        parts = [f"HTTP {exc.code}"] + ([hint] if hint else []) + ([detail] if detail else [])
        raise failure("，".join(parts), classified.kind, classified.code) from None
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        message = "连接超时（30 秒）：站点太慢（思考型模型/过载）或不可达，也可能代理没生效" if isinstance(reason, (TimeoutError, socket.timeout)) else "无法连接：网络连接失败，请稍后重试"
        raise failure(message, "transient", "NetworkError") from None
    except (TimeoutError, socket.timeout, OSError):
        raise failure("连接超时或网络连接失败，请稍后重试", "transient", "NetworkError") from None
    except (KeyError, IndexError, TypeError, ValueError, json.JSONDecodeError):
        raise failure("返回的不是 OpenAI 兼容格式——检查接口地址是否需要以 /v1 结尾", "invalid", "InvalidResponse") from None
    stream = _stream_probe(base, key, model)
    return {
        "model": model,
        "base_url": base,
        "reply": reply[:40],
        # 长文自检失败**不算**整体失败:密钥和地址确实是通的,只是写不完长笔记。
        # 调用方照原样转达这两项,由使用者决定换模型还是换站点。
        "stream_ok": bool(stream["ok"]),
        "stream_chars": int(stream["chars"]),
        "stream_detail": str(stream["detail"]),
    }


_NOTES_DIRECT_MAX_CHARS = 18_000
_NOTES_CHUNK_MAX_CHARS = 10_000
_NOTES_CHUNK_MAX_SEGMENTS = 160
_NOTES_RETRY_DELAYS = (0.0, 0.5)
_NOTES_NON_RETRYABLE = re.compile(r"未配置|HTTP (?:400|401|403|404)|超时|没有返回数据|总耗时")


def _notes_ai_configured(ai_config: dict[str, str] | None) -> bool:
    return bool(str((ai_config or {}).get("key") or "").strip())


def _request_notes_ai(system: str, user: str, ai_config: dict[str, str] | None) -> str:
    """Use SSE for notes and never auto-repeat an ambiguous timeout.

    A timed-out request may still have consumed tokens upstream, so retrying it
    immediately is both expensive and capable of amplifying provider overload.
    Connection/5xx failures still receive one bounded retry.
    """
    stream_config = dict(ai_config or {})
    stream_config["_stream"] = "1"
    last_error: AIServiceError | None = None
    for attempt, delay in enumerate(_NOTES_RETRY_DELAYS):
        if delay:
            time.sleep(delay)
        try:
            content = _api_request(system, user, stream_config).strip()
            if not content:
                raise AIServiceError("AI API 返回空内容")
            return content
        except AIServiceError as exc:
            last_error = exc
            if _NOTES_NON_RETRYABLE.search(str(exc)) or attempt == len(_NOTES_RETRY_DELAYS) - 1:
                raise
    raise last_error or AIServiceError("AI 笔记生成失败")


def _notes_timestamps(markdown: str) -> list[int]:
    values: list[int] = []
    for hours, minutes, seconds in re.findall(r"\[?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]?", markdown):
        values.append(int(hours or 0) * 3600 + int(minutes) * 60 + int(seconds))
    return values


def _looks_like_transcript_copy(content: str, clean: list[dict[str, Any]]) -> bool:
    """检测“给原字幕加项目符号”的伪总结；只拦大比例逐字相同，正常引用不会误判。"""
    normalize = lambda value: re.sub(r"[^0-9A-Za-z\u4e00-\u9fff]+", "", value).lower()
    source_units = [normalize(item["text"]) for item in clean]
    source_units = [value for value in source_units if len(value) >= 10]
    if len(source_units) < 3:
        return False
    note_units: list[str] = []
    for raw in content.splitlines():
        line = re.sub(r"^\s*(?:#{1,6}|[-*+] |\d+[.)] )", "", raw).strip()
        line = re.sub(r"\[?\d{1,2}:\d{2}(?::\d{2})?\]?", "", line)
        value = normalize(line)
        if len(value) >= 10:
            note_units.append(value)
    if len(note_units) < 3:
        return False
    copied = sum(
        1 for unit in note_units
        if any(unit == source or (len(unit) >= 16 and unit in source) for source in source_units)
    )
    return copied >= 3 and copied / len(note_units) >= 0.45


def _notes_quality_problem(content: str, clean: list[dict[str, Any]]) -> str | None:
    """拦住空壳、逐句复印和只覆盖片头的结果，避免再次把它们保存成 AI 笔记。"""
    if len(content.strip()) < 180:
        return "内容过短"
    if len(re.findall(r"^##\s+\S", content, flags=re.M)) < 2:
        return "缺少多级主题结构"
    if not re.search(r"^##\s+.*(?:总结|概览|概要)", content, flags=re.M):
        return "缺少内容总结"
    if _looks_like_transcript_copy(content, clean):
        return "逐字复述转录过多，缺少综合提炼"
    stamps = _notes_timestamps(content)
    needed = 1 if len(clean) < 8 else 2 if len(clean) < 40 else 3
    if len(stamps) < needed:
        return "缺少可追溯时间戳"
    end = int(clean[-1]["end"]) if clean else 0
    if end >= 180 and max(stamps, default=0) < int(end * 0.65):
        return "没有覆盖视频后半段"
    return None


def _transcript_chunks(clean: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    chunks: list[list[dict[str, Any]]] = []
    current: list[dict[str, Any]] = []
    current_chars = 0
    for item in clean:
        line_chars = len(item["text"]) + 14
        if current and (len(current) >= _NOTES_CHUNK_MAX_SEGMENTS or current_chars + line_chars > _NOTES_CHUNK_MAX_CHARS):
            chunks.append(current)
            current, current_chars = [], 0
        current.append(item)
        current_chars += line_chars
    if current:
        chunks.append(current)
    return chunks


def _render_transcript(clean: list[dict[str, Any]]) -> str:
    return "\n".join(f"[{_timestamp(item['start'])}] {item['text']}" for item in clean)


def notes_workload(segments: list[dict[str, Any]]) -> dict[str, int | bool]:
    """Return a stable execution plan without exposing transcript content."""
    clean = _clean_segments(segments)
    if not clean:
        raise ValueError("当前任务没有可总结的转录片段")
    transcript = _render_transcript(clean)
    if len(transcript) <= _NOTES_DIRECT_MAX_CHARS:
        return {"background": False, "chunks": 0, "total_steps": 1}
    chunks = _transcript_chunks(clean)
    return {"background": True, "chunks": len(chunks), "total_steps": len(chunks) + 1}


# ---------------------------------------------------------------------------
# 长视频证据分块的受控并发。
#
# 一次长视频的 AI 阶段几乎全部时间都花在「串行往返次数 × 每次往返延迟」上。
# 证据分块之间没有任何数据依赖(每块只看自己那段转录),因此可以并发；但最终综合
# 必须等全部证据齐了才能开始,那一步是真正的汇聚点,不能提前。
#
# 并发只对「未命中缓存」的分块生效,断点续做仍然一次网络都不打。
# 上游一旦回 429/5xx,说明我们正在把它压垮或额度受限,本次任务立即收敛回串行。
# ---------------------------------------------------------------------------

_CHUNK_CONGESTION = re.compile(r"HTTP (?:429|5\d{2})")
_CHUNK_CONCURRENCY_MAX = 3


def _chunk_concurrency() -> int:
    """证据分块的并发上限，1 表示完全串行。

    `VIDEO_TRANSCRIBER_AI_PARALLEL=0` 是不需要想数字的急停开关；量基线时也用它，
    这样测到的就是与并行改造前逐字一致的行为。
    """
    if os.getenv("VIDEO_TRANSCRIBER_AI_PARALLEL", "").strip().lower() in {"0", "false", "no", "off"}:
        return 1
    try:
        value = int(os.getenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "2"))
    except (TypeError, ValueError):
        value = 2
    return max(1, min(_CHUNK_CONCURRENCY_MAX, value))


class _ChunkPacer:
    """有界并发闸门，遇到上游拥堵就把本次任务收敛回串行。

    用 Condition 而不是 Semaphore：降级时只需要改一个上限并唤醒等待者，不必去回收
    已经发出去的许可——那样会在持有者还没跑完时把降级线程自己卡住。
    """

    def __init__(self, limit: int) -> None:
        self._cond = threading.Condition()
        self._limit = max(1, limit)
        self._active = 0
        self.throttled = False

    def acquire(self) -> None:
        with self._cond:
            while self._active >= self._limit:
                self._cond.wait()
            self._active += 1

    def release(self) -> None:
        with self._cond:
            self._active -= 1
            self._cond.notify_all()

    def note_failure(self, error: BaseException) -> None:
        if not _CHUNK_CONGESTION.search(str(error)):
            return
        with self._cond:
            if self.throttled:
                return
            self.throttled = True
            self._limit = 1
            self._cond.notify_all()


def _run_chunk_jobs(jobs: list[tuple[int, Any, str]], run: Callable[[int, Any, str], None],
                    concurrency: int) -> None:
    """按 ``concurrency`` 跑证据分块，第一个失败立即停止派发。

    失败即停是为了钱：一个分块失败通常意味着后面的也会失败，没必要把剩下的都打一遍。
    并发 N 时最多还有 N-1 个已在途的请求会跑完（这是并行本身的固有代价）；并发为 1
    时与原来的 for 循环逐字等价，不会多打任何一次。
    """
    if concurrency <= 1 or len(jobs) <= 1:
        for job in jobs:
            run(*job)
        return

    from concurrent.futures import ThreadPoolExecutor

    pacer = _ChunkPacer(concurrency)
    failure: list[BaseException] = []
    stop = threading.Event()

    def worker(index: int, chunk: Any, signature: str) -> None:
        if stop.is_set():
            return
        pacer.acquire()
        try:
            if stop.is_set():
                return
            run(index, chunk, signature)
        except BaseException as exc:  # noqa: BLE001 —— 任何失败都要带回主线程按原语义抛出
            pacer.note_failure(exc)
            stop.set()
            failure.append(exc)
            raise
        finally:
            pacer.release()

    with ThreadPoolExecutor(max_workers=concurrency, thread_name_prefix="vt-notes") as pool:
        futures = [pool.submit(worker, *job) for job in jobs]
        for future in futures:
            try:
                future.result()
            except BaseException:  # noqa: BLE001 —— 真正要抛的那个在 failure 里
                pass
    if failure:
        raise failure[0]


def _chunk_evidence(title: str, clean: list[dict[str, Any]], index: int, total: int, ai_config: dict[str, str] | None) -> str:
    system = (
        "你是视频内容分析员。请把这一段原始转录压缩成供总编辑使用的证据提纲。"
        "提炼观点、论据、方法、例子、转折和结论，不要逐句改写，不要补充原文之外的信息。"
    )
    user = (
        f"视频标题：{title}\n这是第 {index}/{total} 段，时间范围 "
        f"{_timestamp(clean[0]['start'])}–{_timestamp(clean[-1]['end'])}。\n"
        "请输出 6~12 条高信息密度要点；每条都保留原始时间戳 [HH:MM:SS]，并覆盖本段开头与结尾。\n"
        f"原始转录：\n{_render_transcript(clean)}"
    )
    required_stamps = 1 if len(clean) == 1 else 2
    content = _request_notes_ai(system, user, ai_config)
    if len(content) < 100 or len(_notes_timestamps(content)) < required_stamps:
        content = _request_notes_ai(
            system,
            user + "\n\n上次结果信息不足。请重新提炼，禁止逐句复述，并确保至少两条带原始时间戳的证据。",
            ai_config,
        )
    if len(content) < 100 or len(_notes_timestamps(content)) < required_stamps:
        raise AIServiceError(f"AI 未能有效提炼第 {index}/{total} 段转录")
    return content


def _generate_structured_notes(system: str, user: str, clean: list[dict[str, Any]], ai_config: dict[str, str] | None) -> str:
    with timing_label("笔记综合"):
        content = _request_notes_ai(system, user, ai_config)
    problem = _notes_quality_problem(content, clean)
    if problem:
        with timing_label("笔记综合(质检重来)"):
            content = _request_notes_ai(
                system,
                user + f"\n\n上次结果不合格（{problem}）。请重新生成完整笔记，必须综合提炼而不是逐句复述，并严格满足全部输出要求。",
                ai_config,
            )
        problem = _notes_quality_problem(content, clean)
    if problem:
        raise AIServiceError(f"AI 返回的笔记质量未达标：{problem}")
    return content


NotesProgress = Callable[[str, int, int], None]
NotesEvidenceGet = Callable[[int, int, str], Optional[str]]
NotesEvidenceSave = Callable[[int, int, str, str], None]


def generate_notes(title: str, segments: list[dict[str, Any]], template: str = "general",
                   ai_config: dict[str, str] | None = None, *,
                   on_progress: NotesProgress | None = None,
                   evidence_get: NotesEvidenceGet | None = None,
                   evidence_save: NotesEvidenceSave | None = None) -> dict[str, Any]:
    tpl = SUMMARY_TEMPLATES.get(template) or SUMMARY_TEMPLATES["general"]
    fallback = local_notes(title, segments, template=template)
    clean = _clean_segments(segments)
    # 没有任何 AI 配置时仍保留可用的确定性章节/临时提纲；一旦配置了 AI，失败必须
    # 显式上抛，绝不能再把机械稿静默冒充成 AI 结果。
    if not _notes_ai_configured(ai_config):
        return fallback

    transcript = _render_transcript(clean)
    if len(transcript) <= _NOTES_DIRECT_MAX_CHARS:
        if on_progress:
            on_progress("综合整段转录", 0, 1)
        evidence = f"原始转录：\n{transcript}"
        strategy = "单次完整转录综合"
        total_steps = 1
    else:
        chunks = _transcript_chunks(clean)
        total_steps = len(chunks) + 1
        outlines: list[str | None] = [None] * len(chunks)
        reused = 0
        pending: list[tuple[int, list[dict[str, Any]], str]] = []

        # 先串行查缓存：这一步不打网络，断点续做因此仍然零调用，也让下面的并发池
        # 只需要处理真正缺的分块。
        for index, chunk in enumerate(chunks, 1):
            signature = hashlib.sha256(_render_transcript(chunk).encode("utf-8")).hexdigest()[:24]
            cached = evidence_get(index, len(chunks), signature) if evidence_get else None
            if cached:
                outlines[index - 1] = cached
                reused += 1
            else:
                pending.append((index, chunk, signature))

        progress_lock = threading.Lock()
        done = len(chunks) - len(pending)
        if on_progress and done:
            on_progress(f"已复用 {done}/{len(chunks)} 段分析", done, total_steps)

        def run_chunk(index: int, chunk: list[dict[str, Any]], signature: str) -> None:
            # 进度条要单调：并发下完成顺序不定，所以只按“已完成块数”计数，不按下标。
            nonlocal done
            with progress_lock:
                if on_progress:
                    on_progress(f"分析第 {index}/{len(chunks)} 段转录", done, total_steps)
            # timing_label 用 ContextVar，子线程不会继承主线程的上下文，必须在块内设置，
            # 否则并行时计时日志会全部落成“未标注”。
            with timing_label(f"笔记证据 {index}/{len(chunks)}"):
                outline = _chunk_evidence(title, chunk, index, len(chunks), ai_config)
            if evidence_save:
                evidence_save(index, len(chunks), signature, outline)
            outlines[index - 1] = outline
            with progress_lock:
                done += 1
                if on_progress:
                    on_progress(f"已完成第 {index}/{len(chunks)} 段分析", done, total_steps)

        _run_chunk_jobs(pending, run_chunk, _chunk_concurrency())

        missing = [i + 1 for i, outline in enumerate(outlines) if not outline]
        if missing:
            raise AIServiceError(f"第 {missing[0]}/{len(chunks)} 段证据缺失，本次笔记未生成")
        evidence = "逐段证据提纲（时间戳均来自原始转录）：\n\n" + "\n\n".join(
            f"### 第 {index} 段证据\n{outline}" for index, outline in enumerate(outlines, 1)
        )
        strategy = f"{len(chunks)} 段证据提炼后综合"
        if reused:
            strategy += f"，复用 {reused} 段已完成分析"

    user = f"标题：{title}\n{evidence}\n\n{_NOTES_RULES}"
    if on_progress:
        on_progress("综合全片并检查质量", total_steps - 1, total_steps)
    content = _generate_structured_notes(tpl["system"], user, clean, ai_config)
    if on_progress:
        on_progress("AI 笔记通过质量检查", total_steps, total_steps)
    fallback.update({
        "summary_md": content,
        "mode": "ai",
        "notice": f"已使用兼容 AI API 生成（{strategy}）；章节由确定性本地算法提供",
    })
    return fallback


def _answer_citations(text: str) -> list[float]:
    found: list[float] = []
    for hours, minutes, seconds in re.findall(r"\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]", text):
        value = int(hours or 0) * 3600 + int(minutes) * 60 + int(seconds)
        if value not in found:
            found.append(float(value))
    return found[:12]


def _question_payload(raw: str, question: str) -> tuple[str, list[str]]:
    candidate = raw.strip()
    if candidate.startswith("```"):
        candidate = re.sub(r"^```(?:json)?\s*|\s*```$", "", candidate, flags=re.I | re.S).strip()
    try:
        parsed = json.loads(candidate)
    except (ValueError, TypeError, json.JSONDecodeError):
        parsed = None
    if isinstance(parsed, dict) and isinstance(parsed.get("answer"), str):
        answer = parsed["answer"].strip()
        followups = [" ".join(str(item).split())[:240] for item in parsed.get("followups", []) if str(item).strip()][:2]
        return answer, followups
    return candidate, [
        f"这段内容里，哪一条证据最能支撑你对“{question[:28]}”的判断？",
        "如果把这个结论用到你的实际场景，第一步你会怎么做？",
    ]


def _question_fallback_reason(error: AIServiceError) -> str:
    """只返回可行动的分类，不把上游地址、响应或凭据拼进新字段。

    按子串匹配 `_api_request` 抛出的消息（见那里的 ⚠ 注释）。匹配不上不是故障，
    会落到最后一条兜底文案，只是丢掉了具体指路。
    A2 流式中断/格式不完整有意使用通用服务不可用提示；若细分，
    同步更新 _streamed_chat_content / answer_question 的抛出点及 _api_request 的交叉注释。
    """
    message = str(error)
    if "未配置" in message:
        return "尚未配置 AI，请打开 AI 设置"
    if "HTTP 401" in message or "HTTP 403" in message:
        return "AI 身份验证失败，请检查 AI 设置中的密钥"
    if "HTTP 429" in message:
        return "AI 请求已限流，请稍后重试或检查 AI 配置"
    if "HTTP 404" in message:
        return "AI 接口地址或模型不可用，请检查 AI 设置"
    if "超时" in message or "没有返回数据" in message:
        return "AI 响应超时，请稍后重试或检查连接"
    return "AI 服务暂不可用，请检查 AI 设置并测试连接"


def _question_answer_prefix(raw: str) -> str:
    """Decode only the complete JSON string prefix of answer, including split escapes."""
    match = re.search(r'"answer"\s*:\s*"', raw)
    if not match:
        return ""
    value = raw[match.end():]
    end = 0
    while end < len(value):
        char = value[end]
        if char == '"':
            break
        if char == "\\":
            size = 6 if value[end + 1:end + 2] == 'u' else 2
            if end + size > len(value):
                break
            end += size
        else:
            end += 1
    try:
        result = json.loads('"' + value[:end] + '"')
        # A high surrogate at a chunk boundary must wait for its low surrogate.
        return result[:-1] if result and 0xD800 <= ord(result[-1]) <= 0xDBFF else result
    except (ValueError, json.JSONDecodeError):
        return ""


def answer_question(question: str, segments: list[dict[str, Any]], ai_config: dict[str, str] | None = None,
                    history: list[dict[str, str]] | None = None, focus: dict[str, Any] | None = None,
                    on_delta: Callable[[str], None] | None = None) -> dict[str, Any]:
    question = " ".join(question.split())
    clean = _clean_segments(segments)
    if not question:
        raise ValueError("问题不能为空")
    if not clean:
        raise ValueError("当前任务没有可用于问答的转录片段")
    transcript = "\n".join(f"[{_timestamp(item['start'])}] {item['text']}" for item in clean)
    recent = (history or [])[-10:]
    history_text = "\n".join(
        f"{'学习者' if item.get('role') == 'user' else '老师'}：{str(item.get('content', ''))[:3000]}"
        for item in recent if item.get("content")
    )
    focus_text = ""
    if focus:
        focus_text = f"\n当前聚焦节点：{str(focus.get('label', ''))[:160]} [{_timestamp(float(focus.get('time') or 0))}]"
    system = (
        "你是一位耐心、严谨的视频学习老师。只依据给定转录和当前对话回答，不补充转录外的事实。"
        "先直接给出清楚结论，再解释推理，并列出2至4条最关键的视频证据；每条证据必须带转录中的[mm:ss]或[h:mm:ss]时间戳。"
        "如果转录没有答案，要明确说没有。回答最后不要机械复述，而要提出1至2个紧贴本题、能带学习者想深一步的问题。"
        "严格只输出一个JSON对象：{\"answer\":\"Markdown正文，不含追问\",\"followups\":[\"追问1\",\"追问2\"]}。"
    )
    user = f"转录：\n{transcript}\n\n最近对话：\n{history_text or '这是本次对话的第一个问题。'}{focus_text}\n\n学习者的新问题：{question}"
    try:
        config = {**(ai_config or {}), "_stream": "1"} if on_delta else ai_config
        kwargs = {"on_delta": lambda raw: on_delta(_question_answer_prefix(raw))} if on_delta else {}
        raw = _api_request(system, user, config, **kwargs)
        if not raw:
            raise AIServiceError("AI API 返回空内容")
        if on_delta and raw.lstrip().startswith("{"):
            try:
                json.loads(raw)
            except (ValueError, json.JSONDecodeError) as exc:
                raise AIServiceError("AI API 流式回答格式不完整，本次已使用转录检索") from exc
        answer, followups = _question_payload(raw, question)
        if not answer:
            raise AIServiceError("AI API 返回空内容")
        return {"answer": answer, "followups": followups, "citations": _answer_citations(answer),
                "mode": "ai", "notice": "已使用兼容 AI API 进行连续问答"}
    except AIServiceError as exc:
        terms = set(re.findall(r"[a-z0-9]+|[\u4e00-\u9fff]", question.lower()))
        ranked = sorted(clean, key=lambda item: (-sum(token in item["text"].lower() for token in terms), item["start"]))
        matches = [item for item in ranked if any(token in item["text"].lower() for token in terms)][:3]
        if matches:
            answer = "**结论**\n\n根据转录，最相关的内容如下：\n\n" + "\n".join(f"- [{_timestamp(item['start'])}] {item['text']}" for item in matches)
        else:
            answer = "当前转录中未找到与问题直接相关的内容。"
        followups = [
            "这些证据里，哪一条最能改变你原来的理解？",
            "你想继续追查视频里的反例，还是把结论转成行动步骤？",
        ]
        return {"answer": answer, "followups": followups, "citations": [float(item["start"]) for item in matches],
                "mode": "local", "notice": f"{exc}；已使用本地检索回答",
                "fallback_reason": _question_fallback_reason(exc)}


# 目标语言白名单:代码 -> 写进 prompt 的语言名。前端菜单与这份表一一对应。
TRANSLATE_LANGS: dict[str, str] = {
    "zh": "简体中文",
    "zh-Hant": "繁體中文",
    "en": "English(英语)",
    "ja": "日本語(日语)",
    "ko": "한국어(韩语)",
}
DEFAULT_TARGET_LANG = "zh"


def normalize_target_lang(value: str | None) -> tuple[str, str]:
    """把前端传来的目标语言归一成 (代码, 写进 prompt 的语言名)。

    已知代码走白名单;其余当成用户自填的语言名 —— 压掉换行并截断,
    避免自由文本把多行内容注进 system prompt。
    """
    raw = " ".join(str(value or "").split()).strip()
    if not raw:
        raw = DEFAULT_TARGET_LANG
    if raw in TRANSLATE_LANGS:
        return raw, TRANSLATE_LANGS[raw]
    label = raw[:24]
    return label, label


def _translate_system(lang_name: str) -> str:
    return (
        "你是专业的视频字幕翻译。用户会给你一个 JSON 字符串数组,每个元素是一条原文字幕。"
        f"请把每一条翻成自然、通顺的{lang_name}。严格要求:"
        "(1) 输出必须是一个 JSON 数组,元素个数与输入完全相同,顺序一一对应;"
        f"(2) 每个元素是对应那一条的{lang_name}译文字符串;"
        "(3) 只输出这个 JSON 数组本身,不要输出原文、序号、解释或代码块围栏;"
        f"(4) 若某条本就是{lang_name}、或是纯数字/符号,可原样返回。"
    )


# 保留旧常量名:默认(简体中文)那份 system prompt。
TRANSLATE_SYSTEM = _translate_system(TRANSLATE_LANGS[DEFAULT_TARGET_LANG])


def _extract_json_array(text: str) -> list[Any] | None:
    """从模型返回里稳妥地取出最外层 JSON 数组;取不到返回 None。"""
    stripped = (text or "").strip()
    if stripped.startswith("```"):
        stripped = re.sub(r"^```[a-zA-Z]*\s*", "", stripped)
        stripped = re.sub(r"\s*```$", "", stripped).strip()
    start, end = stripped.find("["), stripped.rfind("]")
    if start == -1 or end == -1 or end <= start:
        return None
    try:
        data = json.loads(stripped[start : end + 1])
    except (ValueError, json.JSONDecodeError):
        return None
    return data if isinstance(data, list) else None


def _translate_batch(texts: list[str], ai_config: dict[str, str] | None, lang_name: str | None = None) -> list[str]:
    """翻一批,返回与输入等长的译文列表;批量对不齐时逐条兜底(慢但保证对齐)。失败抛 AIServiceError。"""
    if not texts:
        return []
    lang = lang_name or TRANSLATE_LANGS[DEFAULT_TARGET_LANG]
    base_system = _translate_system(lang)
    payload = json.dumps(texts, ensure_ascii=False)
    for attempt in range(2):
        system = base_system if attempt == 0 else base_system + f" 再次强调:数组必须正好 {len(texts)} 个元素。"
        content = _api_request(system, f"原文数组(共 {len(texts)} 条):\n{payload}", ai_config)
        arr = _extract_json_array(content)
        if arr is not None and len(arr) == len(texts):
            return [str(item) for item in arr]
    result: list[str] = []
    for one in texts:
        translated = _api_request(f"把下面这句话翻成自然通顺的{lang},只输出译文本身,不要解释、不要加引号。", one, ai_config)
        result.append(translated.strip())
    return result


def translate_segments(
    segments: list[dict[str, Any]],
    ai_config: dict[str, str] | None = None,
    batch_size: int = 16,
    char_budget: int = 1600,
    target_lang: str | None = None,
) -> dict[str, Any]:
    """把每个转录片段的原文翻成目标语言(默认简体中文),返回按原索引对齐、与 segments 等长的译文列表。

    翻译必须调用 AI(无本地兜底):缺 key 或接口失败会抛 AIServiceError,由上层转成明确报错。
    """
    lang_code, lang_name = normalize_target_lang(target_lang)
    texts = [" ".join(str(seg.get("text", "")).split()) for seg in segments]
    translations = ["" for _ in texts]
    nonempty = [i for i, text in enumerate(texts) if text]
    batches: list[list[int]] = []
    current: list[int] = []
    current_chars = 0
    for i in nonempty:
        length = len(texts[i])
        if current and (len(current) >= batch_size or current_chars + length > char_budget):
            batches.append(current)
            current, current_chars = [], 0
        current.append(i)
        current_chars += length
    if current:
        batches.append(current)
    for group in batches:
        outputs = _translate_batch([texts[i] for i in group], ai_config, lang_name)
        for pos, i in enumerate(group):
            translations[i] = outputs[pos] if pos < len(outputs) else ""
    return {"translations": translations, "count": len(nonempty), "target": lang_code}


def build_obsidian_note(item: dict[str, Any]) -> tuple[str, str]:
    """生成 Obsidian 笔记:返回 (建议文件名不含扩展名, 完整 markdown 内容)。"""
    segments = _clean_segments(item.get("segments") or [])
    if not segments:
        raise ValueError("当前任务没有可入库的转录片段")
    title = str(item.get("title") or "视频转录").strip() or "视频转录"
    source = str(item.get("source") or "")
    source_type = item.get("source_type")
    created = str(item.get("created_at") or "")[:10]
    duration = _timestamp(float(item.get("duration") or 0))
    lines = [
        "---",
        f'title: "{title[:120]}"',
        f"date: {created}" if created else "date:",
        f"duration: {duration}",
        f"language: {item.get('language') or 'zh'}",
        "tags:",
        "  - 视频转录",
        "source: " + (source if source_type in {"bilibili", "youtube", "douyin", "xiaoe", "url"} and source else f"本地上传/{source}" if source else "本地媒体"),
        "---",
        "",
    ]
    summary = str(item.get("summary_md") or "").strip()
    if summary:
        lines.append(link_timestamps(summary, item))
        lines.append("")
    lines.append("## 完整转录")
    lines.append("")
    paragraphs = reading_paragraphs(item)
    if origin_deeplink(item):
        lines.extend(f"- [{_timestamp(p['start'])}]({origin_deeplink(item, p['start'])}) {p['text']}" for p in paragraphs)
    else:
        lines.extend(f"- [{_timestamp(p['start'])}] {p['text']}" for p in paragraphs)
    lines.append("")
    safe_name = "".join(c if c.isalnum() or c in "._- " else "_" for c in title).strip(" ._") or "视频转录"
    return safe_name[:80], "\n".join(lines)


def _subtitle_time(seconds: float, separator: str) -> str:
    millis = max(0, round(float(seconds) * 1000))
    hours, remainder = divmod(millis, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    secs, ms = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}{separator}{ms:03d}"


def export_content(item: dict[str, Any], export_format: str) -> tuple[str, str]:
    segments = _clean_segments(item.get("segments") or [])
    if not segments:
        raise ValueError("当前任务没有可导出的转录片段")
    fmt = export_format.lower()
    if fmt == "txt":
        return "\n".join(f"[{_timestamp(p['start'])}] {p['text']}" for p in reading_paragraphs(item)) + "\n", "text/plain; charset=utf-8"
    if fmt in {"srt", "vtt"}:
        separator = "," if fmt == "srt" else "."
        blocks = []
        for index, segment in enumerate(segments, 1):
            timing = f"{_subtitle_time(segment['start'], separator)} --> {_subtitle_time(segment['end'], separator)}"
            blocks.append(f"{index}\n{timing}\n{segment['text']}")
        prefix = "WEBVTT\n\n" if fmt == "vtt" else ""
        mime = "text/vtt; charset=utf-8" if fmt == "vtt" else "application/x-subrip; charset=utf-8"
        return prefix + "\n\n".join(blocks) + "\n", mime
    if fmt in {"md", "markdown"}:
        summary = item.get("summary_md") or local_notes(item.get("title", ""), segments)["summary_md"]
        paragraphs = reading_paragraphs(item)
        if origin_deeplink(item):
            transcript = "\n".join(f"- [{_timestamp(p['start'])}]({origin_deeplink(item, p['start'])}) {p['text']}" for p in paragraphs)
        else:
            transcript = "\n".join(f"- [{_timestamp(p['start'])}] {p['text']}" for p in paragraphs)
        return link_timestamps(summary.rstrip(), item) + "\n\n## 完整转录\n\n" + transcript + "\n", "text/markdown; charset=utf-8"
    raise ValueError("不支持的导出格式；请选择 txt、srt、vtt 或 md")
