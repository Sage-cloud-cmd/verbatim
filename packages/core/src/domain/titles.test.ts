import { expect, test } from "bun:test";
import { splitHashtags } from "./titles";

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
