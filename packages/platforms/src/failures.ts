import type { JobErrorCode, ProviderTestFailure } from "@verbatim/contract";
import { JobFailure } from "@verbatim/core";

/**
 * What went wrong with one HTTP exchange, reduced to facts that are safe to keep: never a URL,
 * a key or a provider message. `code` is the provider's machine code when it looked like one.
 */
export type HttpProblem =
  | { kind: "status"; status: number; code: string | null }
  /** DNS, connect, TLS or reset. */
  | { kind: "network" }
  /** No response headers, or no body bytes, within the idle limit. */
  | { kind: "timeout" }
  /** The response kept dripping past its total deadline. */
  | { kind: "deadline" }
  | { kind: "too_large" }
  /** A provider answered 3xx; provider calls never follow redirects. */
  | { kind: "redirect" }
  /** 2xx, but the body is not what the API promises. */
  | { kind: "invalid" }
  /** A streamed response reported an error event before finishing. */
  | { kind: "stream_error"; code: string | null };

export class HttpFailure extends Error {
  constructor(readonly problem: HttpProblem) {
    super(problem.kind === "status" ? `HTTP ${problem.status}` : problem.kind);
    this.name = "HttpFailure";
  }
}

export function invalidResponse(): HttpFailure {
  return new HttpFailure({ kind: "invalid" });
}

/**
 * The caller aborted. A reason the caller chose (a `JobFailure`) wins; `AbortSignal.timeout`
 * becomes `timed_out`; anything else is a cancellation.
 */
export function abortFailure(signal: AbortSignal): JobFailure {
  const reason: unknown = signal.reason;
  if (reason instanceof JobFailure) return reason;
  if (reason instanceof DOMException && reason.name === "TimeoutError") {
    return new JobFailure("timed_out");
  }
  return new JobFailure("canceled");
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortFailure(signal);
}

/** Provider codes are only kept when they look like codes, so no message text or secret leaks. */
export function safeCode(raw: unknown, secret = ""): string | null {
  if (typeof raw !== "string" || !/^[A-Za-z][A-Za-z0-9._]{0,63}$/.test(raw)) return null;
  if (secret !== "" && raw.length >= 6 && (secret.includes(raw) || raw.includes(secret))) {
    return null;
  }
  return raw;
}

export type FailureClass = "quota" | "auth" | "transient" | "invalid";

const QUOTA_CODES = new Set(["Arrearage", "AllocationQuota.FreeTierOnly"]);
const AUTH_CODES = new Set(["InvalidApiKey", "invalid_api_key"]);

/** Billing beats credentials beats "try again later"; everything else is a plain failure. */
export function classifyProblem(problem: HttpProblem): FailureClass {
  switch (problem.kind) {
    case "status": {
      const { status, code } = problem;
      const quotaCode = code !== null && QUOTA_CODES.has(code);
      if (status === 402 || quotaCode || (status === 429 && code === "insufficient_quota")) {
        return "quota";
      }
      if (status === 401 || status === 403 || (code !== null && AUTH_CODES.has(code))) {
        return "auth";
      }
      if (status === 429 || status >= 500) return "transient";
      return "invalid";
    }
    case "stream_error": {
      const code = problem.code ?? "";
      if (QUOTA_CODES.has(code) || code === "insufficient_quota") return "quota";
      if (AUTH_CODES.has(code)) return "auth";
      return "transient";
    }
    case "network":
    case "timeout":
    case "deadline":
      return "transient";
    default:
      return "invalid";
  }
}

/** Worth another attempt: rate limits, server errors and connection trouble, but never billing. */
export function isRetryable(problem: HttpProblem): boolean {
  if (problem.kind === "network" || problem.kind === "timeout") return true;
  return problem.kind === "status" && classifyProblem(problem) === "transient";
}

export type Stage = "asr" | "llm";

export function jobErrorCode(stage: Stage, cls: FailureClass): JobErrorCode {
  if (cls === "quota") return `${stage}_quota_exceeded`;
  if (cls === "auth") return `${stage}_auth_failed`;
  return `${stage}_failed`;
}

function describe(problem: HttpProblem, label: string): string {
  switch (problem.kind) {
    case "status":
      return `${label}返回 HTTP ${problem.status}${problem.code ? `（${problem.code}）` : ""}`;
    case "network":
      return `无法连接${label}`;
    case "timeout":
      return `${label}响应超时`;
    case "deadline":
      return `${label}响应时间过长，已放弃`;
    case "too_large":
      return `${label}返回的数据过大`;
    case "redirect":
      return `${label}返回了重定向，已拒绝跟随`;
    case "invalid":
      return `${label}返回的内容无法识别`;
    case "stream_error":
      return `${label}在输出途中报错${problem.code ? `（${problem.code}）` : ""}`;
  }
}

/**
 * The job failure for an error raised while talking to a provider. `JobFailure`s pass through;
 * anything that is not an HTTP problem is a bug and is returned unchanged (the worker records it
 * as `internal`).
 */
export function providerFailure(stage: Stage, label: string, error: unknown): unknown {
  if (!(error instanceof HttpFailure)) return error;
  const problem = error.problem;
  return new JobFailure(jobErrorCode(stage, classifyProblem(problem)), describe(problem, label));
}

/** The same classification, phrased for the settings page's connection test. */
export function testFailureReason(error: unknown): ProviderTestFailure {
  if (!(error instanceof HttpFailure)) return "invalid_response";
  const problem = error.problem;
  switch (problem.kind) {
    case "status": {
      const cls = classifyProblem(problem);
      if (cls === "auth") return "auth_failed";
      if (cls === "quota" || problem.status === 429) return "quota_exceeded";
      if (problem.status === 404 || /model_?not_?(found|exist)/i.test(problem.code ?? "")) {
        return "not_found";
      }
      if (problem.status >= 500) return "unreachable";
      return "invalid_response";
    }
    case "stream_error": {
      const cls = classifyProblem(problem);
      if (cls === "auth") return "auth_failed";
      return cls === "quota" ? "quota_exceeded" : "invalid_response";
    }
    case "network":
      return "unreachable";
    case "timeout":
    case "deadline":
      return "timeout";
    default:
      return "invalid_response";
  }
}
