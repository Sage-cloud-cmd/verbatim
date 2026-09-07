/**
 * 录音的纯逻辑：能力检测、编码挑选、计时与文件名、错误翻译。
 *
 * 老代码把这些揉在两个事件处理器里，于是有三个缺陷跟着走：
 *   1. `recordingSupported()` 只看 `navigator.mediaDevices` 存在与否。**非安全
 *      上下文下 `navigator.mediaDevices` 整个是 undefined**，那条分支侥幸成立；
 *      但 http 页面上真正该说的是「这个地址不是 HTTPS，浏览器不给麦克风」，
 *      而用户看到的是「此浏览器不支持…请改用文件上传」——照着换浏览器也没用。
 *   2. 错误只分「NotAllowedError」和「其他」。没插麦克风（NotFoundError）与
 *      被别的软件占用（NotReadableError）都掉进「无法开始录制：<英文原文>」。
 *   3. **没有时长上限**。后端 `MAX_MEDIA_DURATION_SECONDS` 是 60 分钟，录到
 *      61 分钟的人会在上传完成之后才被拒绝——整段录音白录。
 */
// 带 .ts 后缀的理由同 storageState.ts：这个模块要能被 node --test 直接跑。
import { MAX_MEDIA_SECONDS } from "../api/tasks.ts";

/** 与老代码同一份候选表，顺序即优先级。 */
export const RECORDING_MIME_CHOICES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
] as const;

/** 挑一个浏览器真的能录的容器。`isSupported` 由调用方注入，便于纯函数测试。 */
export function pickRecordingMime(isSupported: (type: string) => boolean): string {
  return RECORDING_MIME_CHOICES.find((type) => isSupported(type)) ?? "";
}

export interface RecordingEnvironment {
  /** `window.isSecureContext`。http 页面（localhost 之外）拿不到麦克风。 */
  secureContext: boolean;
  hasMediaDevices: boolean;
  hasRecorder: boolean;
  /** `pickRecordingMime` 的结果。 */
  mime: string;
}

export interface RecordingSupport {
  supported: boolean;
  /** 不支持时**可执行**的一句话；支持时是空串。 */
  reason: string;
}

export function recordingSupport(env: RecordingEnvironment): RecordingSupport {
  if (!env.secureContext) {
    return {
      supported: false,
      reason: "当前地址不是 HTTPS，浏览器不允许网页使用麦克风。请改用文件上传，或通过 HTTPS 打开本站。",
    };
  }
  if (!env.hasMediaDevices || !env.hasRecorder || !env.mime) {
    return {
      supported: false,
      reason: "此浏览器不支持兼容的 MediaRecorder 音频录制，请改用文件上传。",
    };
  }
  return { supported: true, reason: "" };
}

/** `MM:SS`。超过 60 分钟不会发生（到点自动停），所以不做小时位。 */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

/** 上限直接引后端那一份常量，不在这里再写一个 3600。 */
export const MAX_RECORDING_SECONDS = MAX_MEDIA_SECONDS;

export function recordingLimitText(): string {
  return `单次录音最长 ${Math.round(MAX_RECORDING_SECONDS / 60)} 分钟，到点会自动停止并开始上传。`;
}

/** 到点没有？到点了就必须停——后端会拒收超时长的媒体。 */
export function reachedRecordingLimit(seconds: number): boolean {
  return seconds >= MAX_RECORDING_SECONDS;
}

/** mp4 容器要用 .m4a，否则 .webm。与老代码一致。 */
export function recordingExtension(mime: string): string {
  return mime.includes("mp4") ? "m4a" : "webm";
}

export function recordingFileName(mime: string, at: Date): string {
  const stamp = at.toISOString().replace(/[:.]/g, "-");
  return `recording-${stamp}.${recordingExtension(mime)}`;
}

/**
 * getUserMedia 的四种结局。前三种都有各自**不同的**解决动作，
 * 把它们合并成一句「无法开始录制」等于让用户自己去猜。
 */
export function describeRecorderError(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "麦克风权限被拒绝。请在地址栏左侧的站点设置里把「麦克风」改成允许，然后重试。";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "没有找到麦克风。请接上麦克风或耳机后重试。";
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return "麦克风被其他程序占用。请关掉正在使用麦克风的软件（会议、录音应用）后重试。";
  }
  return error instanceof Error && error.message
    ? `无法开始录制：${error.message}`
    : "无法开始录制，请重试";
}
