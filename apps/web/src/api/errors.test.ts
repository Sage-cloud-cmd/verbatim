import { expect, test } from "bun:test";
import { ApiError } from "./client";
import { retryRead } from "./errors";

test("a read is asked again only when the server was not reached, and twice at most", () => {
  const unreachable = new ApiError("network", "网络连接失败", null);
  expect(retryRead(0, unreachable)).toBe(true);
  expect(retryRead(1, unreachable)).toBe(true);
  expect(retryRead(2, unreachable)).toBe(false);
  // An answer, even a bad one, will not change by asking again.
  expect(retryRead(0, new ApiError("internal", "boom", 500))).toBe(false);
  expect(retryRead(0, new ApiError("not_found", "没有这个视频", 404, true))).toBe(false);
  expect(retryRead(0, new Error("anything else"))).toBe(false);
});

test("a read that waited out its time limit is not asked again behind the page's back", () => {
  // Three silent waits in a row would keep the page quiet for half a minute; one is enough to
  // say the server cannot be reached.
  const timedOut = new ApiError("network", "等了太久，服务器没有回应", null, false, true);
  expect(retryRead(0, timedOut)).toBe(false);
});
