// Every browser- and system-specific word on the install page lives here: addresses, button and
// switch names (zh-CN), where they sit, and the steps built from them. Adjust wording here only;
// the page and the schematics read it from this file.
//
// Installing is a drag and drop: with developer mode on, the browser's extensions page takes the
// downloaded zip itself (unpacks it into the profile, so no folder needs keeping). Unzipping and
// 「加载未打包的扩展程序」 is the fallback. Developer mode has to stay on: since Chrome 134, turning
// it off disables unpacked extensions at once.
import { isNewerVersion } from "@verbatim/core";
import type { IconName } from "../../components/Icon";
import type { BrowserEnv, ChromiumFlavor, OsKind } from "../../lib/browser";
import { entries } from "../mobile/mobileGuide";

/** One browser's extensions page. Chromium browsers other than Edge get Chrome's. */
export type BrowserGuide = {
  /** Which schematic layout to draw: Chrome's switch is top right, Edge's in the left sidebar. */
  layout: "chrome" | "edge";
  label: string;
  /** Pages cannot open it: people paste it into the address bar themselves. */
  address: string;
  /** The extensions page's own title, as drawn in the schematics. */
  pageTitle: string;
  devMode: string;
  devModeWhere: string;
  devModeHint: string | null;
  /** The fallback's button (Chrome renamed it in M136; it was 「加载已解压的扩展程序」). */
  loadButton: string;
  loadButtonWhere: string;
  /** Putting the extension's icon on the toolbar (new extensions hide behind the puzzle icon). */
  pin: string;
  /** What the browser says at startup about developer-mode extensions, and what to do. */
  startupNotice: { problem: string; fix: string } | null;
};

export const browserGuides = {
  chrome: {
    layout: "chrome",
    label: "Chrome",
    address: "chrome://extensions",
    pageTitle: "扩展程序",
    devMode: "开发者模式",
    devModeWhere: "页面右上角",
    devModeHint: null,
    loadButton: "加载未打包的扩展程序",
    loadButtonWhere: "左上角",
    pin: "点拼图图标，再点 Verbatim 旁的图钉",
    startupNotice: null,
  },
  edge: {
    layout: "edge",
    label: "Edge",
    address: "edge://extensions",
    pageTitle: "扩展",
    devMode: "开发人员模式",
    devModeWhere: "左侧栏最下面",
    devModeHint: "看不到左侧栏，先点左上角三条横线。",
    loadButton: "加载解压缩的扩展",
    loadButtonWhere: "「已安装的扩展」那行",
    pin: "点拼图图标，再点 Verbatim 旁的眼睛",
    startupNotice: {
      problem: "Edge 启动时提示开发人员模式扩展",
      fix: "直接关掉提示，别点停用。",
    },
  },
} as const satisfies Record<"chrome" | "edge", BrowserGuide>;

export const browserGuideFor = (flavor: ChromiumFlavor | null): BrowserGuide =>
  flavor === "edge" ? browserGuides.edge : browserGuides.chrome;

/** What differs between Mac and Windows: unzipping, where to keep a folder, keys. */
export type OsGuide = {
  unzip: (zip: string) => string;
  keep: string;
  newTab: string;
};

export const osGuides: Record<OsKind, OsGuide> = {
  mac: {
    unzip: (zip) => `在「下载」里双击 ${zip} 解压。`,
    keep: "把文件夹放到「文稿」里。",
    newTab: "⌘T",
  },
  windows: {
    unzip: (zip) => `右键 ${zip}，选「全部解压缩」→「提取」。`,
    keep: "把文件夹放到「文档」里。",
    newTab: "Ctrl+T",
  },
  other: {
    unzip: (zip) => `把 ${zip} 解压成文件夹。`,
    keep: "把文件夹放到不会清理的地方。",
    newTab: "Ctrl+T",
  },
};

export type StepKey = "download" | "open" | "devmode" | "remove" | "drop" | "wait";
export type GuideStep = {
  key: StepKey;
  title: string;
  /** Left out where the title and what is under it say it all. */
  body?: string;
  hint?: string | null;
  /** Said as a warning, not a hint. */
  warn?: string | null;
};
type StepContext = { browser: BrowserGuide; os: OsGuide; zip: string; folder: string };

const openStep = ({ os }: StepContext): GuideStep => ({
  key: "open",
  title: "打开扩展管理页",
  body: `按 ${os.newTab} 新开标签页，粘贴下面的地址，回车。`,
});

export function installSteps(context: StepContext): GuideStep[] {
  const { browser, zip } = context;
  return [
    { key: "download", title: "下载安装包" },
    openStep(context),
    {
      key: "devmode",
      title: `打开「${browser.devMode}」`,
      body: `开关在${browser.devModeWhere}，以后一直开着。`,
      hint: browser.devModeHint,
    },
    { key: "drop", title: "把安装包拖进去", body: `把 ${zip} 拖到扩展管理页上松手。` },
    { key: "wait", title: "回到这个页面" },
  ];
}

/**
 * The first version with a fixed extension ID (the manifest's `key`). Older ones got an ID from
 * their folder, so a newer zip dropped beside one installs as a second extension.
 */
const FIRST_FIXED_ID = "0.3.0";
const hasFixedId = (version: string) => !isNewerVersion(FIRST_FIXED_ID, version);

/**
 * Dropping the new zip over the installed extension replaces it in place and keeps its token —
 * except over a version from before the fixed ID, which has to be removed first.
 */
export function updateSteps(context: StepContext, from: string): GuideStep[] {
  const { zip } = context;
  const download: GuideStep = { key: "download", title: "下载新版安装包" };
  const wait: GuideStep = { key: "wait", title: "回到这个页面" };
  const drop: GuideStep = {
    key: "drop",
    title: "把新的安装包拖进去",
    body: `把 ${zip} 拖到扩展管理页上松手。`,
  };
  if (!hasFixedId(from))
    return [
      download,
      openStep(context),
      { key: "remove", title: "先移除旧版", body: "在 Verbatim 卡片上点「移除」。" },
      drop,
      wait,
    ];
  return [download, openStep(context), { ...drop, warn: "别点「移除」，会断开连接。" }, wait];
}

/** 「拖进去没反应？」 under the drop step: unzip and load the folder instead. */
export function folderFallback({ browser, os, zip }: StepContext): {
  steps: string[];
  hint: string;
} {
  return {
    steps: [
      os.unzip(zip),
      os.keep,
      `点${browser.loadButtonWhere}的「${browser.loadButton}」，选这个文件夹。`,
    ],
    hint: "选有 manifest.json 的那层，之后别删。",
  };
}

/** The status line above the update steps. */
export const updateIntro = (from: string) =>
  hasFixedId(from) ? `当前是 ${from}。` : `当前是 ${from}，这次要先移除旧版。`;

/** 「遇到问题」 */
export function troubles(browser: BrowserGuide): { problem: string; fix: string }[] {
  return [
    {
      problem: "提示「清单文件缺失或不可读取」",
      fix: "往里点一层，选有 manifest.json 的文件夹。",
    },
    { problem: `找不到「${browser.devMode}」`, fix: "单位的电脑可能禁用了，换自己的电脑。" },
    { problem: "装好了，这个页面没反应", fix: "打开 Verbatim 卡片上的开关，再刷新。" },
    { problem: "扩展突然停用了", fix: `重新打开「${browser.devMode}」。` },
    ...(browser.startupNotice ? [browser.startupNotice] : []),
    { problem: "用的是 360、QQ 或搜狗浏览器", fix: "换 Chrome 或 Edge。" },
    { problem: "用文件夹装的扩展不见了", fix: "把安装包重新拖进去装一次。" },
  ];
}

/** 「试一试」, once the extension is installed and connected. */
export function tryIt(browser: BrowserGuide): string[] {
  return ["打开 B 站或 YouTube 视频，点右侧「转文字」。", `固定到工具栏：${browser.pin}。`];
}

/** For browsers that cannot take the extension. Edge downloads directly in mainland China. */
export const browserDownloads = [
  { label: "下载 Edge", url: "https://www.microsoft.com/zh-cn/edge/download" },
  { label: "下载 Chrome", url: "https://www.google.com/chrome/" },
] as const;

/** What to tell someone whose browser cannot install the extension at all. */
export function envNotice(env: BrowserEnv): {
  icon: IconName;
  title: string;
  body: string;
  /** On a phone or tablet: the button to the phone page (/mobile). */
  phoneGuide: string | null;
} {
  if (env.kind === "inapp")
    return env.mobile
      ? {
          icon: "computer",
          title: `在${env.name}里装不了扩展`,
          body: "复制链接，到电脑的 Chrome 或 Edge 打开。",
          phoneGuide: entries.connect,
        }
      : {
          icon: "open_in_new",
          title: `在${env.name}里装不了扩展`,
          body: "复制链接，用 Chrome 或 Edge 打开。",
          phoneGuide: null,
        };
  if (env.kind === "mobile")
    return {
      icon: "computer",
      title: "扩展要在电脑上安装",
      body: "复制链接，到电脑的 Chrome 或 Edge 打开。",
      phoneGuide: entries.connect,
    };
  return {
    icon: "extension_off",
    title: `${env.name} 装不了 Verbatim 扩展`,
    body: "装好 Chrome 或 Edge，再用它打开这个页面。",
    phoneGuide: null,
  };
}

/** A Chromium browser that is neither Chrome nor Edge: Chrome's words, with a caveat. */
export const otherChromiumNote = "下面按 Chrome 写，按钮可能略有不同。";
