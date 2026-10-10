import type { Credentials } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import {
  classifyProblem,
  HttpFailure,
  type HttpProblem,
  invalidResponse,
  safeCode,
} from "../failures";
import {
  type CallPolicy,
  callProvider,
  type Exchange,
  type Fetch,
  isRecord,
  openProvider,
  parseJson,
  sleep,
} from "../net/http";
import { providerLabel } from "../providers/endpoints";

export type ChatContext = {
  fetch: Fetch;
  userAgent: string;
  /** Waits between attempts at a notes request; tests replace it to see the waits without waiting. */
  pause?: (ms: number, signal: AbortSignal) => Promise<void>;
};
export type ChatMessage = { role: "system" | "user"; content: string };

/**
 * Notes are long answers: streamed, so a slow model keeps the connection alive; two minutes of
 * silence or ten minutes in total ends the attempt.
 */
const NOTES_POLICY: CallPolicy = {
  attempts: 2,
  delaysMs: [2_000],
  headersMs: 120_000,
  idleMs: 120_000,
  deadline: () => Date.now() + 600_000,
  maxBytes: 8 * 1024 * 1024,
};

/** Rate limits and server errors: the moment to stop running chunks side by side. */
export function isCongestion(problem: HttpProblem): boolean {
  return (
    problem.kind === "status" &&
    (problem.status === 429 || problem.status >= 500) &&
    classifyProblem(problem) === "transient"
  );
}

/**
 * The answer stopped arriving before the provider said it was finished: the stream closed without
 * its terminator, or the connection dropped half way. Counted as a connection failure, so it is
 * tried again like one; what had arrived is never the answer.
 */
class CutShort extends HttpFailure {
  constructor() {
    super({ kind: "network" });
  }
}

/**
 * A timed-out request may already have been billed, so only refusals, resets and a provider that
 * gave up half way (an error event that is not about money or the key) are retried.
 */
function retryable(problem: HttpProblem): boolean {
  if (problem.kind === "stream_error") return classifyProblem(problem) === "transient";
  return problem.kind === "network" || isCongestion(problem);
}

function headers(ctx: ChatContext, credentials: Credentials): Record<string, string> {
  return {
    Authorization: `Bearer ${credentials.apiKey}`,
    "Content-Type": "application/json",
    "User-Agent": ctx.userAgent,
  };
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

function firstChoice(payload: unknown): Record<string, unknown> | null {
  const choices = isRecord(payload) ? payload.choices : null;
  const first: unknown = Array.isArray(choices) ? choices[0] : null;
  return isRecord(first) ? first : null;
}

/** What the model has streamed so far in one request: its reasoning, and the answer. */
export type SoFar = { thinking: string; answer: string };

/** Reasoning a provider streams beside the answer: `reasoning_content` (百炼, 硅基流动, DeepSeek). */
function reasoningOf(part: Record<string, unknown>): string {
  return typeof part.reasoning_content === "string" ? part.reasoning_content : "";
}

/** The `finish_reason` of a choice, as sent; null when it has none (yet). */
function finishOf(choice: Record<string, unknown> | null): string | null {
  const reason = choice?.finish_reason;
  return typeof reason === "string" && reason !== "" ? reason : null;
}

/** What arrived of one answer, and what the provider said about how it ended. */
type Told = {
  content: string;
  /** The stream's terminator (`[DONE]`) arrived, or the answer came as one JSON body. */
  done: boolean;
  /** The last `finish_reason` given. */
  finish: string | null;
  /** The code of an error event; null when it had none, undefined when no such event came. */
  error: string | null | undefined;
};

/**
 * Reads an OpenAI-style event stream, passing `content` and `reasoning_content` so far to
 * `onUpdate` after every network chunk that added to either; reasoning bytes count as signs of life
 * for the idle timeout like any others. Returns what arrived and how the stream ended; whether
 * that makes an answer is `wholeAnswer`'s call. A connection that drops half way is `CutShort`.
 */
async function readStream(
  exchange: Exchange,
  maxBytes: number,
  secret: string,
  onUpdate: (content: string, reasoning: string) => void,
): Promise<Told> {
  const decoder = new TextDecoder();
  const told: Told = { content: "", done: false, finish: null, error: undefined };
  let reasoning = "";
  /** Handles one line; false once the stream has said it is done. */
  const handle = (line: string): boolean => {
    if (!line.startsWith("data:")) return true;
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      told.done = true;
      return false;
    }
    let event: unknown;
    try {
      event = JSON.parse(data);
    } catch {
      return true;
    }
    if (isRecord(event) && event.error) {
      const error = isRecord(event.error) ? event.error : {};
      told.error = safeCode(error.code, secret) ?? safeCode(error.type, secret);
      return false;
    }
    const choice = firstChoice(event);
    const delta = choice && isRecord(choice.delta) ? choice.delta : {};
    const message = choice && isRecord(choice.message) ? choice.message : {};
    told.content += text(delta.content) || text(message.content);
    reasoning += reasoningOf(delta) || reasoningOf(message);
    told.finish = finishOf(choice) ?? told.finish;
    return true;
  };
  let pending = "";
  let total = 0;
  let open = true;
  try {
    for await (const chunk of exchange.chunks()) {
      total += chunk.byteLength;
      if (total > maxBytes) throw new HttpFailure({ kind: "too_large" });
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      const before = told.content.length + reasoning.length;
      open = lines.every((line) => handle(line.trim()));
      if (told.content.length + reasoning.length !== before) onUpdate(told.content, reasoning);
      if (!open) break;
    }
  } catch (error) {
    if (error instanceof HttpFailure && error.problem.kind === "network") throw new CutShort();
    throw error;
  }
  if (open) handle(pending.trim());
  return told;
}

/**
 * Finish reasons that mean the answer was cut, by what cut it. Providers name them differently:
 * `length` (OpenAI and most), `max_tokens`, `model_length` (Mistral) for the output limit;
 * `content_filter`, `sensitive` (智谱), `safety` (Gemini) for a filter; `error`, `network_error`
 * (智谱), `insufficient_system_resource` (DeepSeek) for a provider that gave up. Any other reason
 * (`stop`, `eos`, `end_turn`, one this code has never seen) is the provider saying it finished.
 */
const CUT_BY_LIMIT = /length|max_?tokens|max_?output/i;
const CUT_BY_FILTER =
  /filter|safety|sensitive|inspection|moderation|content_policy|recitation|blocklist|prohibited/i;
const CUT_BY_FAULT = /error|insufficient_system_resource/i;

/** `（code）` after a failure's sentence, when the provider's word for it is fit to show. */
const inBrackets = (code: string | null) => (code === null ? "" : `（${code}）`);

/**
 * The answer, when the provider said it finished it: the stream's terminator arrived (some send
 * no finish reason at all), or a finish reason that is not a cut. Anything else is a failure, and
 * what had arrived is thrown away — a text cut after its last section heading looks whole to the
 * notes quality gate, and was once saved as finished notes:
 * - an error event: the provider's own code, to be classified like any other (billing, key, or
 *   worth one more try); one that names a content filter says so instead;
 * - the output limit or a content filter: a failure that says which. The same request would be cut
 *   at the same place, so it is not sent again;
 * - a stream that just ends: `CutShort`.
 * Thinking is never part of the answer, an unfinished `<think>` block included.
 */
function wholeAnswer(told: Told, label: string, secret: string): string {
  const filtered = (word: string | null) =>
    new JobFailure(
      "llm_failed",
      `${label}的内容审核拦下了这次输出${inBrackets(safeCode(word, secret))}`,
    );
  if (told.error !== undefined) {
    if (told.error !== null && CUT_BY_FILTER.test(told.error)) throw filtered(told.error);
    throw new HttpFailure({ kind: "stream_error", code: told.error });
  }
  const finish = told.finish ?? "";
  if (CUT_BY_FILTER.test(finish)) throw filtered(finish);
  if (CUT_BY_LIMIT.test(finish)) {
    const word = inBrackets(safeCode(finish, secret));
    throw new JobFailure("llm_failed", `${label}的模型达到了输出长度上限，内容没有写完${word}`);
  }
  if (CUT_BY_FAULT.test(finish)) {
    throw new HttpFailure({ kind: "stream_error", code: safeCode(finish, secret) });
  }
  if (!told.done && told.finish === null) throw new CutShort();
  const { answer } = splitThinking(told.content, "");
  if (answer === "") throw invalidResponse();
  return answer;
}

const OPEN_THINK = "<think>";
const CLOSE_THINK = "</think>";

/** `text` without a trailing start of `tag`: the tag is still arriving. */
function withoutTagStart(text: string, tag: string): string {
  for (let n = Math.min(tag.length - 1, text.length); n > 0; n--) {
    if (text.endsWith(tag.slice(0, n))) return text.slice(0, -n);
  }
  return text;
}

/**
 * A stream so far, split into thinking and answer. Thinking is the `reasoning_content`, plus an
 * inline `<think>` block at the start of the content — all of it while the block is still open,
 * and nothing of the answer until it closes (nor while the tag itself is still arriving).
 */
export function splitThinking(content: string, reasoning: string): SoFar {
  const lead = content.trimStart();
  let inline = "";
  let answer = content;
  if (lead.startsWith(OPEN_THINK)) {
    const end = lead.indexOf(CLOSE_THINK);
    inline =
      end < 0
        ? withoutTagStart(lead.slice(OPEN_THINK.length), CLOSE_THINK)
        : lead.slice(OPEN_THINK.length, end);
    answer = end < 0 ? "" : lead.slice(end + CLOSE_THINK.length);
  } else if (OPEN_THINK.startsWith(lead)) {
    answer = "";
  }
  const thinking = [reasoning.trim(), inline.trim()].filter((part) => part !== "").join("\n\n");
  return { thinking, answer: answer.trim() };
}

/**
 * Hosts whose OpenAI-compatible APIs take a top-level `enable_thinking`: 百炼 (also its workspace
 * endpoints under `aliyuncs.com`, typed in as OpenAI-compatible) and 硅基流动. Any other typed API
 * gets nothing extra, since a strict one answers an unknown field with 400.
 */
const THINKING_SWITCH_HOSTS = /(^|\.)(aliyuncs\.com|siliconflow\.cn|siliconflow\.com)$/i;

function hasThinkingSwitch(credentials: Credentials, base: string): boolean {
  if (credentials.provider !== "openai_compatible") return true;
  return THINKING_SWITCH_HOSTS.test(new URL(base).hostname);
}

/**
 * A 400 that is about `enable_thinking` itself: thinking-only models (qwq, deepseek-r1, *-thinking)
 * refuse to have it turned off, and some models refuse a parameter they do not know.
 */
function refusesThinkingSwitch(error: unknown): boolean {
  if (!(error instanceof HttpFailure)) return false;
  const { problem } = error;
  if (problem.kind !== "status" || problem.status !== 400) return false;
  const said = `${problem.code ?? ""} ${error.providerMessage ?? ""}`;
  return (
    /thinking/i.test(said) ||
    /(unsupported|not supported|unknown|unrecognized|unexpected|not permitted|not allowed|extra).{0,40}(param|argument|field)|(param|argument|field).{0,40}(unsupported|not supported|unknown|unrecognized|unexpected|not permitted|not allowed)/i.test(
      said,
    ) ||
    /不支持.{0,20}参数|参数.{0,20}不支持|未知参数|不认识的参数/.test(said)
  );
}

/** What one notes request reports while it runs. */
export type NotesHooks = {
  /** A rate limit or server error: the moment to stop running chunks side by side. */
  onCongestion?: () => void;
  /**
   * The thinking and the answer so far, both in full, each time either grows. A request that is
   * retried starts over: its first report carries only what the new attempt has said.
   */
  onSoFar?: (soFar: SoFar) => void;
};

export type NotesChat = (
  messages: ChatMessage[],
  signal: AbortSignal,
  hooks?: NotesHooks,
) => Promise<string>;

/**
 * Chat completions for the notes, streamed, at temperature 0. Where the API has the switch
 * (`hasThinkingSwitch`) models are asked not to think first: on 10-01 qwen3.8-flash thought about
 * 20 000 characters over a 2 200-character transcript, three minutes before writing a word, where
 * the notes themselves stream in within half a minute. A provider that refuses the switch (a 400
 * about it) gets the same request once more without it, and the rest of this chat's requests leave
 * it out. Models that think anyway (thinking-only ones, typed APIs) still have their thinking
 * reported beside the answer, never returned as part of it.
 *
 * What comes back is always a whole answer (`wholeAnswer`): one the provider did not finish is a
 * failure, sent once more only when the reason may pass (`retryable`).
 */
export function notesChat(ctx: ChatContext, base: string, credentials: Credentials): NotesChat {
  let switchThinkingOff = hasThinkingSwitch(credentials, base);
  const label = providerLabel(credentials);
  const pause = ctx.pause ?? sleep;
  const once = async (
    messages: ChatMessage[],
    signal: AbortSignal,
    hooks: NotesHooks,
    thinkingOff: boolean,
  ): Promise<string> => {
    const body = JSON.stringify({
      model: credentials.model,
      temperature: 0,
      stream: true,
      ...(thinkingOff ? { enable_thinking: false } : {}),
      messages,
    });
    const request = {
      fetch: ctx.fetch,
      url: `${base}/chat/completions`,
      init: { method: "POST", body, headers: headers(ctx, credentials) },
      policy: NOTES_POLICY,
      signal,
      secret: credentials.apiKey,
    };
    let shown: SoFar = { thinking: "", answer: "" };
    const onUpdate = (content: string, reasoning: string) => {
      const soFar = splitThinking(content, reasoning);
      if (soFar.thinking === shown.thinking && soFar.answer === shown.answer) return;
      shown = soFar;
      hooks.onSoFar?.(soFar);
    };
    const attempt = async (): Promise<string> => {
      shown = { thinking: "", answer: "" };
      const exchange = await openProvider(request);
      try {
        const type = exchange.header("content-type") ?? "";
        if (type.includes("text/event-stream")) {
          const told = await readStream(
            exchange,
            NOTES_POLICY.maxBytes,
            credentials.apiKey,
            onUpdate,
          );
          return wholeAnswer(told, label, credentials.apiKey);
        }
        // Some relays ignore `stream` and answer with one JSON body: whole unless it says it was cut.
        const choice = firstChoice(parseJson(await exchange.bytes(NOTES_POLICY.maxBytes)));
        const message = isRecord(choice?.message) ? choice.message : {};
        const content = text(message.content);
        const told: Told = { content, done: true, finish: finishOf(choice), error: undefined };
        const answer = wholeAnswer(told, label, credentials.apiKey);
        onUpdate(content, reasoningOf(message));
        return answer;
      } finally {
        exchange.close();
      }
    };
    for (let n = 1; ; n++) {
      try {
        return await attempt();
      } catch (error) {
        if (!(error instanceof HttpFailure)) throw error;
        if (isCongestion(error.problem)) hooks.onCongestion?.();
        if (n >= NOTES_POLICY.attempts || !retryable(error.problem)) {
          if (!(error instanceof CutShort)) throw error;
          throw new JobFailure("llm_failed", `${label}的回答没写完，连接就断了`);
        }
        await pause(NOTES_POLICY.delaysMs[n - 1] ?? 0, signal);
      }
    }
  };
  return async (messages, signal, hooks = {}) => {
    if (switchThinkingOff) {
      try {
        return await once(messages, signal, hooks, true);
      } catch (error) {
        if (!refusesThinkingSwitch(error)) throw error;
        switchThinkingOff = false;
      }
    }
    return once(messages, signal, hooks, false);
  };
}

/** The settings-page LLM test: a one-token completion. */
export async function probeChat(
  ctx: ChatContext,
  base: string,
  credentials: Credentials,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<void> {
  const body = JSON.stringify({
    model: credentials.model,
    temperature: 0,
    max_tokens: 1,
    messages: [{ role: "user", content: "OK" }],
  });
  const payload = parseJson(
    await callProvider({
      fetch: ctx.fetch,
      url: `${base}/chat/completions`,
      init: { method: "POST", body, headers: headers(ctx, credentials) },
      policy,
      signal,
      secret: credentials.apiKey,
    }),
  );
  if (!isRecord(payload) || !Array.isArray(payload.choices)) throw invalidResponse();
}
