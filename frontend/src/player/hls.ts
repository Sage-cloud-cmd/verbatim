/**
 * hls.js 的按需加载。
 *
 * 只有小鹅通任务、且扩展真的送来了一条画面地址时才需要它。老详情页在
 * static/detail.html（已删除）里无条件挂了一个 `<script src=cdn.jsdelivr…hls.min.js>`，
 * 于是每一个本地上传、B 站、YouTube 任务的详情页也要为它多下 ~400 KB。
 *
 * 这里改成用到才加载，但**地址、版本与 SRI 指纹一字不改**——它是老页面已经在
 * 用的同一份文件，不是新引入的依赖，也不是新的 CDN。
 * （项目规则：不新增外部依赖或 CDN。这条是沿用，不是新增。）
 *
 * 加载失败不抛错，返回 null 由调用方降级：Safari 有原生 HLS，其余情况回落到
 * 后端保存的 MP3 音轨——转录、笔记、章节都不受影响。
 */

const HLS_SRC = "https://cdn.jsdelivr.net/npm/hls.js@1.6.13/dist/hls.min.js";
const HLS_INTEGRITY = "sha384-z+tuLqMWl1/cPv7O+39RO0EURSNvorimpcCaMgeNwU+qFBx+AlUIl7jaAwg0cYil";
/** 网络受限时不无限等（与老实现给 YouTube API 的兜底同一量级）。 */
const LOAD_TIMEOUT_MS = 8000;

/** hls.js 用到的那一小块表面。装全量类型只为四个成员不值得。 */
export interface HlsInstance {
  attachMedia: (media: HTMLMediaElement) => void;
  loadSource: (url: string) => void;
  destroy: () => void;
  on: (event: string, handler: (event: string, data: { fatal?: boolean }) => void) => void;
}

export interface HlsConstructor {
  new (config: Record<string, unknown>): HlsInstance;
  isSupported: () => boolean;
  Events: { ERROR: string };
}

declare global {
  var Hls: HlsConstructor | undefined;
}

let pending: Promise<HlsConstructor | null> | null = null;

export function loadHls(): Promise<HlsConstructor | null> {
  if (globalThis.Hls) return Promise.resolve(globalThis.Hls);
  if (pending) return pending;
  pending = new Promise<HlsConstructor | null>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(globalThis.Hls ?? null);
    };
    const script = document.createElement("script");
    script.src = HLS_SRC;
    script.integrity = HLS_INTEGRITY;
    script.crossOrigin = "anonymous";
    script.async = true;
    script.addEventListener("load", finish, { once: true });
    script.addEventListener("error", finish, { once: true });
    window.setTimeout(finish, LOAD_TIMEOUT_MS);
    document.head.append(script);
  }).then((ctor) => {
    // 失败不缓存：用户可能只是这一次断网，下次挂载还该再试一遍。
    if (!ctor) pending = null;
    return ctor;
  });
  return pending;
}
