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
  /** The other way to the page, through the browser's own menu. */
  menuPath: string;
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
    menuPath: "右上角的三个点按钮 →「扩展程序」→「管理扩展程序」",
    pageTitle: "扩展程序",
    devMode: "开发者模式",
    devModeWhere: "扩展页面的右上角",
    devModeHint: null,
    loadButton: "加载未打包的扩展程序",
    loadButtonWhere: "开发者模式打开后出现的那排按钮里最左边",
    pin: "点地址栏右边的拼图图标，在 Verbatim 旁边点图钉",
    startupNotice: null,
  },
  edge: {
    layout: "edge",
    label: "Edge",
    address: "edge://extensions",
    menuPath: "右上角的三个点按钮 →「扩展」→「管理扩展」",
    pageTitle: "扩展",
    devMode: "开发人员模式",
    devModeWhere: "扩展页面左侧栏的最下面",
    devModeHint: "窗口较窄时左侧栏会收起，先点左上角的三条横线按钮把它展开。",
    loadButton: "加载解压缩的扩展",
    loadButtonWhere: "「已安装的扩展」标题那一行",
    pin: "点地址栏右边的拼图图标，在 Verbatim 旁边点眼睛图标「在工具栏中显示」",
    startupNotice: {
      problem: "Edge 每次启动都提示开发人员模式下的扩展",
      fix: "不要选关闭或停用，直接关掉这个提示就行。",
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
  /** The folder picker's confirm button. */
  confirm: string;
  /** The extension's shortcut (`Alt+Shift+V` in the manifest; Alt is Option on a Mac). */
  shortcut: string;
};

export const osGuides: Record<OsKind, OsGuide> = {
  mac: {
    unzip: (zip) => `在「下载」里双击 ${zip}，旁边会出现一个同名文件夹。`,
    keep: "把这个文件夹拖到「文稿」这类不会删的地方。",
    newTab: "⌘T",
    confirm: "选择",
    shortcut: "Option+Shift+V",
  },
  windows: {
    unzip: (zip) => `在「下载」里右键 ${zip}，选「全部解压缩」，再点「提取」。`,
    keep: "把解压出来的文件夹移到「文档」这类不会删的地方。",
    newTab: "Ctrl+T",
    confirm: "选择文件夹",
    shortcut: "Alt+Shift+V",
  },
  other: {
    unzip: (zip) => `把 ${zip} 解压成一个文件夹。`,
    keep: "把它放到一个不会被清理的地方。",
    newTab: "Ctrl+T",
    confirm: "确定",
    shortcut: "Alt+Shift+V",
  },
};

export type StepKey = "download" | "open" | "devmode" | "remove" | "drop" | "wait";
export type GuideStep = {
  key: StepKey;
  title: string;
  body: string;
  hint?: string | null;
  /** Said as a warning, not a hint. */
  warn?: string | null;
};
type StepContext = { browser: BrowserGuide; os: OsGuide; zip: string; folder: string };

const openStep = ({ browser, os }: StepContext): GuideStep => ({
  key: "open",
  title: "打开扩展管理页",
  body: `按 ${os.newTab} 新开一个标签页，把下面的地址粘贴到地址栏，按回车。这个页面别关。`,
  hint: `网页没法直接打开这个地址，要你自己粘贴；也可以从${browser.menuPath}进去。`,
});

export function installSteps(context: StepContext): GuideStep[] {
  const { browser, zip } = context;
  return [
    { key: "download", title: "下载安装包", body: "一个 zip 文件，会存到「下载」文件夹里。" },
    openStep(context),
    {
      key: "devmode",
      title: `打开「${browser.devMode}」`,
      body: `在${browser.devModeWhere}，把「${browser.devMode}」的开关打开。以后也要一直开着：关掉它，扩展会马上停用。`,
      hint: browser.devModeHint,
    },
    {
      key: "drop",
      title: "把安装包拖进去",
      body: `把下载好的 ${zip} 直接拖到扩展管理页上松手，浏览器会自己解压、装好。`,
      hint: "可以从「下载」文件夹里拖，也可以从浏览器的下载列表里拖。",
    },
    { key: "wait", title: "回到这个页面", body: "装好后这里会自动变化，不用刷新。" },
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
  const download: GuideStep = {
    key: "download",
    title: "下载新版安装包",
    body: "一个 zip 文件，会存到「下载」文件夹里。",
  };
  const wait: GuideStep = {
    key: "wait",
    title: "回到这个页面",
    body: "更新好后这里会自动变化，不用刷新。",
  };
  if (!hasFixedId(from))
    return [
      download,
      openStep(context),
      {
        key: "remove",
        title: "先移除旧版",
        body: "在扩展管理页的 Verbatim 卡片上点「移除」。只有这一次要这样：旧版不移除，新版会装成第二个扩展。",
      },
      {
        key: "drop",
        title: "把新的安装包拖进去",
        body: `把 ${zip} 拖到扩展管理页上松手，装好后这个页面会自动重新连接。`,
      },
      wait,
    ];
  return [
    download,
    openStep(context),
    {
      key: "drop",
      title: "把新的安装包拖进去",
      body: `把 ${zip} 拖到扩展管理页上松手。新版会原地替换旧版，连接保持不变。`,
      warn: "不要先点「移除」：移除会清掉连接，要重新连接一次。",
    },
    wait,
  ];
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
      `在扩展管理页点${browser.loadButtonWhere}的「${browser.loadButton}」，选中这个文件夹，点「${os.confirm}」。`,
    ],
    hint: "要选能直接看到 manifest.json 的那一层文件夹。这样装的话，文件夹以后不能删，也不能挪。",
  };
}

/** The status line above the update steps. */
export const updateIntro = (from: string) =>
  hasFixedId(from)
    ? `你装的是 ${from}。按下面几步更新，连接会保留。`
    : `你装的是 ${from}。这次更新要先移除旧版，装好新版后会自动重新连接。`;

/** After an update: a folder from the fallback install is no longer used. */
export const oldFolderNote = (from: string) =>
  `如果当初是选文件夹装的，旧的 verbatim-extension-${from} 文件夹现在可以删掉了。`;

/** 「遇到问题」 */
export function troubles(browser: BrowserGuide): { problem: string; fix: string }[] {
  return [
    {
      problem: "提示「清单文件缺失或不可读取」",
      fix: "用文件夹方式装时选到了外层的文件夹。再点一次加载，往里点一层，选能直接看到 manifest.json 的那个文件夹。",
    },
    {
      problem: `找不到「${browser.devMode}」`,
      fix: "公司或学校管理的电脑可能禁用了它，换自己的电脑装。",
    },
    {
      problem: "装好了，这个页面没反应",
      fix: "在扩展页面确认 Verbatim 卡片上的开关是打开的，再刷新这个页面。",
    },
    {
      problem: "扩展突然不能用，卡片上写着要开启开发者模式",
      fix: `把「${browser.devMode}」重新打开就好，连接不会丢。`,
    },
    ...(browser.startupNotice ? [browser.startupNotice] : []),
    {
      problem: "用的是 360、QQ 或搜狗浏览器",
      fix: "按钮的名字和位置可能对不上，推荐换 Chrome 或 Edge。",
    },
    {
      problem: "用文件夹装的扩展不见了",
      fix: "多半是那个文件夹被删了或挪了地方。把安装包重新拖进扩展管理页装一次就行。",
    },
  ];
}

/** 「试一试」, once the extension is installed and connected. */
export function tryIt(browser: BrowserGuide, os: OsGuide): string[] {
  return [
    "打开一个 B 站或 YouTube 视频页面，页面右侧会出现「转文字」按钮，点它就能导入。",
    `把 Verbatim 固定到工具栏：${browser.pin}。之后在视频页面点这个图标，或按 ${os.shortcut}，也能打开面板。`,
  ];
}

/** For browsers that cannot take the extension. Edge downloads directly in mainland China. */
export const browserDownloads = [
  { label: "下载 Edge", url: "https://www.microsoft.com/zh-cn/edge/download" },
  { label: "下载 Chrome", url: "https://www.google.com/chrome/" },
] as const;

const onPhone = "在手机上也能用 Verbatim：到视频库粘贴 B 站或公开音视频链接，或者上传文件。";

/** What to tell someone whose browser cannot install the extension at all. */
export function envNotice(env: BrowserEnv): {
  icon: IconName;
  title: string;
  body: string;
  hint: string | null;
  /** On a phone or tablet: the button to the phone page (/mobile). */
  phoneGuide: string | null;
} {
  if (env.kind === "inapp")
    return env.mobile
      ? {
          icon: "computer",
          title: `在${env.name}里装不了扩展`,
          body: "扩展要装在电脑的 Chrome 或 Edge 里。复制下面的链接，发到电脑上打开。",
          hint: onPhone,
          phoneGuide: entries.connect,
        }
      : {
          icon: "open_in_new",
          title: `在${env.name}里装不了扩展`,
          body: "请用电脑上的 Chrome 或 Edge 打开这个页面：复制下面的链接，粘贴到浏览器的地址栏。",
          hint: null,
          phoneGuide: null,
        };
  if (env.kind === "mobile")
    return {
      icon: "computer",
      title: "扩展要在电脑上安装",
      body: "手机和平板的浏览器装不了扩展。复制下面的链接，在电脑上用 Chrome 或 Edge 打开。",
      hint: onPhone,
      phoneGuide: entries.connect,
    };
  return {
    icon: "extension_off",
    title: `${env.name} 装不了 Verbatim 扩展`,
    body: "扩展只能装在 Chrome 或 Edge 里，Windows 和 Mac 都可以。装好其中一个，再用它打开这个页面。",
    hint: "Edge 在国内可以直接下载。",
    phoneGuide: null,
  };
}

/** A Chromium browser that is neither Chrome nor Edge: Chrome's words, with a caveat. */
export const otherChromiumNote = (name: string) =>
  `${name === "这个浏览器" ? "你用的不是 Chrome 或 Edge" : `你用的是${name}`}。下面按 Chrome 的叫法写，按钮的名字和位置可能略有不同；对不上的话，推荐换 Chrome 或 Edge。`;
