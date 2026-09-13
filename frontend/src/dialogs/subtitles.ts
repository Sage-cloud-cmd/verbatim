/**
 * SRT / WebVTT → segments。**纯函数，在浏览器里跑。**
 *
 * 为什么这一段必须在前端做：服务端的 `parse_transcript_text` 只认「带时间戳的
 * 纯文本」（`0:00 文字` / `[00:00]` / `1:02:03`），它**不支持 SRT 也不支持 VTT**。
 * 而用户手上最常见的恰恰是这两种文件——从播放器、剪辑软件、字幕站导出来的
 * 就是 .srt / .vtt。原样粘进去只会拿到那句「没找到时间戳…」，用户看着满屏
 * 时间戳一脸茫然（`00:00:01,000 --> 00:00:04,000` 里明明全是时间戳）。
 *
 * 所以这里在提交之前把 cue 拆成结构化 `segments` 走另一条后端分支
 * （`normalize_segments`），纯文本仍然原样交给服务端解析。判定与转换都放在
 * 这一个文件里，且不碰 DOM——它是 node --test 直接可跑的纯函数。
 *
 * 兼容性上刻意做全的几件事（都是真实文件里天天出现的）：
 *   · BOM（Windows 记事本另存为 UTF-8 的默认行为）
 *   · CRLF（同上）
 *   · VTT 的 `NOTE` / `STYLE` / `REGION` 块与 cue 设置（`align:start position:0%`）
 *   · cue 内的标签：`<c.colorE5E5E5>`、`<i>`、`<b>`、`<v Roger>`、
 *     以及 YouTube 自动字幕那种逐字时间戳 `<00:00:01.240>`
 *   · 多行 cue（一条字幕被排成两行）
 *   · SRT 的序号行
 */

export interface SubtitleSegment {
  start: number;
  end: number;
  text: string;
}

export type SubtitleKind = "srt" | "vtt" | "text";

export interface SubtitleParse {
  /** "text" = 没解析出 cue，原样交给服务端按纯文本解析。 */
  kind: SubtitleKind;
  segments: SubtitleSegment[];
  /** 非空行数。只有 kind === "text" 时界面才用它做提示。 */
  lines: number;
}

/** `HH:MM:SS,mmm` / `HH:MM:SS.mmm` / `MM:SS.mmm`，毫秒可省。 */
const TIME = /(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?/;
const CUE_LINE = new RegExp(`^${TIME.source}\\s*-->\\s*${TIME.source}`);

/** VTT 里不承载字幕文字的块头。 */
const VTT_BLOCK_NOISE = /^(NOTE|STYLE|REGION)\b/;

function seconds(hours: string | undefined, minutes: string, secs: string, millis: string | undefined): number {
  const ms = millis ? Number(`0.${millis}`) : 0;
  return Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(secs) + ms;
}

/**
 * 去掉 cue 里的标记。
 *
 * `<...>` 一族全部拿掉（样式标签、说话人标签、逐字时间戳），`{\an8}` 这种
 * ASS 残留也一并去掉——它们进了转录正文只会变成一串噪声。
 */
export function stripCueMarkup(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, "")
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 统一换行、去 BOM。两者都是「记事本另存为」的默认产物。 */
function normalize(raw: string): string {
  return raw.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
}

/**
 * 解析。识别不出 cue 就回 `kind: "text"`，调用方把原文交给服务端。
 *
 * 判定顺序：有 `WEBVTT` 头 → vtt；否则只要有一条 `-->` 时间行 → srt。
 * 没有头的 VTT（有些工具会漏写）会被记成 srt——两者在这里的**解析路径完全
 * 相同**，kind 只影响界面上那句「识别到 N 句（SRT）」的措辞。
 */
export function parseSubtitles(raw: string): SubtitleParse {
  const text = normalize(raw ?? "");
  const nonEmpty = text.split("\n").filter((line) => line.trim() !== "");
  if (nonEmpty.length === 0) return { kind: "text", segments: [], lines: 0 };

  const isVtt = /^WEBVTT\b/.test(text.trimStart());
  const segments: SubtitleSegment[] = [];

  // 按空行切块。VTT 的 NOTE 块、SRT 的序号行都在块内部处理，不影响切分。
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    if (VTT_BLOCK_NOISE.test(lines[0] ?? "")) continue;

    const timeIndex = lines.findIndex((line) => CUE_LINE.test(line));
    if (timeIndex < 0) continue;
    const match = CUE_LINE.exec(lines[timeIndex] as string);
    if (!match) continue;

    const start = seconds(match[1], match[2] as string, match[3] as string, match[4]);
    const end = seconds(match[5], match[6] as string, match[7] as string, match[8]);
    // 时间行之后才是正文；之前的是序号 / cue 标识，一律丢掉。
    const body = stripCueMarkup(lines.slice(timeIndex + 1).join(" "));
    if (!body) continue;
    segments.push({ start, end: end > start ? end : start, text: body });
  }

  if (segments.length === 0) return { kind: "text", segments: [], lines: nonEmpty.length };
  segments.sort((left, right) => left.start - right.start);
  return { kind: isVtt ? "vtt" : "srt", segments, lines: nonEmpty.length };
}

/** 输入框下面那一行实时提示。 */
export function subtitleHint(parse: SubtitleParse): string {
  if (parse.lines === 0) return "支持带时间戳的纯文本，也支持直接粘贴 SRT / VTT 字幕文件的内容。";
  if (parse.kind === "text") {
    return `已输入 ${parse.lines} 行。没有识别到 SRT / VTT 结构，会按「时间戳 + 文字」的纯文本交给服务端解析。`;
  }
  return `识别到 ${parse.segments.length} 句（${parse.kind.toUpperCase()}），会按结构化字幕导入。`;
}
