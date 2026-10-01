import { expect, test } from "bun:test";
import { findTimeMarks, wholeTimeMark } from "./timestamps";

const shown = (text: string) =>
  findTimeMarks(text).map(({ label, startMs }) => ({ label, startMs }));

test("a range reads with any of its separators, shows as `start ~ end` and seeks to its start", () => {
  for (const sep of ["~", " ~ ", "～", " ～ ", "-", " - ", "–", "—", "至", " 至 ", "到", " 到 "]) {
    expect({ sep, marks: shown(`## 小节 [00:09${sep}00:34]`) }).toEqual({
      sep,
      marks: [{ label: "00:09 ~ 00:34", startMs: 9_000 }],
    });
  }
});

test("times may carry hours", () => {
  expect(shown("[1:02:03] 和 [59:59 ~ 1:00:30]")).toEqual([
    { label: "1:02:03", startMs: 3_723_000 },
    { label: "59:59 ~ 1:00:30", startMs: 3_599_000 },
  ]);
});

test("a range is one mark, never also a single stamp", () => {
  const marks = findTimeMarks("前文 [00:09 ~ 00:34] 后文 [01:05]");
  expect(marks.map(({ index, length, label }) => ({ index, length, label }))).toEqual([
    { index: 3, length: 15, label: "00:09 ~ 00:34" },
    { index: 22, length: 7, label: "01:05" },
  ]);
});

test("text that only looks like a time mark stays text", () => {
  for (const text of [
    "[00:09 ~ ]",
    "[00:09 ~~ 00:34]",
    "[00:09 ~ 00:34",
    "[00:09 / 00:34]",
    "[00:09 ~ 00:34 ~ 01:00]",
    "[0:9]",
    "[123:45]",
    "[见 00:09]",
    "00:09 ~ 00:34",
  ]) {
    expect({ text, marks: findTimeMarks(text) }).toEqual({ text, marks: [] });
  }
});

test("link text is a time mark only when it is nothing else", () => {
  expect(wholeTimeMark("00:09 ~ 00:34")).toMatchObject({ label: "00:09 ~ 00:34", startMs: 9_000 });
  expect(wholeTimeMark("[03:05]")).toMatchObject({ label: "03:05", startMs: 185_000 });
  expect(wholeTimeMark("见 00:09")).toBeNull();
  expect(wholeTimeMark("[00:09] 和 [00:34]")).toBeNull();
});
