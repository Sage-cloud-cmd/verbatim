/**
 * 钉住画面高度手柄的几条算术。
 *
 * 它们改错了屏幕上不会报错，只会变成「拖不动」「轻轻一碰就把画面收起来了」
 * 「松手之后高度自己跳一下」这类用户说得出难受、说不出原因的手感问题。
 *
 * 跑法：node --test frontend/tests/*.test.ts（Node 24 原生剥类型，无需构建）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  clampHeight,
  heightFromPointer,
  isClick,
  readHeight,
  SEAM_CLICK_SLOP,
  SEAM_DEFAULT,
  SEAM_MAX,
  SEAM_MIN,
  SEAM_SNAP,
  stepHeight,
  shouldCollapse,
  writeHeight,
} from "../src/player/seam.ts";

test("区间：夹到 20–65，非数字回落到默认值而不是 0", () => {
  assert.equal(clampHeight(42), 42);
  assert.equal(clampHeight(3), SEAM_MIN);
  assert.equal(clampHeight(900), SEAM_MAX);
  // 回落到 0 等于「悄悄把画面收起来」，那不是缺省该做的事。
  assert.equal(clampHeight(Number.NaN), SEAM_DEFAULT);
  assert.equal(clampHeight(Number.POSITIVE_INFINITY), SEAM_DEFAULT);
});

test("指针位置换算：相对左栏，上界 65，下界留到 0", () => {
  // 左栏从 100px 开始、800px 高：指针落在 436 处 = (436-100)/800 = 42%
  assert.equal(Math.round(heightFromPointer(436, 100, 800)), 42);
  // 一路拖到底也不许超过上界，否则转录会被挤没。
  assert.equal(heightFromPointer(5000, 100, 800), SEAM_MAX);
  // 下界必须留到 0：低于 SEAM_SNAP 的那一段是「收起」的入口，
  // 先夹到 20 就永远拖不出收起来。
  assert.equal(heightFromPointer(0, 100, 800), 0);
  // 量不到左栏高度时别返回 NaN，画面高度不能变成 NaN。
  assert.equal(heightFromPointer(436, 100, 0), SEAM_DEFAULT);
});

test("吸附：低于 12% 当成「用户想收起」", () => {
  assert.equal(shouldCollapse(SEAM_SNAP - 0.1), true);
  assert.equal(shouldCollapse(SEAM_SNAP), false);
  assert.equal(shouldCollapse(0), true);
  assert.equal(shouldCollapse(42), false);
});

test("拖到吸附区再松手：高度落盘为下界，屏幕上是收起", () => {
  // 这是接缝松手时那两行代码的组合：clampHeight 决定存什么，
  // shouldCollapse 决定收不收。存 20 而不是 0，是为了下次展开时画面还看得见。
  const dropped = heightFromPointer(150, 100, 800); // = 6.25%
  assert.equal(shouldCollapse(dropped), true);
  assert.equal(clampHeight(dropped), SEAM_MIN);
});

test("点击与拖动的分界：位移小于 4px 算点击", () => {
  assert.equal(isClick(0, 0), true);
  assert.equal(isClick(2, 2), true, "2.83px 仍是一次点击");
  assert.equal(isClick(0, SEAM_CLICK_SLOP), false);
  assert.equal(isClick(30, 0), false);
});

test("键盘一步：加减之后仍在区间内", () => {
  assert.equal(stepHeight(42, 4), 46);
  assert.equal(stepHeight(42, -4), 38);
  assert.equal(stepHeight(SEAM_MAX, 4), SEAM_MAX);
  assert.equal(stepHeight(SEAM_MIN, -4), SEAM_MIN);
  // 起点本身越界（例如手改过 localStorage）也要先被夹回来。
  assert.equal(stepHeight(999, 4), SEAM_MAX);
});

test("偏好读写：字符串进、整数字符串出，脏值不传染", () => {
  assert.equal(readHeight("42"), 42);
  assert.equal(readHeight("58"), 58);
  assert.equal(readHeight(null), SEAM_DEFAULT);
  assert.equal(readHeight(""), SEAM_DEFAULT, "空串 Number('') 是 0，必须回落而不是收起画面");
  assert.equal(readHeight("nonsense"), SEAM_DEFAULT);
  assert.equal(readHeight("999"), SEAM_MAX);
  assert.equal(writeHeight(42.4), "42");
  assert.equal(writeHeight(3), String(SEAM_MIN));
});
