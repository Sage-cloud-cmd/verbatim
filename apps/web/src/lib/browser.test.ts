import { expect, test } from "bun:test";
import { type Brand, detectBrowser } from "./browser";

const chromeBrands: Brand[] = [
  { brand: "Google Chrome" },
  { brand: "Chromium" },
  { brand: "Not=A?Brand" },
];
const edgeBrands: Brand[] = [
  { brand: "Microsoft Edge" },
  { brand: "Chromium" },
  { brand: "Not=A?Brand" },
];
const bareBrands: Brand[] = [{ brand: "Chromium" }, { brand: "Not=A?Brand" }];

const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36";
const CHROME_WIN =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36";

// Real user agents. [label, user agent, brands, expected kind / flavor / os]
const cases: [string, string, Brand[] | undefined, string][] = [
  [
    "WeChat on Windows (its built-in browser is Chromium)",
    "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/81.0.4044.138 Safari/537.36 NetType/WIFI MicroMessenger/7.0.20.1781(0x6700143B) WindowsWechat(0x63090a13) XWEB/8519 Flue",
    undefined,
    "inapp/-/windows",
  ],
  [
    "WeChat on Mac",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) MicroMessenger/6.8.0(0x16080000) MacWechat/3.8.7(0x13080710) Safari/605.1.15 NetType/WIFI",
    undefined,
    "inapp/-/mac",
  ],
  [
    "WeChat on iPhone",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49(0x18003137) NetType/WIFI Language/zh_CN",
    undefined,
    "inapp/-/other",
  ],
  [
    "WeChat on Android",
    "Mozilla/5.0 (Linux; Android 13; V2148A Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0.0.0 Mobile Safari/537.36 XWEB/1160065 MMWEBSDK/20231202 MMWEBID/2247 MicroMessenger/8.0.47.2560(0x28002F30) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64",
    undefined,
    "inapp/-/other",
  ],
  [
    "QQ on Android",
    "Mozilla/5.0 (Linux; Android 12; M2012K11AC Build/SKQ1.211006.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/89.0.4389.72 MQQBrowser/6.2 TBS/046247 Mobile Safari/537.36 V1_AND_SQ_8.9.28_4206_YYB_D A_8092800 QQ/8.9.28.10155 NetType/WIFI WebP/0.3.0",
    undefined,
    "inapp/-/other",
  ],
  [
    "DingTalk on Windows",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/104.0.5112.102 Safari/537.36 dingtalk-win/1.0.0 nw(0.14.7) DingTalk(7.0.40-Release.2319103) Mojo/1.0.0 Native AppType(release) Channel/201200",
    undefined,
    "inapp/-/windows",
  ],
  [
    "Feishu on Mac",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.5735.289 Safari/537.36 Lark/7.10.6 LarkLocale/zh_CN ChannelName/Feishu",
    undefined,
    "inapp/-/mac",
  ],
  [
    "Android Chrome",
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36",
    undefined,
    "mobile/-/other",
  ],
  [
    "iPhone Safari",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    undefined,
    "mobile/-/other",
  ],
  [
    "iPad Chrome",
    "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/129.0.6668.69 Mobile/15E148 Safari/604.1",
    undefined,
    "mobile/-/other",
  ],
  [
    "Firefox on Windows",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0",
    undefined,
    "unsupported/-/windows",
  ],
  [
    "Safari on Mac",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    undefined,
    "unsupported/-/mac",
  ],
  ["Chrome on Mac", CHROME_MAC, undefined, "chromium/chrome/mac"],
  ["Chrome on Windows", CHROME_WIN, undefined, "chromium/chrome/windows"],
  ["Chrome on Mac, with brands", CHROME_MAC, chromeBrands, "chromium/chrome/mac"],
  [
    "Edge on Windows",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0",
    undefined,
    "chromium/edge/windows",
  ],
  [
    "Edge reporting a Chrome user agent, told apart by its brands",
    CHROME_WIN,
    edgeBrands,
    "chromium/edge/windows",
  ],
  [
    "A Chromium browser dressed as Chrome (no Chrome brand)",
    CHROME_WIN,
    bareBrands,
    "chromium/other/windows",
  ],
  [
    "QQ Browser on Windows",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4606.71 Safari/537.36 Core/1.94.236.400 QQBrowser/12.5.5671.400",
    undefined,
    "chromium/other/windows",
  ],
  [
    "Sogou on Windows",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/80.0.3987.87 Safari/537.36 SE 2.X MetaSr 1.0",
    undefined,
    "chromium/other/windows",
  ],
  [
    "Opera on Mac",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 OPR/114.0.0.0",
    undefined,
    "chromium/other/mac",
  ],
];

test.each(cases)("%s", (_label, ua, brands, expected) => {
  const env = detectBrowser(ua, brands);
  expect(`${env.kind}/${env.flavor ?? "-"}/${env.os}`).toBe(expected);
});

test("names the browser for the sentences on the install page", () => {
  const names = cases.map(([label, ua, brands]) => [label, detectBrowser(ua, brands).name]);
  expect(Object.fromEntries(names)).toMatchObject({
    "WeChat on Windows (its built-in browser is Chromium)": "微信",
    "QQ on Android": "QQ",
    "QQ Browser on Windows": "QQ 浏览器",
    "Edge reporting a Chrome user agent, told apart by its brands": "Edge",
    "Firefox on Windows": "Firefox",
  });
});

test("a desktop chat app is told apart from one on a phone", () => {
  const [, pc] = cases[0] ?? [];
  const [, phone] = cases[2] ?? [];
  expect(detectBrowser(pc ?? "").mobile).toBe(false);
  expect(detectBrowser(phone ?? "").mobile).toBe(true);
});

const SAFARI_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

// Phones and tablets: whose steps the phone page shows. [label, user agent, maxTouchPoints,
// expected kind / system / browser / phone or tablet]
const phones: [string, string, number, string][] = [
  [
    "iPhone Safari",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    5,
    "mobile/ios/safari/phone",
  ],
  [
    "iPhone Chrome",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/129.0.6668.69 Mobile/15E148 Safari/604.1",
    5,
    "mobile/ios/chrome/phone",
  ],
  [
    "iPhone QQ Browser",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1 MQQBrowser/15.1.0 QBWebViewType/1 WKType/1",
    5,
    "mobile/ios/other/phone",
  ],
  [
    "An iPhone app's own web view (no Safari version)",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    5,
    "mobile/ios/other/phone",
  ],
  ["iPad Safari, which reports a Mac", SAFARI_MAC, 5, "mobile/ios/safari/tablet"],
  ["Safari on a Mac (no touch screen)", SAFARI_MAC, 0, "unsupported/-/-/computer"],
  [
    "iPad Chrome",
    "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/129.0.6668.69 Mobile/15E148 Safari/604.1",
    5,
    "mobile/ios/chrome/tablet",
  ],
  [
    "Android Chrome",
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36",
    5,
    "mobile/android/chrome/phone",
  ],
  [
    "Android Edge",
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36 EdgA/129.0.0.0",
    5,
    "mobile/android/edge/phone",
  ],
  [
    "Xiaomi's browser",
    "Mozilla/5.0 (Linux; U; Android 13; zh-cn; 22081212C Build/TKQ1.220829.002) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0.5414.118 Mobile Safari/537.36 XiaoMi/MiuiBrowser/18.1.70625",
    5,
    "mobile/android/xiaomi/phone",
  ],
  [
    "Huawei's browser on HarmonyOS 4",
    "Mozilla/5.0 (Linux; Android 12; HarmonyOS; NOH-AN00; HMSCore 6.11.0.302) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99.0.4844.88 HuaweiBrowser/14.0.0.322 Mobile Safari/537.36",
    5,
    "mobile/android/huawei/phone",
  ],
  [
    "Huawei's browser on HarmonyOS NEXT",
    "Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 ArkWeb/4.1.6.1 Mobile HuaweiBrowser/5.0.4.300",
    5,
    "mobile/android/huawei/phone",
  ],
  [
    "UC Browser on Android",
    "Mozilla/5.0 (Linux; U; Android 12; zh-CN; PEHM00 Build/SKQ1.210216.001) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/100.0.4896.58 UCBrowser/16.3.0.1281 Mobile Safari/537.36",
    5,
    "mobile/android/other/phone",
  ],
  [
    "Android tablet Chrome",
    "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
    10,
    "mobile/android/chrome/tablet",
  ],
  [
    "WeChat on iPhone",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49(0x18003137) NetType/WIFI Language/zh_CN",
    5,
    "inapp/ios/other/phone",
  ],
  [
    "WeChat on Android",
    "Mozilla/5.0 (Linux; Android 13; V2148A Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0.0.0 Mobile Safari/537.36 XWEB/1160065 MMWEBSDK/20231202 MMWEBID/2247 MicroMessenger/8.0.47.2560(0x28002F30) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64",
    5,
    "inapp/android/other/phone",
  ],
  ["Chrome on a Windows touch laptop", CHROME_WIN, 10, "chromium/-/-/computer"],
];

test.each(phones)("%s", (_label, ua, touchPoints, expected) => {
  const env = detectBrowser(ua, undefined, touchPoints);
  const device = env.mobile ? (env.tablet ? "tablet" : "phone") : "computer";
  expect(`${env.kind}/${env.mobileOs ?? "-"}/${env.mobileBrowser ?? "-"}/${device}`).toBe(expected);
});
