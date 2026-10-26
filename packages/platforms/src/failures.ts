import type { JobErrorCode, ProviderTestFailure } from "@verbatim/contract";
import { JobFailure } from "@verbatim/core";

/**
 * What went wrong with one HTTP exchange, reduced to facts that are safe to keep: never a URL,
 * a key or a provider message. `code` is the provider's machine code when it looked like one.
 */
export type HttpProblem =
  | {
      kind: "status";
      status: number;
      code: string | null;
      /**
       * The provider said the account's balance or quota is used up where its code alone does not
       * tell (火山引擎 uses one code for that and for rate limits): an empty balance, whatever the
       * status, with the provider's own code kept for whoever reads it.
       */
      exhausted?: true;
    }
  /** DNS, connect, TLS or reset. */
  | { kind: "network" }
  /** No response headers, or no body bytes, within the idle limit. */
  | { kind: "timeout" }
  /** The response kept dripping past its total deadline. */
  | { kind: "deadline" }
  | { kind: "too_large" }
  /** A provider answered 3xx; provider calls never follow redirects. */
  | { kind: "redirect" }
  /**
   * 2xx, but the body is not what the API promises. `why` is which of our checks it failed, in
   * words written here, never taken from the body.
   */
  | { kind: "invalid"; why?: string }
  /** A streamed response reported an error event before finishing. */
  | { kind: "stream_error"; code: string | null };

export class HttpFailure extends Error {
  /**
   * The provider's own error sentence (see `providerSentence`), for the settings page only. It is
   * kept out of `problem` and private, so a job failure or a logged error never carries it.
   */
  readonly #providerMessage: string | null;

  constructor(
    readonly problem: HttpProblem,
    providerMessage: string | null = null,
  ) {
    super(problem.kind === "status" ? `HTTP ${problem.status}` : problem.kind);
    this.name = "HttpFailure";
    this.#providerMessage = providerMessage;
  }

  get providerMessage(): string | null {
    return this.#providerMessage;
  }
}

export function invalidResponse(why?: string): HttpFailure {
  return new HttpFailure(why === undefined ? { kind: "invalid" } : { kind: "invalid", why });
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

/**
 * A provider's error message made fit to show: the key cut out wherever it appears, control
 * characters and line breaks flattened, at most 200 characters. Null when there is no text.
 */
export function providerSentence(raw: unknown, secret = ""): string | null {
  if (typeof raw !== "string") return null;
  const redacted = secret === "" ? raw : raw.replaceAll(secret, "***");
  const line = redacted.replace(/[\p{Cc}\s]+/gu, " ").trim();
  if (line === "") return null;
  if (line.length <= 200) return line;
  // The contract counts UTF-16 units; a cut between two halves of an emoji drops the half.
  const cut = line.slice(0, 199);
  const last = cut.charCodeAt(cut.length - 1);
  return `${last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut}…`;
}

export type FailureClass = "quota" | "auth" | "transient" | "invalid";

/**
 * `insufficient_user_quota`: one-api / new-api gateways (403) when the balance is gone.
 * `quota_exceeded`: ElevenLabs (401, `{detail:{status}}`) when the plan's credits are used up.
 */
const QUOTA_CODES = new Set([
  "Arrearage",
  "AllocationQuota.FreeTierOnly",
  "insufficient_user_quota",
  "quota_exceeded",
]);
const AUTH_CODES = new Set(["InvalidApiKey", "invalid_api_key"]);

/** Billing beats credentials beats "try again later"; everything else is a plain failure. */
export function classifyProblem(problem: HttpProblem): FailureClass {
  switch (problem.kind) {
    case "status": {
      const { status, code } = problem;
      // `quota_exceeded` is ElevenLabs' used-up credits (401); a gateway answering 429 with it
      // means a pace limit, so with 429 it is not about money.
      const quotaCode =
        code !== null && QUOTA_CODES.has(code) && !(code === "quota_exceeded" && status === 429);
      const said = problem.exhausted === true;
      if (
        status === 402 ||
        quotaCode ||
        said ||
        (status === 429 && code === "insufficient_quota")
      ) {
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

/**
 * What a refusal for the account means and what the person does about it, for the provider codes
 * whose meaning is documented. The words are ours; the code is kept at the end for whoever reads
 * the server log or asks the provider.
 */
const ACCOUNT_ADVICE: Record<string, (label: string) => string> = {
  Arrearage: (label) => `${label}账户欠费：到${label}控制台的费用中心补交后，再重新转录`,
  "AllocationQuota.FreeTierOnly": (label) =>
    `${label}这个模型的免费额度用完了，而且开着「免费额度用完即停」：到${label}控制台关掉这个开关（之后按量收费），或换一个还有免费额度的模型`,
  insufficient_user_quota: (label) => `${label}余额不足：充值后再重新转录`,
  insufficient_quota: (label) => `${label}额度用完了：充值或等额度恢复后再重新转录`,
  quota_exceeded: (label) => `${label}额度用完了：充值或等额度恢复后再重新转录`,
  // ElevenLabs (401): its free tier is refused from data-centre addresses, which this server has.
  detected_unusual_activity: (label) =>
    `${label}免费档不能从服务器调用，需要付费档：到${label}升级后再重新转录，或换一家语音识别服务`,
  InvalidApiKey: (label) => `${label}说 Key 无效或已过期：到设置里换一个有效的 Key`,
  invalid_api_key: (label) => `${label}说 Key 无效或已过期：到设置里换一个有效的 Key`,
};

/** A refusal for the account in plain words, or null when the problem is not one. */
function accountAdvice(problem: HttpProblem & { kind: "status" }, label: string): string | null {
  const known = problem.code === null ? undefined : ACCOUNT_ADVICE[problem.code];
  if (known) return known(label);
  if (problem.exhausted === true) return `${label}余额或额度用完了：充值后再重新转录`;
  if (problem.status === 402) return `${label}余额不足：充值后再重新转录`;
  if (problem.status === 401) return `${label}说 Key 无效或已过期：到设置里换一个有效的 Key`;
  if (problem.status === 403) {
    return `${label}拒绝了这次请求：常见原因是账号没开通这个模型、没有权限或地域不对，不一定是 Key 的问题`;
  }
  return null;
}

function describe(problem: HttpProblem, label: string): string {
  switch (problem.kind) {
    case "status": {
      const advice =
        classifyProblem(problem) === "transient" ? null : accountAdvice(problem, label);
      if (advice)
        return `${advice}（HTTP ${problem.status}${problem.code ? ` ${problem.code}` : ""}）`;
      return `${label}返回 HTTP ${problem.status}${problem.code ? `（${problem.code}）` : ""}`;
    }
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
      return `${label}返回的内容无法识别${problem.why ? `（${problem.why}）` : ""}`;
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
