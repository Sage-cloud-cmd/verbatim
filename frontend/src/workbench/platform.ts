/**
 * 来源类型 → 形状 / 名称 / 提交路径。
 *
 * v3 的规则：**形状 = 平台，颜色 = 状态**，两个维度刻意分离。
 * 所以这里只回形状 id 与文案，一个颜色都不出。
 */
import type { TaskSummary } from "../api/tasks";

export type PlatformShape = "bili" | "douyin" | "xiaoe" | "youtube" | "file" | "caption";

export interface PlatformInfo {
  shape: PlatformShape;
  name: string;
  /** 是否只能通过 Chrome 扩展提交（服务端不抓取）。 */
  viaExtension: boolean;
}

const TABLE: Record<string, PlatformInfo> = {
  bilibili: { shape: "bili", name: "B 站", viaExtension: false },
  youtube: { shape: "youtube", name: "YouTube", viaExtension: true },
  douyin: { shape: "douyin", name: "抖音", viaExtension: true },
  xiaoe: { shape: "xiaoe", name: "小鹅通", viaExtension: true },
  upload: { shape: "file", name: "本地文件", viaExtension: false },
  recording: { shape: "file", name: "录音", viaExtension: false },
  demo: { shape: "file", name: "演示任务", viaExtension: false },
};

const UNKNOWN: PlatformInfo = { shape: "file", name: "其他来源", viaExtension: false };

export function platformOf(task: TaskSummary): PlatformInfo {
  // 导入的字幕不是「从某个平台抓来的媒体」，它自己就是一种来源形状。
  if (task.imported_transcript) return { shape: "caption", name: "导入字幕", viaExtension: true };
  return TABLE[task.source_type] ?? UNKNOWN;
}

/* ── 链接识别：提交之前就把「这条能不能直接提交」说清楚 ────────────────
   服务端只接受 B 站链接（intake.py 的 url_task 对 youtube/douyin/xiaoe 一律 400）。
   老前端要等用户点了提交才把这句话告诉他。这里在输入阶段就判定。 */

export type DetectedKind = "bilibili" | "youtube" | "douyin" | "xiaoe" | "url" | "empty";

export interface Detected {
  kind: DetectedKind;
  /** 能否直接从网页提交。false 时提交按钮禁用并给出 reason。 */
  submittable: boolean;
  label: string;
  reason?: string;
}

const PATTERNS: Array<[DetectedKind, RegExp]> = [
  ["bilibili", /(^|\.)bilibili\.com|(^|\.)b23\.tv/i],
  ["youtube", /(^|\.)youtube\.com|(^|\.)youtu\.be/i],
  ["douyin", /(^|\.)douyin\.com|(^|\.)iesdouyin\.com/i],
  ["xiaoe", /(^|\.)xiaoe-tech\.com|(^|\.)xet\.tech|(^|\.)xiaoeknow\.com/i],
];

const EXTENSION_HINT: Record<string, string> = {
  youtube: "YouTube 不能从服务端抓取，请安装 Chrome 扩展后在视频页提交",
  douyin: "抖音不能从服务端抓取，请安装 Chrome 扩展后在视频页提交",
  xiaoe: "小鹅通需要打开具体的播放页，再用 Chrome 扩展读取音轨",
};

/** 从粘贴文本里挖出第一个 http(s) 链接：分享文案里往往还带一堆前后缀。 */
export function extractUrl(raw: string): string | null {
  const match = /https?:\/\/[^\s"'<>）)】]+/i.exec(raw);
  return match ? match[0] : null;
}

export function detect(raw: string): Detected {
  const text = raw.trim();
  if (!text) return { kind: "empty", submittable: false, label: "" };

  const url = extractUrl(text);
  if (!url) {
    return {
      kind: "empty",
      submittable: false,
      label: "",
      reason: "没识别出链接。粘贴一个视频地址，或点「选择文件」上传本地文件",
    };
  }

  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return { kind: "url", submittable: false, label: "", reason: "这个链接看起来不完整" };
  }

  for (const [kind, pattern] of PATTERNS) {
    if (!pattern.test(host)) continue;
    if (kind === "bilibili") {
      return { kind, submittable: true, label: "已识别 B 站链接，提交时会自动清理分享文案" };
    }
    const hint = EXTENSION_HINT[kind] ?? "该平台需要通过 Chrome 扩展提交";
    return { kind, submittable: false, label: "", reason: hint };
  }

  return {
    kind: "url",
    submittable: false,
    label: "",
    reason: "目前只支持 B 站链接直接提交；其他平台请用 Chrome 扩展，本地文件请用「选择文件」",
  };
}
