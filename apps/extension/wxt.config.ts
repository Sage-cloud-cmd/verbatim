import { defineConfig } from "wxt";
import { ALL_PLATFORM_MATCHES, BUILT_IN_SERVER_PATTERNS } from "./src/config";

/** The 时间环 mark, rendered from apps/web/public/favicon.svg into public/icon/. */
const ICONS = { 16: "icon/16.png", 32: "icon/32.png", 48: "icon/48.png", 128: "icon/128.png" };

// Permissions stay exactly: storage, scripting, activeTab, alarms, plus the video sites and the
// Verbatim server. No cookies, tabCapture, offscreen or externally_connectable.
export default defineConfig({
  srcDir: "src",
  imports: false,
  manifest: {
    name: "Verbatim",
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
