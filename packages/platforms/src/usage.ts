import { isRecord } from "./net/http";

/** Tokens a provider says one request used: what its bill counts, input and output apart. */
export type TokenUsage = { input: number; output: number };

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

/**
 * The `usage` a provider put in its answer: `input_tokens`/`output_tokens` (百炼's own API) or
 * `prompt_tokens`/`completion_tokens` (OpenAI-style chat). Null when it said nothing usable.
 */
export function usageOf(payload: unknown): TokenUsage | null {
  const usage = isRecord(payload) && isRecord(payload.usage) ? payload.usage : null;
  if (usage === null) return null;
  const input = count(usage.input_tokens) ?? count(usage.prompt_tokens);
  const output = count(usage.output_tokens) ?? count(usage.completion_tokens);
  return input === null || output === null ? null : { input, output };
}

/**
 * What a job's requests added up to, for one log line. Only answers that arrived count: a request
 * given up while it hung (sent again sooner, `CallPolicy.firstHeadersMs`) or cut off mid-stream may
 * still be billed, and is not here.
 */
export class Tally {
  requests = 0;
  /** Answers that came without a usable `usage`. */
  silent = 0;
  input = 0;
  output = 0;

  add(usage: TokenUsage | null): void {
    this.requests++;
    if (usage === null) {
      this.silent++;
      return;
    }
    this.input += usage.input;
    this.output += usage.output;
  }

  /** `用量：…` for the log, or null when no answer said what it cost. */
  line(): string | null {
    if (this.requests === this.silent) return null;
    const n = (value: number) => value.toLocaleString("en-US");
    const silent = this.silent > 0 ? `，其中 ${this.silent} 次没报用量` : "";
    return `用量：${this.requests} 次请求，输入 ${n(this.input)} Token，输出 ${n(this.output)} Token${silent}`;
  }
}
