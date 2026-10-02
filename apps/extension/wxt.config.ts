import { defineConfig } from "wxt";
import { ALL_PLATFORM_MATCHES, BUILT_IN_SERVER_PATTERNS } from "./src/config";

// Permissions stay exactly: storage, scripting, activeTab, alarms, plus the video sites and the
// Verbatim server. No cookies, tabCapture, offscreen or externally_connectable.
export default defineConfig({
  srcDir: "src",
  imports: false,
  manifest: {
    name: "Verbatim",
    description: "把视频页面上的字幕和音频交给 Verbatim 转成文字。",
    permissions: ["storage", "scripting", "activeTab", "alarms"],
    host_permissions: [...ALL_PLATFORM_MATCHES, ...BUILT_IN_SERVER_PATTERNS],
    optional_host_permissions: ["https://*/*"],
    // On a video page the toolbar button (and its shortcut) opens the in-page panel; the popup is
    // switched off per tab by the background.
    action: { default_title: "Verbatim" },
    commands: {
      _execute_action: { suggested_key: { default: "Alt+Shift+V" } },
    },
  },
});
