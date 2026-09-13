/**
 * 钉住 SRT / VTT 的前端解析（frontend/src/dialogs/subtitles.ts）。
 *
 * 这一段是「改错了不会报错，只会安静地少几句话」的典型：后端只认带时间戳的
 * 纯文本，SRT / VTT 全靠这里翻译；漏掉一种排版，用户得到的是一条「没找到
 * 时间戳」，或者一份缺了一半的转录。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSubtitles, stripCueMarkup, subtitleHint } from "../src/dialogs/subtitles.ts";

const SRT = [
  "1",
  "00:00:01,000 --> 00:00:04,000",
  "大家好",
  "",
  "2",
  "00:00:04,500 --> 00:00:08,250",
  "今天讲设计隔离",
  "",
].join("\n");

const VTT = [
  "WEBVTT",
  "",
  "NOTE 这一段是注释，不该进正文",
  "",
  "1",
  "00:00:01.000 --> 00:00:04.000 align:start position:0%",
  "<c.colorE5E5E5>大家好</c>",
  "",
  "00:00:04.500 --> 00:00:08.250",
  "今天讲",
  "设计隔离",
  "",
].join("\n");

test("SRT：序号被跳过，逗号毫秒被解析成小数秒", () => {
  const parsed = parseSubtitles(SRT);
  assert.equal(parsed.kind, "srt");
  assert.deepEqual(parsed.segments, [
    { start: 1, end: 4, text: "大家好" },
    { start: 4.5, end: 8.25, text: "今天讲设计隔离" },
  ]);
});

test("VTT：NOTE 块、cue 设置与标签都不进正文，多行 cue 合成一句", () => {
  const parsed = parseSubtitles(VTT);
  assert.equal(parsed.kind, "vtt");
  assert.deepEqual(parsed.segments, [
    { start: 1, end: 4, text: "大家好" },
    { start: 4.5, end: 8.25, text: "今天讲 设计隔离" },
  ]);
});

test("NOTE 块里抄了一段时间轴时，注释正文不许被当成字幕", () => {
  // 这是 NOTE 守卫**唯一**真正兜住的形状：单行 NOTE 后面没有正文，本来就会被
  // 「body 为空」筛掉；只有多行 NOTE 恰好排成「时间行 + 文字」时，少了这道守卫
  // 就会把校对留言当成一句台词写进转录里。
  const parsed = parseSubtitles(
    [
      "WEBVTT",
      "",
      "NOTE",
      "00:00:02.000 --> 00:00:03.000",
      "这一句是校对留言，不是台词",
      "",
      "00:00:01.000 --> 00:00:04.000",
      "大家好",
      "",
    ].join("\n"),
  );
  assert.deepEqual(parsed.segments, [{ start: 1, end: 4, text: "大家好" }]);
});

test("BOM：记事本另存为 UTF-8 会加一个 U+FEFF，它不能把 WEBVTT 头顶掉", () => {
  const parsed = parseSubtitles(`﻿${VTT}`);
  assert.equal(parsed.kind, "vtt", "带 BOM 的 VTT 被当成了别的东西");
  assert.equal(parsed.segments.length, 2);
});

test("CRLF：Windows 换行不能让每一行末尾多出一个 \\r", () => {
  const parsed = parseSubtitles(SRT.replace(/\n/g, "\r\n"));
  assert.equal(parsed.kind, "srt");
  assert.deepEqual(
    parsed.segments.map((segment) => segment.text),
    ["大家好", "今天讲设计隔离"],
  );
});

test("空输入：不报错，也不假装识别到了东西", () => {
  for (const value of ["", "   ", "\n\n\n"]) {
    const parsed = parseSubtitles(value);
    assert.equal(parsed.kind, "text");
    assert.equal(parsed.segments.length, 0);
    assert.equal(parsed.lines, 0);
  }
});

test("没有时间戳：原样交给服务端按纯文本解析，并报出行数", () => {
  const parsed = parseSubtitles("大家好\n今天讲设计隔离\n");
  assert.equal(parsed.kind, "text");
  assert.equal(parsed.segments.length, 0);
  assert.equal(parsed.lines, 2);
});

test("带时间戳的纯文本不会被误认成 SRT：它没有 --> ，该走服务端那条路", () => {
  const parsed = parseSubtitles("0:00 大家好\n0:07 今天讲设计隔离");
  assert.equal(parsed.kind, "text");
  assert.equal(parsed.segments.length, 0);
});

test("逐字时间戳（YouTube 自动字幕）与说话人标签都被剥掉", () => {
  assert.equal(
    stripCueMarkup("<00:00:01.240><c>大家</c><00:00:01.800><c>好</c>"),
    "大家好",
  );
  assert.equal(stripCueMarkup("<v Roger>你好</v>"), "你好");
  assert.equal(stripCueMarkup("{\\an8}顶部字幕"), "顶部字幕");
});

test("空文字的 cue 被丢掉，不会产生一条没有内容的 segment", () => {
  const parsed = parseSubtitles(
    ["1", "00:00:01,000 --> 00:00:02,000", "", "2", "00:00:03,000 --> 00:00:04,000", "有字", ""].join("\n"),
  );
  assert.equal(parsed.segments.length, 1);
  assert.equal(parsed.segments[0]?.text, "有字");
});

test("乱序的 cue 会按开始时间排好，后端的 end 补齐才不会算错", () => {
  const parsed = parseSubtitles(
    [
      "00:00:10,000 --> 00:00:12,000",
      "第二句",
      "",
      "00:00:01,000 --> 00:00:02,000",
      "第一句",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    parsed.segments.map((segment) => segment.text),
    ["第一句", "第二句"],
  );
});

test("没有小时位的时间也能解析（MM:SS.mmm）", () => {
  const parsed = parseSubtitles("WEBVTT\n\n01:05.500 --> 01:08.000\n一句话\n");
  assert.equal(parsed.segments[0]?.start, 65.5);
  assert.equal(parsed.segments[0]?.end, 68);
});

test("提示语：识别到结构就说句数，没识别到就说行数", () => {
  assert.match(subtitleHint(parseSubtitles(SRT)), /识别到 2 句（SRT）/);
  assert.match(subtitleHint(parseSubtitles("一行字")), /已输入 1 行/);
  assert.match(subtitleHint(parseSubtitles("")), /SRT \/ VTT/);
});
