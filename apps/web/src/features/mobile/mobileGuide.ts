// Every phone-, tablet- and app-specific word on the phone page (/mobile), the share page (/share)
// and the phone entry points lives here: what to tap, what each system and app calls it, and the
// DeepTutor path. Adjust wording here only; the pages read it from this file.
//
// Friends mostly learn in DeepTutor, which calls Verbatim itself: the page leads with that, and
// using Verbatim directly comes after. The server cannot fetch Douyin, 小鹅通 or YouTube, so on a
// phone those are saved from the app or screen-recorded first, then uploaded.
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
  lead: "平时在 DeepTutor 里学就行，Verbatim 在后面帮它把视频变成文字。",
};

// ------------------------------------------------------------------ 1. DeepTutor first

export const deepTutor = {
  url: "https://deeptutor.0798520.xyz",
  open: "打开 DeepTutor",
  title: "最省事：交给 DeepTutor",
  body: "在 DeepTutor 里把链接发给它，说「帮我转录」，它会自己叫 Verbatim 转好。",
  /** Links the server can fetch: nothing to save first. */
  links: {
    label: "B 站、公开的音视频链接",
    steps: ["在 App 里点「分享」→「复制链接」", "在 DeepTutor 里粘贴链接，说「帮我转录」"],
  },
  /** Everything else goes through a file, and DeepTutor hands out a one-time upload link for it. */
  files: {
    label: "抖音、小鹅通、YouTube、手机里的录屏",
    steps: [
      "先把视频存到手机：抖音点「保存本地」，其他的录屏（步骤在下面）",
      "在 DeepTutor 里说「帮我转录」",
      "DeepTutor 会给你一个上传链接，点开选保存好的视频或录屏就行",
    ],
  },
};

// ------------------------------------------------------------------ 2. saving to the phone

export const saving = {
  title: "先把视频存到手机",
  lead: "抖音、小鹅通、YouTube 的视频，服务器拿不到，要先存到手机里再上传。",
};

/** 抖音: its own 「保存本地」. Creators can turn saving off; then record the screen. */
export const douyinSave: Recipe = {
  steps: [
    "在抖音视频上点右下角的「分享」箭头",
    "把第二排图标往左滑，点「保存本地」",
    "等它存好，视频在相册里",
  ],
  hints: ["没有「保存本地」或是灰的：作者关了下载，改用录屏。"],
};

/**
 * Recording the screen with the app's own sound, for everything that cannot be saved. Recordings
 * without sound are refused on upload, so the sound settings come first.
 */
export const screenRecord: Record<MobileOs, Recipe> = {
  ios: {
    steps: [
      "打开要转的课程或视频，先停在开头；关掉静音模式，音量开着",
      "从屏幕右上角往下滑，打开控制中心，点「屏幕录制」（会录下 App 的声音，麦克风不用开）",
      "倒数 3 秒后回到视频，从头播放",
      "放完后点屏幕顶部的红色标记，选「停止」。录好的视频在「照片」里",
    ],
    hints: [
      "小鹅通 App 在 iPhone 上不让录屏（会暂停、没声音）：课程能在微信里播放的话，在微信里打开课程页面录；不行就用电脑装扩展，或者用安卓手机录。",
      "控制中心里没有「屏幕录制」：长按控制中心的空白处，点「添加控制」把它加上；iOS 17 及更早在「设置」→「控制中心」里加。",
    ],
  },
  android: {
    steps: [
      "打开要转的课程或视频，先停在开头",
      "从屏幕顶部往下拉，点「屏幕录制」或「录屏」",
      "声音只录手机里的声音，不录麦克风（各品牌的设置见下面）",
      "回到视频从头播放，放完后再往下拉，点停止。录好的视频在相册里",
    ],
    hints: [
      "华为：录屏时麦克风图标保持关闭，就会录下手机里的声音；开了麦克风会把周围的声音也录进去。",
      "小米：点「屏幕录制」里的齿轮，「声音来源」选「系统内录」。",
      "其他手机：声音选「设备音频」。",
      "小鹅通 App 录出来画面是黑的，但声音正常，转文字够用。",
    ],
  },
};

export const recordTitle = "录屏：小鹅通、微信里的课程、YouTube";
export const douyinTitle = "抖音：保存到手机";

// ------------------------------------------------------------------ 3. Verbatim directly

export const direct = {
  title: "也可以直接用 Verbatim",
  lead: "不经过 DeepTutor，自己在 Verbatim 里粘贴链接或上传。",
};

/** 放到主屏幕, per system and browser (Apple's zh-CN guide for iOS 27; the browsers' own menus). */
export function homeScreen(system: MobileOs, browser: MobileBrowser | null): Recipe {
  if (system === "ios") {
    const safari = browser === "safari" || browser === null;
    return {
      steps: [
        safari
          ? "点 Safari 的「⋯」，再点「共享」（标签栏在底部或顶部时，直接点共享按钮 {ios_share}）"
          : "点浏览器的共享按钮 {ios_share}",
        "往下滑，点「添加到主屏幕」",
        "打开「作为网页 App 打开」，点「添加」",
      ],
      hints: [
        safari
          ? "没看到「添加到主屏幕」：滑到最底下点「编辑操作」，把它加进来。"
          : "找不到「添加到主屏幕」的话，用 Safari 打开这个页面再试。",
      ],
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
        hints: ["提示没有权限的话，到手机「设置」里给浏览器打开「创建桌面快捷方式」。"],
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
        hints: ["找不到这一项，换手机自带的浏览器打开这个页面再试。"],
      };
  }
}

export const homeScreenCopy = {
  title: "放到主屏幕",
  body: "像 App 一样从主屏幕打开，不用每次找网址。",
  /** The browser's own install prompt, where it offers one (Android Chrome and Edge). */
  install: "安装到桌面",
  orSteps: "或者按下面的步骤：",
  /** On a computer: the address to open on the phone. */
  fromComputer: "用手机浏览器打开下面的地址，登录后按步骤放到主屏幕。",
  copied: "已复制，发到手机上打开",
};

/** A chat app's built-in browser: open the page in a real browser first. */
export function openInBrowser(env: BrowserEnv): Recipe & { title: string; body: string } {
  const wechat = env.name === "微信" || env.name === "企业微信";
  const item = env.mobileOs === "ios" ? "在默认浏览器中打开" : "在浏览器打开";
  return {
    title: "先用浏览器打开",
    body: `在${env.name}里上传文件、粘贴、放到主屏幕都不顺手。换到浏览器里打开，再登录一次。`,
    steps: wechat
      ? ["点右上角的「…」", `选「${item}」`]
      : ["点右上角的「…」或「⋮」", "选「在浏览器打开」或「用浏览器打开」"],
    hints: ["没有这一项的话，复制下面的链接，粘贴到浏览器的地址栏。"],
  };
}

/** The upload button's step, which also says where the person's video is. */
export const uploadStep: Record<MobileOs, string> = {
  ios: "在视频库点输入框右边的「上传」{upload}，从「照片图库」里选",
  android: "在视频库点输入框右边的「上传」{upload}，从相册里选",
};

/** The short rows under 「也可以直接用 Verbatim」. */
export function directWays(
  system: MobileOs,
  browser: MobileBrowser | null,
): { title: string; body: string; hints: string[] }[] {
  return [
    {
      title: "B 站、公开的音视频链接：粘贴",
      body: "复制链接，在视频库点输入框里的「粘贴」，再点「转录」。",
      hints: [
        system === "ios"
          ? "iPhone 会再弹出一个「粘贴」，点它就行；也可以长按输入框选「粘贴」。"
          : "第一次会问能不能读剪贴板，选允许；也可以长按输入框选「粘贴」。",
        // A podcast app's share page is not a link to the audio itself.
        "公开链接要能直接打开播放，结尾一般是 .mp3、.m4a、.mp4；播客 App 分享出来的网页不行，可以录屏。",
        // The manifest's share_target: only Android Chrome (with Google services) lists an
        // installed site in the share sheet; never promised on iPhone or Huawei.
        ...(system === "android" && browser === "chrome"
          ? ["用 Chrome 装到桌面后，在别的 App 里点分享，也能直接选 Verbatim。"]
          : []),
      ],
    },
    {
      title: "存好的视频、录屏：上传",
      body: `${uploadStep[system]}。`,
      // The upload takes only the sound out of a big MP4/MOV (lib/audio); a video with no sound track
      // at all is stopped, but a silent one is not, so the recording steps put the sound first.
      hints: ["大的录屏只传声音，几十分钟的也很快。"],
    },
  ];
}

export const computer = {
  title: "在电脑上：装浏览器扩展",
  body: "在电脑的 Chrome 或 Edge 里装好扩展，抖音、小鹅通、YouTube 打开视频页面点一下就能导入，不用保存或录屏。",
  link: "怎么装扩展",
};

/** iPads and Android tablets: kept here, the lead may change it after a decision. */
export const tabletNote = "iPad 和安卓平板的浏览器暂时装不了扩展，按手机的办法用就行。";

// ------------------------------------------------------------------ the share page (/share)

/** Platforms the server cannot fetch: the share page explains the phone way instead. */
export type PhoneOnly = "douyin" | "xiaoe" | "youtube";

export const phoneOnly: Record<PhoneOnly, { title: string; body: string; record: boolean }> = {
  douyin: {
    title: "抖音的视频要先存到手机",
    body: "服务器拿不到抖音的视频。按下面的步骤保存，再到视频库上传；存不了的就录屏。",
    record: false,
  },
  xiaoe: {
    title: "小鹅通的课程要录屏",
    body: "服务器进不了小鹅通的课程。录屏后到视频库上传就行。",
    record: true,
  },
  youtube: {
    title: "YouTube 的视频要录屏",
    body: "服务器打不开 YouTube。录屏后到视频库上传就行。",
    record: true,
  },
};

/** On a computer the extension does it in one click. */
export const phoneOnlyOnComputer = "在电脑上，用浏览器扩展打开视频页面就能直接导入。";

// ------------------------------------------------------------------ entry points elsewhere

export const entries = {
  /** The library's hint under the link box, on phones and tablets. */
  composer: { lead: "抖音、小鹅通、YouTube：", phone: "在手机上这样用", tablet: "在平板上这样用" },
  /** The empty library's 「开始使用」, on phones and tablets: information, not a to-do. */
  gettingStarted: {
    title: "手机上怎么用抖音、小鹅通",
    hint: "保存或录屏后上传；也可以直接交给 DeepTutor",
  },
  /** /connect/extension, opened on a phone or in a chat app on one. */
  connect: "看看手机上怎么用",
  /** Settings → 连接. */
  settings: {
    label: "手机和平板",
    title: "在手机和平板上用",
    sub: "交给 DeepTutor，或保存、录屏后上传",
  },
};
