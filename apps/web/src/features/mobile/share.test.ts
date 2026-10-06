import { expect, test } from "bun:test";
import { icons } from "../../components/icons.gen";
import * as guide from "./mobileGuide";
import { phoneOnlySource, readShare } from "./share";

const share = (query: Record<string, string>) => readShare(new URLSearchParams(query));

test("finds the link in what an app shares, wherever the app put it", () => {
  expect(
    share({ text: "【线性代数的本质-哔哩哔哩】 https://b23.tv/AbC123x 复制此链接，打开哔哩哔哩" }),
  ).toEqual({ url: "https://b23.tv/AbC123x", title: "线性代数的本质" });
  expect(share({ url: "https://www.bilibili.com/video/BV1xx411c7mD", title: "第一课" })).toEqual({
    url: "https://www.bilibili.com/video/BV1xx411c7mD",
    title: "第一课",
  });
  // Some apps put the link in the title and nothing else.
  expect(share({ title: "https://example.com/talk.mp3" })).toEqual({
    url: "https://example.com/talk.mp3",
    title: null,
  });
});

test("nothing shared, or no link in it, gives no link", () => {
  expect(share({})).toEqual({ url: null, title: null });
  expect(share({ text: "线性代数 特征值" }).url).toBeNull();
});

test("小鹅通 and YouTube links are told apart from ones the server can fetch", () => {
  expect(phoneOnlySource("https://youtu.be/dQw4w9WgXcQ")).toBe("youtube");
  expect(phoneOnlySource("https://m.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("youtube");
  expect(phoneOnlySource("https://appabc.h5.xet.pomoho.com/p/course/video/v_123456")).toBe("xiaoe");
  expect(phoneOnlySource("https://b23.tv/AbC123x")).toBeNull();
  expect(phoneOnlySource("https://example.com/talk.mp3")).toBeNull();
  // Douyin links go to the server like Bilibili's: it fetches them itself.
  expect(phoneOnlySource("https://v.douyin.com/iRNBho6u/")).toBeNull();
  expect(phoneOnlySource("https://www.douyin.com/video/7300000000000000000")).toBeNull();
  expect(phoneOnlySource("https://www.iesdouyin.com/share/video/7300000000000000000/")).toBeNull();
  // A look-alike host is not the platform.
  expect(phoneOnlySource("https://notyoutube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
});

test("every {icon} in the phone wording names an icon that exists", () => {
  const words = JSON.stringify(guide, (_key, value) =>
    typeof value === "function" ? undefined : value,
  );
  const all = [
    words,
    ...(["ios", "android"] as const).flatMap((system) =>
      [
        guide.homeScreen(system, "safari"),
        guide.homeScreen(system, "chrome"),
        guide.homeScreen(system, "edge"),
        guide.homeScreen(system, "huawei"),
        guide.homeScreen(system, "xiaomi"),
        guide.homeScreen(system, "other"),
        guide.homeScreen(system, null),
        guide.directWays(system, "chrome"),
      ].map((value) => JSON.stringify(value)),
    ),
  ].join("\n");
  const names = [...all.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1] ?? "");
  expect(names.length).toBeGreaterThan(0);
  expect(names.filter((name) => !(name in icons))).toEqual([]);
});
