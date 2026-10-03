import { defineConfig } from "wxt";
import { ALL_PLATFORM_MATCHES, BUILT_IN_SERVER_PATTERNS } from "./src/config";

/** The 时间环 mark, rendered from apps/web/public/favicon.svg into public/icon/. */
const ICONS = { 16: "icon/16.png", 32: "icon/32.png", 48: "icon/48.png", 128: "icon/128.png" };

/**
 * Pins the extension ID (mhfilfenpgfeapdjdfadbihibncmbhkd) whatever folder it is loaded from. People
 * install the site's zip unpacked; with the ID fixed, loading a newer version replaces the old one
 * in place and keeps its storage (the token), instead of adding a second copy. Only the public half
 * exists: nothing is signed. A store upload must leave this field out.
 */
const KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuUTKn/a1FGryGp6cJf67JYsk9UbvAeZv6H1tgdfGLt6QoDdxqCthsFKgpWzkXLv4PIKXW+FIyQrP9sexSOGoZmNXWPf0TueWVOilgLUjp/3Sbqed8xW+ajXcRvCXAuT0p8OaYmYy5fuKMDM/U47zLuD6BUejRI/8bASEjJerkdl6LDKcU3JF03NkioLXe304acSpzjFjbGV4Y9MjuGmqjNqov12m1/66tnreafEH92f0yZSsHFFiW5oCOM9pDghHUNljn5QUwB34ZIUcHbisWo5mFVId7vvRlwvTkRpBmlrZLPPu2Tz1eiaPT/fhr+mZSkyJdqVdzrd9/m7wYSsl6QIDAQAB";

// Permissions stay exactly: storage, scripting, activeTab, alarms, plus the video sites and the
// Verbatim server. No cookies, tabCapture, offscreen or externally_connectable.
export default defineConfig({
  srcDir: "src",
  imports: false,
  manifest: {
    name: "Verbatim",
    key: KEY,
    icons: ICONS,
    description: "把视频页面上的字幕和音频交给 Verbatim 转成文字。",
    permissions: ["storage", "scripting", "activeTab", "alarms"],
    host_permissions: [...ALL_PLATFORM_MATCHES, ...BUILT_IN_SERVER_PATTERNS],
    optional_host_permissions: ["https://*/*"],
    // On a video page the toolbar button (and its shortcut) opens the in-page panel; the popup is
    // switched off per tab by the background.
    action: { default_title: "Verbatim", default_icon: ICONS },
    commands: {
      _execute_action: { suggested_key: { default: "Alt+Shift+V" } },
    },
  },
});
