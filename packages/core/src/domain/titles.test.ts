import { describe, expect, test } from "bun:test";
import { partTitle, seriesShortName, seriesTag, splitHashtags } from "./titles";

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

describe("seriesTag and partTitle", () => {
  test("a part is named by itself, its series as the trailing tag splitHashtags reads back", () => {
    const title = partTitle(
      "【完整版】Codex做AI漫剧，从入门到精通 #AI #漫剧",
      "第一节：Agent 通识课",
    );
    expect(title).toBe("第一节：Agent 通识课 #Codex做AI漫剧");
    expect(splitHashtags(title)).toEqual({
      text: "第一节：Agent 通识课",
      tags: ["#Codex做AI漫剧"],
    });
  });

  test("without a usable tag the series title leads; without a part name it stands alone", () => {
    expect(seriesTag("2024")).toBeNull();
    expect(partTitle("2024", "P1")).toBe("2024 · P1");
    expect(partTitle("Codex 课", " ")).toBe("Codex 课");
  });

  test("a long part name is clipped, never the tag", () => {
    const title = partTitle("Codex课", "长".repeat(300));
    expect(Array.from(title).length).toBe(200);
    expect(title.endsWith("… #Codex课")).toBe(true);
  });

  test("emoji count as the contract counts them, and are never cut in half", () => {
    const title = partTitle("Codex课", "😀".repeat(150));
    expect(title.length).toBeLessThanOrEqual(200);
    expect(title).toMatch(/^(😀)+… #Codex课$/u);
  });

  test("the tag is at most 30 characters", () => {
    expect(seriesTag("课".repeat(50))).toBe("课".repeat(30));
  });
});

test("a series is called by the head of its title, unless that leaves too little", () => {
  expect(
    seriesShortName(
      "AI agent + Codex：自动化生成视频全流程实战分享！用Codex智能体跑通精品AI短剧全流程（附免费skill技能）",
    ),
  ).toBe("AI agent + Codex");
  expect(seriesShortName("【完整版】Codex做AI漫剧，从入门到精通 #AI")).toBe(
    "Codex做AI漫剧，从入门到精通",
  );
  expect(seriesShortName("PS：从零开始")).toBe("PS：从零开始");
  expect(seriesShortName("卡咔英语-无忧班「6合1」")).toBe("卡咔英语-无忧班「6合1」");
});
