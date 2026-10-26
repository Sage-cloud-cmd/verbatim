import { describe, expect, test } from "bun:test";
import type { JobErrorCode, ProviderTestFailure } from "@verbatim/contract";
import { JobFailure } from "@verbatim/core";
import {
  abortFailure,
  HttpFailure,
  type HttpProblem,
  providerFailure,
  providerSentence,
  safeCode,
  testFailureReason,
} from "./failures";

const status = (s: number, code: string | null = null): HttpProblem => ({
  kind: "status",
  status: s,
  code,
});

describe("providerFailure", () => {
  test.each([
    [status(400, "Arrearage"), "asr_quota_exceeded"],
    [status(403, "AllocationQuota.FreeTierOnly"), "asr_quota_exceeded"],
    [status(402), "asr_quota_exceeded"],
    [status(429, "insufficient_quota"), "asr_quota_exceeded"],
    [status(403, "insufficient_user_quota"), "asr_quota_exceeded"],
    [status(401), "asr_auth_failed"],
    [status(403), "asr_auth_failed"],
    [status(400, "InvalidApiKey"), "asr_auth_failed"],
    [status(429), "asr_failed"],
    [status(401, "quota_exceeded"), "asr_quota_exceeded"],
    // A gateway's pace limit worded as quota_exceeded is not an empty balance.
    [status(429, "quota_exceeded"), "asr_failed"],
    [status(503), "asr_failed"],
    [status(400, "InvalidParameter"), "asr_failed"],
    [{ kind: "network" }, "asr_failed"],
    [{ kind: "stream_error", code: "insufficient_quota" }, "asr_quota_exceeded"],
  ] as [HttpProblem, JobErrorCode][])("%j → %s", (problem, code) => {
    const failure = providerFailure("asr", "百炼", new HttpFailure(problem));
    expect(failure instanceof JobFailure && failure.code).toBe(code);
  });

  test("the LLM stage gets llm_* codes", () => {
    const failure = providerFailure("llm", "接口", new HttpFailure(status(401)));
    expect(failure instanceof JobFailure && failure.code).toBe("llm_auth_failed");
  });

  test("a broken response says which check it failed, and the provider's code when it has one", () => {
    const broken = providerFailure(
      "asr",
      "百炼",
      new HttpFailure({ kind: "invalid", why: "词结束早于开始" }),
    );
    expect(broken).toMatchObject({
      code: "asr_failed",
      detail: "百炼返回的内容无法识别（词结束早于开始）",
    });
    const refused = providerFailure(
      "asr",
      "百炼",
      new HttpFailure(status(400, "DataInspectionFailed")),
    );
    expect(refused).toMatchObject({ detail: "百炼返回 HTTP 400（DataInspectionFailed）" });
  });

  test("refusals for the account say what is wrong and what to do, not just the status", () => {
    const say = (problem: HttpProblem) => {
      const failure = providerFailure("asr", "百炼", new HttpFailure(problem));
      return failure instanceof JobFailure ? [failure.code, failure.detail] : null;
    };
    expect(say(status(400, "Arrearage"))).toEqual([
      "asr_quota_exceeded",
      "百炼账户欠费：到百炼控制台的费用中心补交后，再重新转录（HTTP 400 Arrearage）",
    ]);
    const freeTier = say(status(403, "AllocationQuota.FreeTierOnly"));
    expect(freeTier?.[0]).toBe("asr_quota_exceeded");
    expect(freeTier?.[1]).toContain("免费额度用完了");
    expect(freeTier?.[1]).toContain("免费额度用完即停");
    expect(freeTier?.[1]).not.toContain("充值");
    expect(say(status(402))?.[1]).toBe("百炼余额不足：充值后再重新转录（HTTP 402）");
    expect(say(status(401))?.[1]).toContain("Key 无效或已过期");
    // A 403 that is not about the key says so, though it is still a refusal for the account.
    const denied = say(status(403, "AccessDenied.Unpurchased"));
    expect(denied?.[0]).toBe("asr_auth_failed");
    expect(denied?.[1]).toContain("不一定是 Key 的问题");
    expect(denied?.[1]).not.toContain("Key 无效");
    // Passing trouble keeps the plain status.
    expect(say(status(503))?.[1]).toBe("百炼返回 HTTP 503");
  });

  test("errors that are not HTTP problems are left alone", () => {
    const bug = new TypeError("boom");
    expect(providerFailure("asr", "百炼", bug)).toBe(bug);
  });
});

describe("testFailureReason", () => {
  test.each([
    [status(401), "auth_failed"],
    [status(400, "InvalidApiKey"), "auth_failed"],
    [status(400, "Arrearage"), "quota_exceeded"],
    [status(429), "quota_exceeded"],
    [status(404), "not_found"],
    [status(400, "model_not_found"), "not_found"],
    [status(502), "unreachable"],
    [status(400), "invalid_response"],
    [{ kind: "network" }, "unreachable"],
    [{ kind: "timeout" }, "timeout"],
    [{ kind: "deadline" }, "timeout"],
    [{ kind: "invalid" }, "invalid_response"],
  ] as [HttpProblem, ProviderTestFailure][])("%j → %s", (problem, reason) => {
    expect(testFailureReason(new HttpFailure(problem))).toBe(reason);
  });
});

describe("providerSentence", () => {
  test("one line of at most 200 characters, never half an emoji", () => {
    expect(providerSentence(`${"a".repeat(198)}😀 tail`)).toBe(`${"a".repeat(198)}…`);
    expect(providerSentence(" \n\t ")).toBeNull();
    expect(providerSentence({ message: "x" })).toBeNull();
  });
});

describe("safeCode", () => {
  test("keeps machine codes and drops messages and anything echoing the key", () => {
    expect(safeCode("InvalidApiKey")).toBe("InvalidApiKey");
    expect(safeCode("Invalid API key provided")).toBeNull();
    expect(safeCode("sk1234567890abcdef", "sk1234567890abcdef")).toBeNull();
    expect(safeCode(42)).toBeNull();
  });
});

describe("abortFailure", () => {
  test("keeps the caller's reason, maps timeouts, and calls the rest a cancellation", () => {
    const own = new AbortController();
    own.abort(new JobFailure("timed_out", "90 分钟"));
    expect(abortFailure(own.signal).detail).toBe("90 分钟");
    const timeout = new AbortController();
    timeout.abort(new DOMException("t", "TimeoutError"));
    expect(abortFailure(timeout.signal).code).toBe("timed_out");
    const plain = new AbortController();
    plain.abort();
    expect(abortFailure(plain.signal).code).toBe("canceled");
  });
});
