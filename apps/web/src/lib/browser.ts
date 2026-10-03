// Which browser the page is open in, as far as installing the extension goes. The extension is a
// Chrome MV3 one loaded by hand ("load unpacked"), so only desktop Chromium browsers can take it;
// chat apps' built-in browsers, phones, Firefox and Safari cannot.

/**
 * - `inapp`: a chat or social app's built-in browser (WeChat, QQ, DingTalk…), desktop or phone.
 * - `mobile`: a phone or tablet browser.
 * - `unsupported`: a desktop browser that is not Chromium (Firefox, Safari).
 * - `chromium`: a desktop Chromium browser; `flavor` says whose wording its extensions page uses.
 */
export type BrowserKind = "inapp" | "mobile" | "unsupported" | "chromium";
/** Chrome and Edge get their own instructions; every other Chromium browser follows Chrome's. */
export type ChromiumFlavor = "chrome" | "edge" | "other";
export type OsKind = "mac" | "windows" | "other";

export type BrowserEnv = {
  kind: BrowserKind;
  /** Only for `chromium`. */
  flavor: ChromiumFlavor | null;
  os: OsKind;
  /** On a phone (matters for `inapp`: a desktop chat app can hand the page to a real browser). */
  mobile: boolean;
  /** What to call it in a sentence: 「微信」「Edge」「QQ 浏览器」. */
  name: string;
};

/** `navigator.userAgentData.brands`, where the browser offers it (Chromium, secure pages). */
export type Brand = { brand: string };

const inApps: [RegExp, string][] = [
  [/MicroMessenger|WeChat|Weixin/i, "微信"],
  [/wxwork|WeCom/i, "企业微信"],
  [/\bQQ\//, "QQ"],
  [/DingTalk/i, "钉钉"],
  [/Lark\/|Feishu/i, "飞书"],
  [/Weibo/i, "微博"],
  [/AlipayClient/i, "支付宝"],
  [/aweme|BytedanceWebview/i, "抖音"],
  [/xhsdiscover/i, "小红书"],
];

/** Chromium browsers that say who they are in the user agent; checked before Chrome. */
const chromiumNames: [RegExp, string][] = [
  [/Edg\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/QQBrowser/, "QQ 浏览器"],
  [/MetaSr|SE 2\.X/, "搜狗浏览器"],
  [/360SE|360EE|QIHU/, "360 浏览器"],
  [/Vivaldi\//, "Vivaldi"],
  [/YaBrowser\//, "Yandex"],
  [/UBrowser\//, "UC 浏览器"],
  [/LBBROWSER/, "猎豹浏览器"],
  [/2345Explorer/, "2345 浏览器"],
  [/Maxthon\//, "傲游浏览器"],
  [/Quark\//, "夸克"],
];

/** Brands from `userAgentData`, which no Chromium browser can hide behind a Chrome user agent. */
const brandNames: [RegExp, string][] = [
  [/Microsoft Edge/, "Edge"],
  [/Google Chrome/, "Chrome"],
  [/Opera/, "Opera"],
  [/Brave/, "Brave"],
  [/Vivaldi/, "Vivaldi"],
  [/Yandex/, "Yandex"],
];

function osOf(ua: string): OsKind {
  if (/Windows/.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/.test(ua) && !/iPhone|iPad|iPod/.test(ua)) return "mac";
  return "other";
}

function flavorOf(name: string): ChromiumFlavor {
  return name === "Chrome" ? "chrome" : name === "Edge" ? "edge" : "other";
}

export function detectBrowser(userAgent: string, brands?: readonly Brand[]): BrowserEnv {
  const ua = userAgent;
  const os = osOf(ua);
  const mobile = /Mobile|Android|iPhone|iPad|iPod/.test(ua);

  const inApp = inApps.find(([pattern]) => pattern.test(ua));
  if (inApp) return { kind: "inapp", flavor: null, os, mobile, name: inApp[1] };
  if (mobile) return { kind: "mobile", flavor: null, os, mobile, name: "手机浏览器" };
  if (/Firefox\//.test(ua))
    return { kind: "unsupported", flavor: null, os, mobile, name: "Firefox" };

  const brandList = brands?.map((b) => b.brand).join(",") ?? "";
  const chromium = /Chromium/.test(brandList) || /Chrome\/|Chromium\//.test(ua);
  if (chromium) {
    const named =
      brandNames.find(([pattern]) => pattern.test(brandList)) ??
      chromiumNames.find(([pattern]) => pattern.test(ua));
    // Brands present but neither Chrome nor Edge among them: a Chromium browser dressed as Chrome.
    const name = named?.[1] ?? (brandList ? "这个浏览器" : "Chrome");
    return { kind: "chromium", flavor: flavorOf(name), os, mobile, name };
  }
  if (/Safari\//.test(ua)) return { kind: "unsupported", flavor: null, os, mobile, name: "Safari" };
  return { kind: "unsupported", flavor: null, os, mobile, name: "这个浏览器" };
}

/** The current page's browser. */
export function currentBrowser(): BrowserEnv {
  const data = (navigator as Navigator & { userAgentData?: { brands?: Brand[] } }).userAgentData;
  return detectBrowser(navigator.userAgent, data?.brands);
}
