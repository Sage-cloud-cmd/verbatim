// Every phone-, tablet- and app-specific word on the phone page (/mobile), the share page (/share)
// and the phone entry points lives here: what to tap, what each system and app calls it, and the
// DeepTutor path. Adjust wording here only; the pages read it from this file.
//
// Friends mostly learn in DeepTutor, which calls Verbatim itself: the page leads with that, and
// using Verbatim directly comes after. The server fetches Bilibili, Douyin and public links
// itself. It cannot fetch 小鹅通 or YouTube, so on a phone those are screen-recorded first, then
// uploaded; so is a Douyin video the server could not get, saved from the app instead.
//
// In the strings: 「…」 is something on screen to tap (drawn bold); {name} is an icon from
// components/icons.gen.ts drawn inline (the test checks every name exists).
import type { BrowserEnv, MobileBrowser, MobileOs } from "../../lib/browser";

/** Numbered taps, then quieter lines under them. */
export type Recipe = { steps: string[]; hints: string[] };

/** Which system's steps are showing; the person's own is picked first. */
export const systems = [
  { value: "ios", label: "iPhone、iPad" },
  { value: "android", label: "安卓、鸿蒙" },
] as const satisfies readonly { value: MobileOs; label: string }[];

/** The one the page shows when the device does not say (a computer): most friends use Android. */
export const defaultSystem: MobileOs = "android";

// ------------------------------------------------------------------ the page's head

export const page = {
  title: "在手机和平板上用",
};

// ------------------------------------------------------------------ 1. DeepTutor first

export const deepTutor = {
  url: "https://deeptutor.0798520.xyz",
  open: "打开 DeepTutor",
  title: "最省事：交给 DeepTutor",
  /** Links the server can fetch: nothing to save first. */
  links: {
    label: "B 站、抖音、公开的音视频链接",
    steps: ["在 App 里点「分享」→「复制链接」", "发给 DeepTutor，说「帮我转录」"],
  },
  /** Everything else goes through a file, and DeepTutor hands out a one-time upload link for it. */
  files: {
    label: "小鹅通、YouTube、录屏",
    steps: ["先录屏存到手机", "跟 DeepTutor 说「帮我转录」", "点它给的上传链接，选录屏"],
  },
};

// ------------------------------------------------------------------ 2. saving to the phone

export const saving = {
  title: "先把视频存到手机",
  lead: "抖音链接转不了时才需要保存。",
};

/**
 * 抖音, when the server could not fetch the link: its own 「保存本地」. Creators can turn saving
 * off; then record the screen.
 */
export const douyinSave: Recipe = {
  steps: ["点视频右下角的「分享」", "第二排往左滑，点「保存本地」"],
  hints: ["没有「保存本地」就改用录屏。"],
};

/**
 * Recording the screen with the app's own sound, for everything that cannot be saved. Recordings
 * without sound are refused on upload, so the sound settings come first.
 */
export const screenRecord: Record<MobileOs, Recipe> = {
  ios: {
    steps: [
      "关掉静音，打开视频停在开头",
      "从右上角下滑，点「屏幕录制」",
      "回到视频从头播放",
      "放完点顶部红点，选「停止」",
    ],
    hints: [
      "小鹅通 App 录不了：改在微信里打开课程录。",
      "没有「屏幕录制」：长按控制中心空白处添加。",
    ],
  },
  android: {
    steps: [
      "打开视频，停在开头",
      "从顶部下拉，点「屏幕录制」或「录屏」",
      "声音只录手机声音，不录麦克风",
      "从头播放，放完下拉点停止",
    ],
    hints: [
      "华为：麦克风保持关闭。",
      "小米：齿轮里「声音来源」选「系统内录」。",
      "其他手机：声音选「设备音频」。",
    ],
  },
};

export const recordTitle = "录屏：小鹅通、YouTube";
export const douyinTitle = "抖音：保存到手机";

// ------------------------------------------------------------------ 3. Verbatim directly

export const direct = {
  title: "也可以直接用 Verbatim",
};

/** 放到主屏幕, per system and browser (Apple's zh-CN guide for iOS 27; the browsers' own menus). */
export function homeScreen(system: MobileOs, browser: MobileBrowser | null): Recipe {
  if (system === "ios") {
    const safari = browser === "safari" || browser === null;
    return {
      steps: [
        safari ? "点「⋯」→「共享」，或直接点 {ios_share}" : "点浏览器的共享按钮 {ios_share}",
        "往下滑，点「添加到主屏幕」",
        "打开「作为网页 App 打开」，点「添加」",
      ],
      hints: [safari ? "没有这项：点最底下「编辑操作」加上。" : "找不到就换 Safari 打开。"],
    };
  }
  switch (browser) {
    case null:
    case "chrome":
      return {
        steps: ["点 Chrome 地址栏右边的「⋮」", "选「安装并创建快捷方式」", "点「安装」"],
        hints: [],
      };
    case "huawei":
      return { steps: ["点华为浏览器的菜单「∷」", "点「添加至桌面」"], hints: [] };
    case "xiaomi":
      return {
        steps: ["点小米浏览器的菜单", "点「工具箱」→「添加快捷方式」", "选「手机桌面」"],
        hints: ["提示没权限：在设置里允许「创建桌面快捷方式」。"],
      };
    case "edge":
      // Not checked against Edge for Android yet.
      return {
        steps: ["点 Edge 底部的菜单按钮", "选「添加到手机」", "点「安装」或「添加」"],
        hints: [],
      };
    default:
      return {
        steps: ["打开浏览器的菜单", "找「添加到桌面」，点它"],
        hints: ["找不到就换手机自带的浏览器。"],
      };
  }
}

export const homeScreenCopy = {
  title: "放到主屏幕",
  /** The browser's own install prompt, where it offers one (Android Chrome and Edge). */
  install: "安装到桌面",
  orSteps: "或者按步骤：",
  /** On a computer: the address to open on the phone. */
  fromComputer: "用手机打开这个地址。",
  copied: "已复制，发到手机上打开",
};

/** A chat app's built-in browser: open the page in a real browser first. */
export function openInBrowser(env: BrowserEnv): Recipe & { title: string } {
  const wechat = env.name === "微信" || env.name === "企业微信";
  const item = env.mobileOs === "ios" ? "在默认浏览器中打开" : "在浏览器打开";
  return {
    title: "先用浏览器打开",
    steps: wechat
      ? ["点右上角的「…」", `选「${item}」`]
      : ["点右上角的「…」或「⋮」", "选「在浏览器打开」或「用浏览器打开」"],
    hints: ["没有这项就复制下面的链接。"],
  };
}

/** The upload button's step, which also says where the person's video is. */
export const uploadStep: Record<MobileOs, string> = {
  ios: "点「上传」{upload}，从「照片图库」选",
  android: "点「上传」{upload}，从相册选",
};

/** The short rows under 「也可以直接用 Verbatim」. */
export function directWays(
  system: MobileOs,
  _browser: MobileBrowser | null,
): { title: string; body: string; hints: string[] }[] {
  return [
    {
      title: "B 站、抖音等链接：粘贴",
      body: "复制链接，粘贴到视频库，点「转录」。",
      hints: [],
    },
    {
      title: "存好的视频、录屏：上传",
      body: `${uploadStep[system]}。`,
      hints: [],
    },
  ];
}

export const computer = {
  title: "在电脑上：装浏览器扩展",
  body: "小鹅通、YouTube 点一下就能导入。",
  link: "怎么装扩展",
};

/** iPads and Android tablets: kept here, the lead may change it after a decision. */
export const tabletNote = "平板也按手机的办法用。";

// ------------------------------------------------------------------ the share page (/share)

/** Platforms the server cannot fetch: the share page explains the phone way instead. */
export type PhoneOnly = "xiaoe" | "youtube";

export const phoneOnly: Record<PhoneOnly, { title: string; body: string }> = {
  xiaoe: {
    title: "小鹅通的课程要录屏",
    body: "录屏后到视频库上传。",
  },
  youtube: {
    title: "YouTube 的视频要录屏",
    body: "录屏后到视频库上传。",
  },
};

/** On a computer the extension does it in one click. */
export const phoneOnlyOnComputer = "电脑上可用扩展直接导入。";

// ------------------------------------------------------------------ entry points elsewhere

export const entries = {
  /** The library's hint under the link box, on phones and tablets. */
  composer: { lead: "小鹅通、YouTube：", phone: "在手机上这样用", tablet: "在平板上这样用" },
  /** The empty library's 「开始使用」, on phones and tablets: information, not a to-do. */
  gettingStarted: {
    title: "手机上怎么用小鹅通、YouTube",
    hint: "录屏后上传，或交给 DeepTutor",
  },
  /** /connect/extension, opened on a phone or in a chat app on one. */
  connect: "看看手机上怎么用",
  /** Settings → 连接. */
  settings: {
    label: "手机和平板",
    title: "在手机和平板上用",
    sub: "交给 DeepTutor，或录屏后上传",
  },
};
