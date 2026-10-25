import { expect, test } from "bun:test";
import { ApiError, type ErrorCode } from "./client";
import { describeError, describeTestFailure, retryRead } from "./errors";

test("a failed provider test blames 接口地址 only where the person typed one", () => {
  // 「其他」: the address is on the form.
  expect(describeTestFailure("not_found")).toBe("接口地址或模型不存在");
  expect(describeTestFailure("unreachable")).toBe("连不上接口地址");
  // A listed vendor: its address is fixed and nowhere on the form.
  expect(describeTestFailure("not_found", "硅基流动")).toBe("模型不存在");
  expect(describeTestFailure("unreachable", "硅基流动")).toBe("连不上硅基流动");
  expect(describeTestFailure("unreachable", "DeepSeek")).toBe("连不上 DeepSeek");
});

test("the server's own words win over a page's guess, unless it said nothing but its code", () => {
  const page = { conflict: "转录还在进行", limit_reached: "页面的话" };
  const said = (code: ErrorCode, message: string) =>
    describeError(new ApiError(code, message, 409, true), page);
  expect(said("conflict", "音频已经不在服务器上了")).toBe("音频已经不在服务器上了");
  // A DomainError thrown without words carries its code as its message.
  expect(said("conflict", "conflict")).toBe("转录还在进行");
  expect(said("conflict", " Conflict ")).toBe("转录还在进行");
  expect(said("not_found", "not_found")).toBe("找不到了，可能已被删除");
  // The page's wording for a code is not the server's to override when it is not from the server.
  expect(describeError(new ApiError("limit_reached", "x", 429, false), page)).toBe("页面的话");
});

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

test("a server restarting, or slow to answer, is not told as the person's network failing", () => {
  const page = { network: "网络断了。连上网后点「重试」" };
  // The proxy answering for the API while a release restarts it.
  const restarting = new ApiError("network", "服务器正在重启", 502);
  expect(describeError(restarting, page)).toBe("服务器正在重启，过几秒再试一次");
  expect(describeError(new ApiError("network", "服务器正在重启", 503, false, true))).toBe(
    "服务器正在重启，过几秒再试一次",
  );
  // A page with words of its own for it (an upload that can be sent again).
  expect(describeError(restarting, { ...page, restarting: "过几秒点「重试」" })).toBe(
    "过几秒点「重试」",
  );
  // The proxy gave up waiting on a server that was working on it.
  expect(describeError(new ApiError("network", "服务器没有及时回应", 504), page)).toBe(
    "服务器这次没有及时回应，请稍后再试",
  );
  // No answer at all is still the network.
  expect(describeError(new ApiError("network", "网络连接失败", null), page)).toBe(page.network);
  expect(describeError(new ApiError("network", "网络连接失败", null))).toBe(
    "连不上服务器，请检查网络后重试",
  );
});
