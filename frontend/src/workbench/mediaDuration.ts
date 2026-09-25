/**
 * 上传前的时长预检。
 *
 * 后端只收 60 分钟以内的媒体（`MAX_MEDIA_DURATION_SECONDS`）。过去这一条是
 * **传完之后**才知道的：一个 1.2 GB 的两小时录像要在 4G 上传十几分钟，然后
 * 得到一句 400。浏览器其实不需要读完整个文件就能知道时长——`<video>` 的
 * `loadedmetadata` 只要文件头那几十 KB。
 *
 * 三条边界都写进 `durationVerdict`，因为它们全是「判错了不会报错」的：
 *   · 读不到时长（音频容器没写、浏览器不认这个编码）→ **放行**。
 *     宁可让服务端去拒绝，也不能因为前端读不出来就把一个合法文件挡在门外。
 *   · 恰好等于上限 → 放行。后端是 `>` 才拒，前端严一格就会出现
 *     「网页说太长、接口其实收」的不一致。
 *   · Infinity / NaN / 0 → 当成读不到，放行（流式 webm 的时长常常是 Infinity）。
 */
import { MAX_MEDIA_SECONDS, MAX_UPLOAD_BYTES, type CapacitySnapshot } from "../api/tasks.ts";
import { formatBytes } from "./format.ts";

export type DurationVerdict =
  | { ok: true; reason: null }
  | { ok: false; reason: string };

/** 秒 → `1 小时 06 分`，只给这一句提示用。 */
export function describeSeconds(seconds: number): string {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours} 小时 ${String(minutes).padStart(2, "0")} 分`;
  return `${minutes} 分 ${String(total % 60).padStart(2, "0")} 秒`;
}

export interface MediaLimits {
  seconds: number;
  bytes: number;
}

/** 真实上限以 /api/capacity 为准；还没回来或服务端版本旧时回落到常量。 */
export function mediaLimitsOf(capacity: CapacitySnapshot | undefined): MediaLimits {
  return {
    seconds: capacity?.max_media_seconds ?? MAX_MEDIA_SECONDS,
    bytes: capacity?.max_media_bytes ?? MAX_UPLOAD_BYTES,
  };
}

/** 上限秒数 → 提示里那句「60 分钟」/「3 小时」。跟着服务端配置走，不写死。 */
export function describeMinutesLimit(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes % 60 === 0 && minutes >= 60) return `${minutes / 60} 小时`;
  return `${minutes} 分钟`;
}

/** 上限字节 → 「4 GiB」/「500 MiB」。只给提示文案用，不参与判定。 */
export function describeBytesLimit(bytes: number): string {
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MiB`;
  const gib = bytes / 1024 ** 3;
  return `${Number.isInteger(gib) ? gib : gib.toFixed(1)} GiB`;
}

/** 超过大小上限时的说明。上限跟着服务端配置走，不写死。 */
export function oversizeReason(fileBytes: number, maxBytes: number): string {
  return `单文件不能超过 ${describeBytesLimit(maxBytes)}，这个文件是 ${formatBytes(fileBytes)}`;
}

/**
 * @param seconds `<video>/<audio>` 读出来的时长；读不到时传 null。
 */
export function durationVerdict(
  seconds: number | null,
  limitSeconds: number = MAX_MEDIA_SECONDS,
): DurationVerdict {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
    return { ok: true, reason: null };
  }
  if (seconds <= limitSeconds) return { ok: true, reason: null };
  const limitMinutes = Math.round(limitSeconds / 60);
  return {
    ok: false,
    reason: `这个文件有 ${describeSeconds(seconds)}，超过 ${limitMinutes} 分钟上限。请先剪短再上传。`,
  };
}

/**
 * 读一个本地文件的时长。
 *
 * 只解析元数据：给 `<video>` 一个 blob URL，等 `loadedmetadata`。视频文件用
 * `<video>` 读（它同时能读纯音频），拿不到就当读不到。3 秒还没有结果就放弃
 * ——预检的意义是省掉一次十几分钟的上传，不是让用户先等三秒再看到进度条。
 */
export function probeDuration(file: File, timeoutMs = 3000): Promise<number | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") {
      resolve(null);
      return;
    }
    const url = URL.createObjectURL(file);
    const element = document.createElement("video");
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      element.removeAttribute("src");
      // load() 让已经开始的网络/解码停下来，否则 blob 会被这个游离元素按住。
      try {
        element.load();
      } catch {
        /* 某些浏览器在 removeAttribute 之后 load() 会抛，忽略 */
      }
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    element.preload = "metadata";
    element.muted = true;
    element.addEventListener("loadedmetadata", () => finish(element.duration), { once: true });
    element.addEventListener("error", () => finish(null), { once: true });
    element.src = url;
  });
}
