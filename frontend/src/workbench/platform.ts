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

/**
 * 这一行的正确出路是不是「把文件再传一次」。
 *
 * 后端 `domain/task_retry.py` 里，`source_type === "upload"` 的失败任务只有
 * **一个**不能重试的理由：本地媒体已经被清理掉了（`_LOCAL_MEDIA_SOURCES`
 * 那一支，文案是「上传媒体已不存在，请重新上传」）。demo / 抖音 / 导入字幕
 * 各有各的来源类型或 `imported_transcript` 标记，不会落进这一支。
 *
 * 所以这里按**字段**判定，不去匹配那句中文——后端改一个字，字符串匹配就
 * 静默失效，而失效的表现只是按钮换回了「重试」，点下去必得 409。
 */
export function needsReupload(task: TaskSummary): boolean {
  return (
    task.status === "failed" &&
    !task.retryable &&
    !task.imported_transcript &&
    task.source_type === "upload"
  );
}

export function platformOf(task: TaskSummary): PlatformInfo {
  // 导入的字幕不是「从某个平台抓来的媒体」，它自己就是一种来源形状。
  if (task.imported_transcript) return { shape: "caption", name: "导入字幕", viaExtension: true };
  return TABLE[task.source_type] ?? UNKNOWN;
}

/* ── 链接识别：提交之前就把「这条能不能直接提交」说清楚 ────────────────
   服务端只接受 B 站链接（intake.py 的 url_task 对 youtube/douyin/xiaoe 一律 400）。
   老前端要等用户点了提交才把这句话告诉他。这里在输入阶段就判定。 */

export type DetectedKind = "bilibili" | "youtube" | "douyin" | "xiaoe" | "url" | "empty";

/**
 * 「那我现在该怎么办」——提示里那几颗按钮。
 *
 * 说明文字本身是对的（「抖音不能从服务端抓取，请安装 Chrome 扩展」），但它是
 * 一条**死胡同**：屏幕上没有任何东西可以点。手机上尤其明显，用户刚从抖音复制
 * 完链接切过来，读到这句话之后唯一能做的事是把输入框清空。
 *
 * 所以判定结果除了「为什么不行」，还要带上「现在能走哪几条路」。渲染成什么
 * （按钮 / 链接 / 菜单）由 Composer 决定，这里只说有哪几条。
 */
export type DetectedAction = "paste" | "file" | "extension";

export interface Detected {
  kind: DetectedKind;
  /** 能否直接从网页提交。false 时提交按钮禁用并给出 reason。 */
  submittable: boolean;
  label: string;
  reason?: string;
  /** 提示旁边该出现哪几颗动作按钮。空数组 = 这条提示不需要出路（它本身就是好消息）。 */
  actions?: DetectedAction[];
}

/** 三个「服务端抓不到」的平台共用的出路：先粘字幕，或者直接传本地文件。 */
const EXTENSION_ACTIONS: DetectedAction[] = ["paste", "file"];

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
      reason: "没识别出链接。粘贴一个视频地址，或者直接上传本地文件",
      actions: ["file"],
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
    return { kind, submittable: false, label: "", reason: hint, actions: EXTENSION_ACTIONS };
  }

  return {
    kind: "url",
    submittable: false,
    label: "",
    // 出路已经是旁边那两颗按钮了，句子里不再复述一遍「请用『选择文件』」——
    // 同一件事说两遍，读的人还得先分辨这是两条路还是一条。
    reason: "目前只有 B 站链接可以直接提交",
    actions: EXTENSION_ACTIONS,
  };
}
