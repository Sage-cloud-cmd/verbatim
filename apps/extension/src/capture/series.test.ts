import { expect, test } from "bun:test";
import { SeriesInput } from "@verbatim/contract";
import { placeInSeries, seriesCourse } from "./series";

test("a course is named only as the contract would take it", () => {
  const ids = ["p_6602765ae4b0694cfcd84192", "a.b-c_9", "a".repeat(80), "a".repeat(81), "5/6", ""];
  const names = ["四级单词", "  ", "😀".repeat(150), `${"x".repeat(199)}😀`];
  for (const owner of ["appezrn4igg1968", "7 7"]) {
    for (const id of ids) {
      for (const name of names) {
        const course = seriesCourse("xiaoe", owner, id, name);
        const contract = SeriesInput.safeParse({ ...course, index: 1 }).success;
        // Whatever it names passes the contract; whatever it turns down is down to the input.
        expect(course === null || contract).toBe(true);
        const fits =
          /^[0-9A-Za-z_.-]{1,80}$/.test(owner) && /^[0-9A-Za-z_.-]{1,80}$/.test(id) && name.trim();
        expect(course !== null).toBe(Boolean(fits));
      }
    }
  }
  // A cut name keeps whole characters.
  expect(seriesCourse("xuecheng", "77", "5", `${"x".repeat(199)}😀`)?.title).toBe("x".repeat(199));
});

test("lessons are placed in the order given, out of all of them", () => {
  const course = { key: "xuecheng:77:5", title: "四级单词" };
  const lessons: { id: string; series?: SeriesInput }[] = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const placed = placeInSeries(lessons, course);
  expect(placed.map((l) => [l.id, l.series?.index, l.series?.total])).toEqual([
    ["a", 1, 3],
    ["b", 2, 3],
    ["c", 3, 3],
  ]);
  expect(placeInSeries(lessons.slice(0, 1), null)).toEqual([{ id: "a" }]);
});
