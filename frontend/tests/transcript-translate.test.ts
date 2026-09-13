/**
 * 钉住翻译的三条规则，它们各自对应一个真实缺陷：
 *
 *   1. **缓存只属于它自己那个语言**。让英文译文满足「日语已翻过」的判断，
 *      用户就会看到一整篇英文却标着「日本語」。
 *   2. **译文显不显示要同时看偏好和语言**（老实现 detail.js:1972 的判定）。
 *   3. **自定义语言的清洗要与服务端一致**（normalize_target_lang），
 *      否则用户看到的词和真正发出去的词不是同一个。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  hasTranslations,
  languageBadge,
  languageLabel,
  normalizeCustomLanguage,
  planTranslation,
  translationVisible,
  TRANSLATE_BATCH_SIZE,
} from "../src/transcript/translate.ts";

test("批次固定 16 条，最后一批按余数收口", () => {
  assert.equal(TRANSLATE_BATCH_SIZE, 16);
  const steps = planTranslation(40, [], false);
  assert.deepEqual(
    steps.map((step) => [step.start, step.count]),
    [
      [0, 16],
      [16, 16],
      [32, 8],
    ],
  );
});

test("同语言且整批都非空才跳过；缺一条就必须重发这一批", () => {
  const cache = Array.from({ length: 32 }, () => "译文");
  cache[20] = ""; // 第二批里有一条空的
  const steps = planTranslation(32, cache, true);
  assert.equal(steps[0]!.cached, true);
  assert.equal(steps[1]!.cached, false);
});

test("语言不匹配时一批都不许复用 —— 这是切语言不串译文的第一道闸", () => {
  const cache = Array.from({ length: 32 }, () => "English text");
  const steps = planTranslation(32, cache, false);
  assert.equal(
    steps.every((step) => !step.cached),
    true,
  );
});

test("空白字符串不算已翻译", () => {
  const steps = planTranslation(16, Array.from({ length: 16 }, () => "   "), true);
  assert.equal(steps[0]!.cached, false);
});

test("没有片段时不产生任何批次", () => {
  assert.deepEqual(planTranslation(0, [], false), []);
});

test("译文显示要同时满足：偏好是显示，且存的那份译文正是当前语言", () => {
  assert.equal(translationVisible(true, "zh", "zh"), true);
  // 用户把目标语言切到日语，库里存的还是中文译文 —— 不许显示。
  assert.equal(translationVisible(true, "zh", "ja"), false);
  assert.equal(translationVisible(false, "zh", "zh"), false);
  assert.equal(translationVisible(true, null, "zh"), false);
});

test("hasTranslations 决定「显示/隐藏译文」这颗按钮出不出现", () => {
  assert.equal(hasTranslations(["译文", ""], "zh", "zh"), true);
  assert.equal(hasTranslations(["", "  "], "zh", "zh"), false);
  assert.equal(hasTranslations(["译文"], "zh", "en"), false);
  assert.equal(hasTranslations(null, "zh", "zh"), false);
});

test("自定义语言：压成单行、截到 24 字，与服务端 normalize_target_lang 一致", () => {
  assert.equal(normalizeCustomLanguage("  粤语  "), "粤语");
  assert.equal(normalizeCustomLanguage("巴西 \n 葡萄牙语"), "巴西 葡萄牙语");
  assert.equal(normalizeCustomLanguage("a".repeat(40)), "a".repeat(24));
  assert.equal(normalizeCustomLanguage("   \n  "), null);
  assert.equal(normalizeCustomLanguage(""), null);
});

test("语言标签与角标：已知语言走白名单，自定义语言取前两个字", () => {
  assert.equal(languageLabel("zh-Hant"), "繁體中文");
  assert.equal(languageLabel("粤语"), "粤语");
  assert.equal(languageBadge("ja"), "日");
  assert.equal(languageBadge("粤语"), "粤语");
  assert.equal(languageBadge("french"), "FR");
});
