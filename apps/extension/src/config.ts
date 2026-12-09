// Build-time and run-time constants. `wxt.config.ts` and the content-script definitions import
// this file too, so it must stay free of browser APIs and side effects.

/**
 * The Verbatim server the extension talks to until the person picks another one in the options
 * page. Changing this one constant moves the default server, its host permission and the pairing
 * bridge together; local development picks `http://localhost:5320` in the options page.
 */
export const DEFAULT_SERVER = "https://verbatim.0798520.xyz";

/** `http://localhost:5320` → `http://localhost/*` (match patterns cannot name a port). */
export function originMatchPattern(origin: string): string {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

/** Origins the manifest already covers; any other server needs a runtime-granted permission. */
export const BUILT_IN_SERVER_PATTERNS = [
  ...new Set([originMatchPattern(DEFAULT_SERVER), "http://localhost/*"]),
];

export const PLATFORM_MATCHES = {
  youtube: ["https://www.youtube.com/*", "https://m.youtube.com/*"],
  bilibili: ["https://www.bilibili.com/*", "https://m.bilibili.com/*"],
  douyin: ["https://www.douyin.com/*", "https://m.douyin.com/*"],
  /**
   * 小鹅通's own domains, under which each shop has subdomains named by its id (电脑版
   * `*.pc.xiaoe-tech.com`, 手机版 `*.h5.xet.pomoho.com`…). A shop on its own domain is turned on
   * from the popup and registered at runtime (`background/xiaoe-shops.ts`).
   */
  xiaoe: [
    "https://*.xiaoe-tech.com/*",
    "https://*.xiaoeknow.com/*",
    "https://*.xiaoecloud.com/*",
    "https://*.xet.pomoho.com/*",
    "https://*.xet.citv.cn/*",
    "https://*.xet-pc.citv.cn/*",
  ],
  /** 学丞教育: course pages, whose panel hands lessons over (`content/course.ts`). */
  xuecheng: ["https://ixuecheng.cn/*", "https://www.ixuecheng.cn/*"],
};

export const ALL_PLATFORM_MATCHES = Object.values(PLATFORM_MATCHES).flat();

/** The website's page that installs, updates and connects the extension. */
export const CONNECT_PATH = "/connect/extension";

/** Where WXT writes the pairing bridge; the background registers it again for a custom server. */
export const BRIDGE_SCRIPT = "content-scripts/verbatim.js";
export const PLATFORM_SCRIPT = "content-scripts/platform.js";
