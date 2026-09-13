/**
 * 来源判定与嵌入地址 —— 播放适配里唯一不碰 DOM 的一层。
 *
 * 这些正则和地址拼法全部**照搬** static/detail.js（已删除）。它们不是随手写的：
 * 每一条都对应一次线上排查（B 站只认 BV 号、抖音只认 8–32 位数字 id、
 * 小鹅通只认那一个签名域名下 /drm/ 里的 m3u8）。重建时把它们原样搬过来，
 * 只做两件事：加类型、抽成纯函数以便单测。**不要「顺手放宽」任何一条**。
 *
 * 安全边界（项目规则，写在这里是因为违反它最容易发生在本文件）：
 *   · 抖音与小鹅通的临时媒体信息不得写入数据库、日志或文档。
 *     本文件不 console、不 localStorage、不把地址拼进任何错误文案。
 *   · 服务端不抓取 YouTube 媒体。这里只产出官方 iframe 的 videoId。
 */

/** 播放形态。`choosePlayback` 的判定结果，决定挂哪一套适配器。 */
export type PlaybackKind = "xiaoe-hls" | "local" | "bilibili" | "youtube" | "douyin" | "origin";

export interface PlaybackChoice {
  kind: PlaybackKind;
  /** 平台视频 id（bilibili = BV 号，youtube / douyin = 视频 id）。 */
  videoId?: string;
  /**
   * 播放形态指纹。与上一次相同就不重建播放器——否则 3 秒一次的任务轮询
   * （processing→success、片段变多）会把正在观看的画面重载掉。
   * 老实现 configurePlayer 用的就是这个 key，行为必须保留。
   */
  key: string;
}

/** B 站只支持 BV 号；av 号早已不是主链接形态，服务端也按 BV 存。 */
export function bvidOf(source: string | null | undefined): string | null {
  const match = /\/video\/(BV[0-9A-Za-z]+)/.exec(source || "");
  return match?.[1] ?? null;
}

export function youtubeIdOf(source: string | null | undefined): string | null {
  const text = source || "";
  const match =
    /[?&]v=([A-Za-z0-9_-]{6,20})/.exec(text) || /youtu\.be\/([A-Za-z0-9_-]{6,20})/.exec(text);
  return match?.[1] ?? null;
}

export function douyinIdOf(source: string | null | undefined): string | null {
  const match = /^https:\/\/(?:www\.|m\.)?douyin\.com\/video\/([0-9]{8,32})\/?(?:[?#]|$)/.exec(
    source || "",
  );
  return match?.[1] ?? null;
}

/* ── B 站 ──────────────────────────────────────────────────────────────── */

/**
 * B 站外链播放器没有公开的 play/pause/seek 接口，只有 URL 参数。
 * 所以「跳到某一刻」= 带着 `t=` 重新载入 iframe（约 1 秒缓冲）。
 * 这不是偷懒，是这个平台开放的全部控制面。
 */
export function biliEmbedUrl(bvid: string, seconds: number, autoplay: boolean): string {
  const t = Math.max(0, Math.floor(Number(seconds) || 0));
  return (
    `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}` +
    `&page=1&danmaku=0&autoplay=${autoplay ? 1 : 0}&high_quality=1${t ? `&t=${t}` : ""}`
  );
}

/* ── 抖音 ──────────────────────────────────────────────────────────────── */

export const DOUYIN_PLAYER_ORIGIN = "https://open.douyin.com";
/** 与 extension/douyin-player-bridge.js 里的常量必须逐字相同。 */
export const DOUYIN_PLAYER_BRIDGE = "video-transcriber-douyin-player-v1";
/**
 * 抖音官方嵌入页在窄 iframe 里仍然渲染 1280px 的桌面画布，直接 width:100%
 * 只会露出左上角。外层舞台按这个实测尺寸等比缩放，iframe 本身仍是官方页面、
 * 官方视频流——我们不接触媒体地址。
 */
export const DOUYIN_EMBED_WIDTH = 1280;
export const DOUYIN_EMBED_HEIGHT = 755;

export function douyinEmbedUrl(videoId: string, nonce: string): string {
  return (
    `${DOUYIN_PLAYER_ORIGIN}/player/video?vid=${encodeURIComponent(videoId)}` +
    `&autoplay=0&vt_nonce=${encodeURIComponent(nonce)}`
  );
}

/** 每次挂载一枚随机 nonce：桥两端用它 + 父窗口来源 + 视频 id 做三重校验。 */
export function douyinNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

/* ── 小鹅通 ────────────────────────────────────────────────────────────── */

/** 与 extension/xiaoe-workbench.js 的 SOURCE 常量必须逐字相同。 */
export const XIAOE_BRIDGE_SOURCE = "vt-xiaoe-workbench-v1";

/**
 * 只接受小鹅通签名域名下 /drm/ 里的 m3u8，其余一律当作不可信输入丢弃。
 *
 * 校验逐条照搬老实现：https、无账号密码、端口只能是默认、主机名精确匹配、
 * 路径必须含 /drm/ 且以 .m3u8 结尾、长度上限 12000。这条地址是**临时凭据**：
 * 它只活在浏览器会话里，绝不落库、绝不进日志、绝不出现在任何错误文案里。
 * 本函数因此只返回 href 或空串，不解释「为什么不合格」。
 */
export function trustedXiaoePlaybackUrl(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text || text.length > 12000) return "";
  try {
    const url = new URL(text);
    if (url.protocol !== "https:") return "";
    if (url.username || url.password) return "";
    if (url.port && url.port !== "443") return "";
    if (url.hostname.toLowerCase() !== "encrypt-k-vod.xet.tech") return "";
    const path = url.pathname.toLowerCase();
    if (!path.endsWith(".m3u8") || !path.includes("/drm/")) return "";
    return url.href;
  } catch {
    return "";
  }
}

/* ── 形态判定 ──────────────────────────────────────────────────────────── */

const AUDIO_EXTENSION = /\.(m4a|mp3|wav|ogg|aac|flac)$/;

/**
 * 这份本地媒体是不是纯音频。
 *
 * 录音与小鹅通导入的都是音轨；平台任务已经零存储，不会再落本地媒体。
 * 判定为真时播放器叠一张封面卡，免得用户对着一块纯黑等画面。
 */
export function isAudioOnly(task: { source_type: string; media_path: string | null }): boolean {
  if (task.source_type === "recording" || task.source_type === "xiaoe") return true;
  return AUDIO_EXTENSION.test((task.media_path || "").toLowerCase());
}

export interface PlaybackTask {
  id: string;
  source_type: string;
  source: string | null;
  media_path: string | null;
}

/**
 * 决定这条任务该挂哪一套播放器。
 *
 * 顺序有意义：小鹅通的临时画面优先于它自己保存的 MP3（有画面当然看画面），
 * 本地媒体优先于平台嵌入（本地的能精确 seek），平台嵌入优先于原站回落。
 *
 * @param xiaoePlaybackUrl 扩展刚送来的、已通过 trustedXiaoePlaybackUrl 的地址。
 *                         这里只用它的「有没有」和一个自增代次，不把地址本身
 *                         写进 key —— key 会出现在 DOM 属性里。
 * @param xiaoeGeneration  小鹅通画面的代次。地址换了就 +1，用来触发重挂。
 */
export function choosePlayback(
  task: PlaybackTask,
  xiaoePlaybackUrl: string,
  xiaoeGeneration: number,
): PlaybackChoice {
  if (task.source_type === "xiaoe" && xiaoePlaybackUrl) {
    return { kind: "xiaoe-hls", key: `xiaoe-hls:${task.id}:${xiaoeGeneration}` };
  }
  if (task.media_path) {
    return { kind: "local", key: `media:${task.media_path}` };
  }
  const bvid = task.source_type === "bilibili" ? bvidOf(task.source) : null;
  if (bvid) return { kind: "bilibili", videoId: bvid, key: `bili:${bvid}` };

  const ytid = task.source_type === "youtube" ? youtubeIdOf(task.source) : null;
  if (ytid) return { kind: "youtube", videoId: ytid, key: `yt:${ytid}` };

  const dyid = task.source_type === "douyin" ? douyinIdOf(task.source) : null;
  if (dyid) return { kind: "douyin", videoId: dyid, key: `douyin:${dyid}` };

  return { kind: "origin", key: `origin:${task.source_type || ""}` };
}

/** 原站按钮的文案。没有可打开的原站时返回 null，不要伪造一个「去原站」。 */
export function originButtonLabel(sourceType: string): string {
  if (sourceType === "bilibili") return "去 B 站观看原视频";
  if (sourceType === "youtube") return "去 YouTube 观看原视频";
  if (sourceType === "douyin") return "去抖音观看原视频";
  return "打开原视频";
}
