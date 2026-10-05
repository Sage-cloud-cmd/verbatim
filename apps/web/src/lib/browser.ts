// Which browser the page is open in. Two questions use it: can it install the extension (a Chrome
// MV3 one loaded by hand, "load unpacked", so only desktop Chromium browsers can take it; chat
// apps' built-in browsers, phones, tablets, Firefox and Safari cannot), and, on a phone or tablet,
// whose steps to show for adding Verbatim to the home screen and recording the screen.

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
/** iPhone and iPad (iPadOS too), or Android; HarmonyOS phones follow Android's steps. */
export type MobileOs = "ios" | "android";
/**
 * On a phone: browsers whose menus the phone page names (Safari, Chrome, Edge, and the ones Huawei
 * and Xiaomi phones come with); every other browser gets general words.
 */
export type MobileBrowser = "safari" | "chrome" | "edge" | "huawei" | "xiaomi" | "other";

export type BrowserEnv = {
  kind: BrowserKind;
  /** Only for `chromium`. */
  flavor: ChromiumFlavor | null;
  /** The computer's system; `other` on phones and tablets. */
  os: OsKind;
  /** On a phone or tablet (matters for `inapp`: a desktop chat app can hand the page to a real browser). */
  mobile: boolean;
  /** Only when `mobile`, and null when neither iOS nor Android can be told. */
  mobileOs: MobileOs | null;
  /** Only when `mobile`; means little inside a chat app (`inapp`). */
  mobileBrowser: MobileBrowser | null;
  /** An iPad or an Android tablet rather than a phone, as far as the user agent tells. */
  tablet: boolean;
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

/**
 * Phone browsers that carry Safari's or Chrome's tokens but have menus of their own (Chinese
 * phone makers' and app makers' browsers, Firefox, Opera, Android's in-app web views).
 */
const otherPhoneBrowsers =
  /CriOS|FxiOS|EdgiOS|OPiOS|OPR\/|Firefox|MQQBrowser|QQBrowser|UCBrowser|Quark|baiduboxapp|baidubrowser|SogouMobileBrowser|QHBrowser|Mb2345Browser|LieBaoFast|HuaweiBrowser|HeyTapBrowser|VivoBrowser|MiuiBrowser|SamsungBrowser|YaBrowser|ArkWeb|DuckDuckGo|GSA\/|; wv\)/;

function osOf(ua: string): OsKind {
  if (/Windows/.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/.test(ua) && !/iPhone|iPad|iPod/.test(ua)) return "mac";
  return "other";
}

function flavorOf(name: string): ChromiumFlavor {
  return name === "Chrome" ? "chrome" : name === "Edge" ? "edge" : "other";
}

function phoneBrowserOf(ua: string, os: MobileOs | null): MobileBrowser {
  if (/CriOS\//.test(ua)) return "chrome";
  if (/EdgiOS\/|EdgA\//.test(ua)) return "edge";
  if (/HuaweiBrowser\//.test(ua)) return "huawei";
  if (/MiuiBrowser\//.test(ua)) return "xiaomi";
  if (otherPhoneBrowsers.test(ua)) return "other";
  if (os === "ios") return /Version\/[\d.]+.*Safari\//.test(ua) ? "safari" : "other";
  return /Chrome\/[\d.]+ Mobile Safari\/|Chrome\/[\d.]+ Safari\//.test(ua) ? "chrome" : "other";
}

/**
 * @param touchPoints `navigator.maxTouchPoints`: iPadOS Safari asks for desktop pages with a Mac
 *   user agent, and only the touch screen, which no Mac has, gives the iPad away.
 */
export function detectBrowser(
  userAgent: string,
  brands?: readonly Brand[],
  touchPoints = 0,
): BrowserEnv {
  const ua = userAgent;
  const ipadAsMac = /Macintosh/.test(ua) && touchPoints > 1;
  const ios = ipadAsMac || /iPhone|iPad|iPod/.test(ua);
  const android = !ios && /Android|OpenHarmony|HarmonyOS/.test(ua);
  const mobile = ios || android || /Mobile/.test(ua);
  const mobileOs: MobileOs | null = ios ? "ios" : android ? "android" : null;
  const inApp = inApps.find(([pattern]) => pattern.test(ua));
  const base = {
    flavor: null,
    os: mobile ? "other" : osOf(ua),
    mobile,
    mobileOs,
    mobileBrowser: mobile ? phoneBrowserOf(ua, mobileOs) : null,
    tablet: mobile && (ipadAsMac || /iPad|Tablet/.test(ua) || (android && !/Mobile/.test(ua))),
  } satisfies Omit<BrowserEnv, "kind" | "name">;

  if (inApp) return { ...base, kind: "inapp", name: inApp[1] };
  if (mobile) return { ...base, kind: "mobile", name: base.tablet ? "平板浏览器" : "手机浏览器" };
  if (/Firefox\//.test(ua)) return { ...base, kind: "unsupported", name: "Firefox" };

  const brandList = brands?.map((b) => b.brand).join(",") ?? "";
  const chromium = /Chromium/.test(brandList) || /Chrome\/|Chromium\//.test(ua);
  if (chromium) {
    const named =
      brandNames.find(([pattern]) => pattern.test(brandList)) ??
      chromiumNames.find(([pattern]) => pattern.test(ua));
    // Brands present but neither Chrome nor Edge among them: a Chromium browser dressed as Chrome.
    const name = named?.[1] ?? (brandList ? "这个浏览器" : "Chrome");
    return { ...base, kind: "chromium", flavor: flavorOf(name), name };
  }
  if (/Safari\//.test(ua)) return { ...base, kind: "unsupported", name: "Safari" };
  return { ...base, kind: "unsupported", name: "这个浏览器" };
}

/** The current page's browser. */
export function currentBrowser(): BrowserEnv {
  const data = (navigator as Navigator & { userAgentData?: { brands?: Brand[] } }).userAgentData;
  return detectBrowser(navigator.userAgent, data?.brands, navigator.maxTouchPoints);
}
