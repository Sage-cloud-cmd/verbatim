from __future__ import annotations

import json
import os
import re
import socket
import urllib.error
import urllib.request
from collections import Counter
from typing import Any


class AIServiceError(Exception):
    """An expected, safe AI-provider failure."""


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


_DEEPLINK_TYPES = {"bilibili", "youtube", "douyin"}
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


# ---- 阅读分段 v3:类 Knuth–Plass 全局最优断段(与前端 detail.js groupSegments 逻辑镜像) ----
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


SUMMARY_TEMPLATES = {
    "general": {
        "system": "你是转录总结助手。只根据给定转录生成结构化 Markdown 总结（概览、要点、时间轴），保留时间戳以便追溯，不得补充转录之外的事实。",
        "overview": "概览", "points": "要点", "keywords": "关键词",
    },
    "meeting": {
        "system": "你是会议纪要助手。只根据给定转录生成 Markdown 会议纪要，尽量包含：会议概览、讨论要点、行动项/待办、关键结论。保留时间戳以便追溯；不得编造转录之外的信息，若某部分转录中没有对应内容，直接写明“转录中未提及”。",
        "overview": "会议概览", "points": "讨论要点", "keywords": "关键词",
    },
    "study": {
        "system": "你是学习笔记助手。只根据给定转录生成 Markdown 学习笔记，尽量包含：主题概览、核心知识点、重点术语。保留时间戳以便追溯，不得补充转录之外的事实。",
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


# Cloudflare 会按 UA 签名封禁 python-urllib 默认 UA(403 error 1010),公益中转站几乎都套 CF——出站必须带正常 UA(2026-07-23 在 ark717 实测)。
_OUTBOUND_UA = "Mozilla/5.0 (compatible; VideoTranscriber/1.0)"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # 禁止跟随 3xx 重定向,防 base_url 经 302 跳内网(SSRF)


def _api_request(system: str, user: str, ai_config: dict[str, str] | None = None) -> str:
    """调用 OpenAI 兼容接口。ai_config 为使用者自带配置(BYOK),缺省回落到服务器环境变量。

    自带 key 只在本次请求内存中使用:不落库、不写日志、异常信息不含凭据。
    """
    config = ai_config or {}
    key = (config.get("key") or os.getenv("AI_API_KEY", "")).strip()
    if not key:
        raise AIServiceError("未配置 AI API（可在页面「AI 设置」填自己的 key）")
    base = (config.get("base_url") or os.getenv("AI_BASE_URL", "") or "https://api.openai.com/v1").strip().rstrip("/")
    model = (config.get("model") or os.getenv("AI_MODEL", "") or "gpt-4o-mini").strip()
    try:
        timeout = max(0.1, min(float(os.getenv("AI_TIMEOUT_SECONDS", "30")), 180.0))
    except ValueError:
        timeout = 30.0
    body = json.dumps({"model": model, "temperature": 0, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}).encode()
    request = urllib.request.Request(f"{base}/chat/completions", data=body, headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "User-Agent": _OUTBOUND_UA}, method="POST")
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=timeout) as response:
            payload = json.loads(response.read())
        return str(payload["choices"][0]["message"]["content"]).strip()
    except (TimeoutError, socket.timeout) as exc:  # Python 3.9 的 socket.timeout 还不是 TimeoutError,必须双写
        raise AIServiceError(f"AI API 超时（{int(timeout)} 秒无响应）：站点太慢或不可达，可调大 AI_TIMEOUT_SECONDS") from exc
    except urllib.error.HTTPError as exc:
        raise AIServiceError(f"AI API 返回 HTTP {exc.code}（到「AI 设置」点「测试连接」看具体原因）") from exc
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        if isinstance(reason, (TimeoutError, socket.timeout)):
            raise AIServiceError(f"AI API 超时（{int(timeout)} 秒无响应）：站点太慢或不可达，可调大 AI_TIMEOUT_SECONDS") from exc
        raise AIServiceError(f"AI API 无法连接：{reason}") from exc
    except (KeyError, IndexError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise AIServiceError("AI API 返回的不是 OpenAI 兼容格式") from exc


def ai_connectivity_test(ai_config: dict[str, str] | None) -> dict[str, Any]:
    """「AI 设置」的测试连接:发一次最小请求,失败时把原因说成人话(绝不含 key)。

    与 _api_request 分开实现:那边为了稳把一切异常揉成一句降级提示,
    这里恰恰要区分 401/404/超时/格式不对,让使用者知道该改哪一项。
    """
    config = ai_config or {}
    key = (config.get("key") or "").strip()
    if not key:
        raise AIServiceError("未填写 API Key")
    base = (config.get("base_url") or "https://api.openai.com/v1").strip().rstrip("/")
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
            payload = json.loads(response.read())
        reply = str(payload["choices"][0]["message"]["content"]).strip()
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            raw = exc.read(500).decode("utf-8", "replace")
            parsed = json.loads(raw)
            error = parsed.get("error") if isinstance(parsed, dict) else None
            detail = str(error.get("message", ""))[:160] if isinstance(error, dict) else raw[:160]
        except (OSError, ValueError):
            detail = ""  # 上游错误体啥样都有,解析不动就只报状态码
        hint = {401: "key 无效或已过期", 403: "key 没有权限", 404: "接口地址或模型名不对", 429: "限流或额度用完"}.get(exc.code, "")
        parts = [f"HTTP {exc.code}"] + ([hint] if hint else []) + ([detail] if detail else [])
        raise AIServiceError("，".join(parts)) from exc
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        if isinstance(reason, (TimeoutError, socket.timeout)):
            raise AIServiceError("连接超时（30 秒）：站点太慢（思考型模型/过载）或不可达，也可能代理没生效") from exc
        raise AIServiceError(f"无法连接：{reason}") from exc
    except (TimeoutError, socket.timeout) as exc:  # Python 3.9 的 socket.timeout 还不是 TimeoutError,必须双写
        raise AIServiceError("连接超时（30 秒）：站点太慢（思考型模型/过载）或不可达，也可能代理没生效") from exc
    except (KeyError, IndexError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise AIServiceError("返回的不是 OpenAI 兼容格式——检查接口地址是否需要以 /v1 结尾") from exc
    return {"model": model, "base_url": base, "reply": reply[:40]}


def generate_notes(title: str, segments: list[dict[str, Any]], template: str = "general", ai_config: dict[str, str] | None = None) -> dict[str, Any]:
    tpl = SUMMARY_TEMPLATES.get(template) or SUMMARY_TEMPLATES["general"]
    fallback = local_notes(title, segments, template=template)
    clean = _clean_segments(segments)
    transcript = "\n".join(f"[{_timestamp(item['start'])}] {item['text']}" for item in clean)
    source = "（自带 key）" if ai_config else ""
    try:
        content = _api_request(
            tpl["system"],
            f"标题：{title}\n转录：\n{transcript}\n\n"
            "要求：在每条要点或结论句末，用方括号标注它对应的转录时间点（格式 [mm:ss] 或 [h:mm:ss]），"
            "方便读者点击跳转；时间点必须取自上面转录，不要编造转录里没有的时间。",
            ai_config,
        )
        if not content:
            raise AIServiceError("AI API 返回空内容")
        fallback.update({"summary_md": content, "mode": "ai", "notice": f"已使用兼容 AI API 生成{source}；章节由确定性本地算法提供"})
    except AIServiceError as exc:
        fallback["notice"] = f"{exc}；使用确定性本地算法生成"
    return fallback


def answer_question(question: str, segments: list[dict[str, Any]], ai_config: dict[str, str] | None = None) -> dict[str, str]:
    question = " ".join(question.split())
    clean = _clean_segments(segments)
    if not question:
        raise ValueError("问题不能为空")
    if not clean:
        raise ValueError("当前任务没有可用于问答的转录片段")
    transcript = "\n".join(f"[{_timestamp(item['start'])}] {item['text']}" for item in clean)
    try:
        answer = _api_request("仅根据转录回答；给出支撑答案的时间戳。若转录没有答案，明确说明。", f"问题：{question}\n转录：\n{transcript}", ai_config)
        if not answer:
            raise AIServiceError("AI API 返回空内容")
        return {"answer": answer, "mode": "ai", "notice": "已使用兼容 AI API 回答"}
    except AIServiceError as exc:
        terms = set(re.findall(r"[a-z0-9]+|[\u4e00-\u9fff]", question.lower()))
        ranked = sorted(clean, key=lambda item: (-sum(token in item["text"].lower() for token in terms), item["start"]))
        matches = [item for item in ranked if any(token in item["text"].lower() for token in terms)][:3]
        if matches:
            answer = "根据转录，相关内容为：\n" + "\n".join(f"- [{_timestamp(item['start'])}] {item['text']}" for item in matches)
        else:
            answer = "当前转录中未找到与问题直接相关的内容。"
        return {"answer": answer, "mode": "local", "notice": f"{exc}；已使用本地检索回答"}


TRANSLATE_SYSTEM = (
    "你是专业的视频字幕翻译。用户会给你一个 JSON 字符串数组,每个元素是一条原文字幕。"
    "请把每一条翻成自然、通顺的简体中文。严格要求:"
    "(1) 输出必须是一个 JSON 数组,元素个数与输入完全相同,顺序一一对应;"
    "(2) 每个元素是对应那一条的简体中文译文字符串;"
    "(3) 只输出这个 JSON 数组本身,不要输出原文、序号、解释或代码块围栏;"
    "(4) 若某条本就是中文、或是纯数字/符号,可原样返回。"
)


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


def _translate_batch(texts: list[str], ai_config: dict[str, str] | None) -> list[str]:
    """翻一批,返回与输入等长的中文列表;批量对不齐时逐条兜底(慢但保证对齐)。失败抛 AIServiceError。"""
    if not texts:
        return []
    payload = json.dumps(texts, ensure_ascii=False)
    for attempt in range(2):
        system = TRANSLATE_SYSTEM if attempt == 0 else TRANSLATE_SYSTEM + f" 再次强调:数组必须正好 {len(texts)} 个元素。"
        content = _api_request(system, f"原文数组(共 {len(texts)} 条):\n{payload}", ai_config)
        arr = _extract_json_array(content)
        if arr is not None and len(arr) == len(texts):
            return [str(item) for item in arr]
    result: list[str] = []
    for one in texts:
        translated = _api_request("把下面这句话翻成自然通顺的简体中文,只输出译文本身,不要解释、不要加引号。", one, ai_config)
        result.append(translated.strip())
    return result


def translate_segments(
    segments: list[dict[str, Any]],
    ai_config: dict[str, str] | None = None,
    batch_size: int = 16,
    char_budget: int = 1600,
) -> dict[str, Any]:
    """把每个转录片段的原文翻成简体中文,返回按原索引对齐、与 segments 等长的译文列表。

    翻译必须调用 AI(无本地兜底):缺 key 或接口失败会抛 AIServiceError,由上层转成明确报错。
    """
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
        outputs = _translate_batch([texts[i] for i in group], ai_config)
        for pos, i in enumerate(group):
            translations[i] = outputs[pos] if pos < len(outputs) else ""
    return {"translations": translations, "count": len(nonempty), "target": "zh"}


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
        "source: " + (source if source_type in {"bilibili", "url"} and source else f"本地上传/{source}" if source else "本地媒体"),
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
