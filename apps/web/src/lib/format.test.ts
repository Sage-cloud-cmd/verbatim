import { expect, test } from "bun:test";
import { exportFilename, shortTitle, splitHashtags, titleSize, truncate } from "./format";

const BILIBILI =
  "北大学霸：小时候不理解妈妈，给我安排各种学习，长大了才发现，妈妈让我学的东西最终都反哺到我成长当中#家庭教育 #育儿经验分享 #智慧父母 #家长必看 #教育规划";

test("splits the run of hashtags off the end of a title", () => {
  expect(splitHashtags(BILIBILI)).toEqual({
    text: "北大学霸：小时候不理解妈妈，给我安排各种学习，长大了才发现，妈妈让我学的东西最终都反哺到我成长当中",
    tags: ["#家庭教育", "#育儿经验分享", "#智慧父母", "#家长必看", "#教育规划"],
  });
  expect(splitHashtags("Study vlog #study#tips ")).toEqual({
    text: "Study vlog",
    tags: ["#study", "#tips"],
  });
});

test("leaves # that belongs to the words alone", () => {
  for (const title of [
    "学习C#编程",
    "F# 入门",
    "入门 F#",
    "#家庭教育 话题在中间 讲完了",
    "旧视频 #1：读书会分享",
    "第 3 期 #42",
  ]) {
    expect(splitHashtags(title)).toEqual({ text: title, tags: [] });
  }
  // Only the trailing run is split; a tag in the middle stays in the text.
  expect(splitHashtags("用 C# 写 #教程 第一讲 #编程")).toEqual({
    text: "用 C# 写 #教程 第一讲",
    tags: ["#编程"],
  });
});

test("a title made only of hashtags is kept whole", () => {
  expect(splitHashtags("#家庭教育 #育儿")).toEqual({ text: "#家庭教育 #育儿", tags: [] });
});

test("truncate counts characters, not UTF-16 units, and marks the cut", () => {
  expect(truncate("短标题", 24)).toBe("短标题");
  expect(truncate("一二三四五六", 4)).toBe("一二三四…");
  expect(truncate("👍👍👍", 2)).toBe("👍👍…");
});

test("shortTitle drops the tags before shortening", () => {
  expect(shortTitle(BILIBILI)).toBe("北大学霸：小时候不理解妈妈，给我安排各种学习，长…");
  expect(shortTitle("三分钟讲清楚复利 #理财")).toBe("三分钟讲清楚复利");
});

test("export file names are tag-free, bounded and safe on every OS", () => {
  expect(exportFilename(BILIBILI, "md")).toBe(
    "北大学霸：小时候不理解妈妈，给我安排各种学习，长大了才发现，妈妈让我学的东西最终都反哺到我成长当中.md",
  );
  const name = exportFilename(`a/b\\c:d*e?"f"<g>|h\ni ${"长".repeat(100)}`, "srt");
  expect(name).toBe(`a_b_c_d_e_f_g_h i ${"长".repeat(42)}.srt`);
  expect(exportFilename("...", "txt")).toBe("verbatim.txt");
});

test("long titles step down in size; Latin letters count about half", () => {
  expect(titleSize("【线性代数】特征值与特征向量的几何意义")).toBe("l");
  expect(titleSize("How transformers read text")).toBe("l");
  expect(titleSize(splitHashtags(BILIBILI).text)).toBe("s");
  expect(titleSize("x".repeat(150))).toBe("xs");
  expect(titleSize("长".repeat(30))).toBe("m");
});
