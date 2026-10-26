import { expect, test } from "bun:test";
import type { SeriesRow } from "./series";
import { seriesOverviewOf } from "./series";

const row = (fields: Partial<SeriesRow>): SeriesRow =>
  ({
    overviewMarkdown: null,
    overviewSources: null,
    overviewState: "idle",
    overviewAt: null,
    overviewModel: null,
    overviewErrorCode: null,
    overviewErrorDetail: null,
    ...fields,
  }) as SeriesRow;
const say = (code: string) => `说法:${code}`;

test("an overview is stale once any part's notes moved on, or a part with notes came or went", () => {
  const written = row({ overviewMarkdown: "# x", overviewSources: '{"a":1,"b":2}' });
  expect(seriesOverviewOf(written, { a: 1, b: 2 }, true, say)).toMatchObject({
    state: "ready",
    stale: false,
  });
  expect(seriesOverviewOf(written, { a: 1, b: 3 }, true, say)).toMatchObject({
    state: "waiting",
    stale: true,
  });
  expect(seriesOverviewOf(written, { a: 1, b: 2, c: 1 }, true, say)).toMatchObject({ stale: true });
  expect(seriesOverviewOf(written, { a: 1 }, true, say)).toMatchObject({ stale: true });
});

test("nothing to write from, no model, writing, failed: each says so", () => {
  expect(seriesOverviewOf(row({}), {}, true, say).state).toBe("none");
  expect(seriesOverviewOf(row({}), { a: 1 }, false, say)).toMatchObject({
    state: "none",
    error: expect.any(String),
  });
  expect(seriesOverviewOf(row({}), { a: 1 }, true, say).state).toBe("waiting");
  expect(seriesOverviewOf(row({ overviewState: "running" }), { a: 1 }, true, say).state).toBe(
    "writing",
  );
  expect(
    seriesOverviewOf(
      row({ overviewState: "failed", overviewErrorCode: "llm_quota" }),
      { a: 1 },
      true,
      say,
    ),
  ).toMatchObject({ state: "failed", error: "说法:llm_quota" });
});
