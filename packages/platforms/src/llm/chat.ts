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
import { type TokenUsage, usageOf } from "../usage";

export type ChatContext = {
  fetch: Fetch;
  userAgent: string;
  /** Waits between attempts at a notes request; tests replace it to see the waits without waiting. */
  pause?: (ms: number, signal: AbortSignal) => Promise<void>;
};
export type ChatMessage = { role: "system" | "user"; content: string };

/**
 * Notes are long answers: streamed, so a slow model keeps the connection alive; two minutes of
 * silence or ten minutes in total ends the attempt. When a request is sent again is decided in
 * `notesChat`, by what went wrong.
 */
const NOTES_POLICY: CallPolicy = {
  attempts: 1,
  delaysMs: [],
  headersMs: 120_000,
  idleMs: 120_000,
  deadline: () => Date.now() + 600_000,
  maxBytes: 8 * 1024 * 1024,
};

/** The pause before a request that met passing trouble (5xx, a dropped connection) is sent once more. */
const SHORT_RETRY_MS = 2_000;
/**
 * Pauses before a rate-limited request is sent again, when the provider names none: a per-minute
 * limit does not clear in two seconds, and a minute after the first refusal it has.
 */
const RATE_LIMIT_WAITS_MS: readonly number[] = [20_000, 40_000];
/**
 * The longest single wait a provider may ask for with `Retry-After`. One that asks for more is not
 * talking about pace (an hourly or daily allowance is gone): the request fails at once.
 */
const RATE_LIMIT_WAIT_MAX_MS = 60_000;
/** All the waiting for rate limits one job does; with it spent, the next 429 fails the job. */
const RATE_LIMIT_BUDGET_MS = 120_000;

/** Rate limits and server errors: the moment to stop running chunks side by side. */
export function isCongestion(problem: HttpProblem): boolean {
  return (
    problem.kind === "status" &&
    (problem.status === 429 || problem.status >= 500) &&
    classifyProblem(problem) === "transient"
  );
}

/** A 429 that is about pace, not about money (`classifyProblem` tells an empty balance apart). */
function isRateLimit(problem: HttpProblem): boolean {
  return isCongestion(problem) && problem.kind === "status" && problem.status === 429;
}

/** A `Retry-After` header as milliseconds from `now`: seconds, or an HTTP date; null when unreadable. */
function retryAfterMs(header: string | null, now: number): number | null {
  const value = header?.trim() ?? "";
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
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
 * gave up half way (an error event that is not about money or the key) are sent again.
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
  /** The last `usage` given (some send it once at the end, some on every event, running). */
  usage: TokenUsage | null;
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
  const told: Told = { content: "", done: false, finish: null, error: undefined, usage: null };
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
    told.usage = usageOf(event) ?? told.usage;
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

/** The answer stopped at the output limit: the provider's default, unless room was asked for. */
class OutputLimit extends JobFailure {}

/**
 * `max_tokens` to ask for once an answer was cut at the output limit, largest first. Left unsaid,
 * a provider stops at a default of its own (8K on DeepSeek's chat model in 2026-10, less on
 * others), which the notes of a long video outrun. A model that cannot write that much refuses
 * the request, and the next size is asked for.
 */
const OUTPUT_ROOM_TOKENS: readonly number[] = [16_384, 8_192];

/** A request refused as invalid: with room asked for, the model does not take that much. */
function refusesRoom(error: unknown): boolean {
  if (!(error instanceof HttpFailure)) return false;
  const { problem } = error;
  return problem.kind === "status" && (problem.status === 400 || problem.status === 422);
}

/** `（code）` after a failure's sentence, when the provider's word for it is fit to show. */
const inBrackets = (code: string | null) => (code === null ? "" : `（${code}）`);

/**
 * The answer, when the provider said it finished it: the stream's terminator arrived (some send
 * no finish reason at all), or a finish reason that is not a cut. Anything else is a failure, and
 * what had arrived is thrown away — a text cut after its last section heading looks whole to the
 * notes quality gate, and was once saved as finished notes:
 * - an error event: the provider's own code, to be classified like any other (billing, key, or
 *   worth one more try); one that names a content filter says so instead;
 * - a content filter: a failure that says so. The same request would be stopped at the same
 *   place, so it is not sent again;
 * - the output limit: `OutputLimit`, which the caller answers by asking for more room once;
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
    throw new OutputLimit("llm_failed", `${label}的模型达到了输出长度上限，内容没有写完${word}`);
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
 * 百炼 (named, or its `aliyuncs.com` address typed in) is asked to end its stream with the token
 * counts (`stream_options.include_usage`), which it documents; it leaves them out otherwise. Others
 * are not asked: a strict API refuses a field it does not know, and the notes would fail over a log
 * line. Whatever counts any of them sends unasked are still read.
 */
function asksForUsage(credentials: Credentials, base: string): boolean {
  if (credentials.provider === "dashscope") return true;
  return (
    credentials.provider === "openai_compatible" &&
    /(^|\.)aliyuncs\.com$/i.test(new URL(base).hostname)
  );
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
  /**
   * A rate limit or server error: the moment to stop running chunks side by side. `rateLimited`
   * tells a 429 about pace from a server error.
   */
  onCongestion?: (rateLimited: boolean) => void;
  /**
   * The thinking and the answer so far, both in full, each time either grows. A request that is
   * sent again starts over, and says so: both are reported empty as soon as the failed attempt is
   * given up, before the pause, and after that only what the new attempt has said.
   */
  onSoFar?: (soFar: SoFar) => void;
  /**
   * What an answer that arrived said it cost, once per request that got one (a cut answer
   * too); null when it said nothing.
   */
  onUsage?: (usage: TokenUsage | null) => void;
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
 * failure. A request is sent again only for trouble that may pass:
 * - a rate limit (429 that is not about money): after the provider's `Retry-After`, or 20 s and
 *   then 40 s when it names none; twice at most. The limit is on the key, so everything this chat
 *   sends waits it out together, and all that waiting is capped for the chat as a whole
 *   (`RATE_LIMIT_BUDGET_MS`): one job never waits more than two minutes for rate limits;
 * - 5xx, a dropped connection, an answer cut short, an error event that is not about money or the
 *   key (`retryable`): once, two seconds later;
 * - an answer cut at the output limit: once more with room asked for (`OUTPUT_ROOM_TOKENS`). Cut
 *   again, or no size the model takes, and the first failure stands.
 */
export function notesChat(ctx: ChatContext, base: string, credentials: Credentials): NotesChat {
  let switchThinkingOff = hasThinkingSwitch(credentials, base);
  const asksUsage = asksForUsage(credentials, base);
  const label = providerLabel(credentials);
  const pause = ctx.pause ?? sleep;
  let quiet: Promise<void> | null = null;
  let waitedMs = 0;
  /**
   * Waits out a rate limit for `ms`, or joins the wait already under way (requests refused
   * together wait once, not once each). False when the chat has no waiting left for it.
   */
  const waitOut = async (ms: number, signal: AbortSignal): Promise<boolean> => {
    if (quiet !== null) {
      await quiet;
      return true;
    }
    if (waitedMs + ms > RATE_LIMIT_BUDGET_MS) return false;
    waitedMs += ms;
    const waiting = pause(ms, signal);
    // The others wait for the pause to be over, however it ends; a cancelled job ends it here.
    const period: Promise<void> = waiting
      .catch(() => {})
      .finally(() => {
        if (quiet === period) quiet = null;
      });
    quiet = period;
    await waiting;
    return true;
  };
  const once = async (
    messages: ChatMessage[],
    signal: AbortSignal,
    hooks: NotesHooks,
    thinkingOff: boolean,
  ): Promise<string> => {
    const bodyWith = (maxTokens: number | undefined) =>
      JSON.stringify({
        model: credentials.model,
        temperature: 0,
        stream: true,
        // Unasked, 百炼 leaves the token counts out of a stream (`asksForUsage`).
        ...(asksUsage ? { stream_options: { include_usage: true } } : {}),
        ...(thinkingOff ? { enable_thinking: false } : {}),
        ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
        messages,
      });
    // `openProvider` keeps a refusal's headers to itself; the one that says when to come back is
    // read on the way through.
    let retryAfter: string | null = null;
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const response = await ctx.fetch(input, init);
      retryAfter = response.headers.get("retry-after");
      return response;
    }) as unknown as Fetch;
    const requestWith = (maxTokens: number | undefined) => ({
      fetch,
      url: `${base}/chat/completions`,
      init: { method: "POST", body: bodyWith(maxTokens), headers: headers(ctx, credentials) },
      policy: NOTES_POLICY,
      signal,
      secret: credentials.apiKey,
    });
    let shown: SoFar = { thinking: "", answer: "" };
    const onUpdate = (content: string, reasoning: string) => {
      const soFar = splitThinking(content, reasoning);
      if (soFar.thinking === shown.thinking && soFar.answer === shown.answer) return;
      shown = soFar;
      hooks.onSoFar?.(soFar);
    };
    const attempt = async (maxTokens: number | undefined): Promise<string> => {
      shown = { thinking: "", answer: "" };
      const exchange = await openProvider(requestWith(maxTokens));
      try {
        const type = exchange.header("content-type") ?? "";
        if (type.includes("text/event-stream")) {
          const told = await readStream(
            exchange,
            NOTES_POLICY.maxBytes,
            credentials.apiKey,
            onUpdate,
          );
          hooks.onUsage?.(told.usage);
          return wholeAnswer(told, label, credentials.apiKey);
        }
        // Some relays ignore `stream` and answer with one JSON body: whole unless it says it was cut.
        const payload = parseJson(await exchange.bytes(NOTES_POLICY.maxBytes));
        const choice = firstChoice(payload);
        const message = isRecord(choice?.message) ? choice.message : {};
        const content = text(message.content);
        const usage = usageOf(payload);
        hooks.onUsage?.(usage);
        const told: Told = {
          content,
          done: true,
          finish: finishOf(choice),
          error: undefined,
          usage,
        };
        const answer = wholeAnswer(told, label, credentials.apiKey);
        onUpdate(content, reasoningOf(message));
        return answer;
      } finally {
        exchange.close();
      }
    };
    /** What the failed attempt had shown is void: say so now, not when the next one starts. */
    const startOver = () => {
      if (shown.thinking === "" && shown.answer === "") return;
      shown = { thinking: "", answer: "" };
      hooks.onSoFar?.(shown);
    };
    let refusals = 0;
    let retried = false;
    /** The cut that made this request ask for room, and which size it is asking for. */
    let cut: OutputLimit | null = null;
    let room = 0;
    for (;;) {
      while (quiet !== null) await quiet;
      try {
        return await attempt(cut === null ? undefined : OUTPUT_ROOM_TOKENS[room]);
      } catch (error) {
        if (error instanceof OutputLimit) {
          // Cut with room asked for: the model has no more to give.
          if (cut !== null) throw error;
          cut = error;
          startOver();
          continue;
        }
        if (cut !== null && refusesRoom(error)) {
          room++;
          if (room >= OUTPUT_ROOM_TOKENS.length) throw cut;
          continue;
        }
        if (!(error instanceof HttpFailure)) throw error;
        const { problem } = error;
        if (isCongestion(problem)) hooks.onCongestion?.(isRateLimit(problem));
        if (isRateLimit(problem)) {
          const asked = retryAfterMs(retryAfter, Date.now());
          const ms = asked === null ? RATE_LIMIT_WAITS_MS[refusals] : Math.max(1_000, asked);
          refusals++;
          if (refusals > RATE_LIMIT_WAITS_MS.length) throw error;
          if (ms === undefined || ms > RATE_LIMIT_WAIT_MAX_MS) throw error;
          if (!(await waitOut(ms, signal))) throw error;
          continue;
        }
        if (retried || !retryable(problem)) {
          if (!(error instanceof CutShort)) throw error;
          throw new JobFailure("llm_failed", `${label}的回答没写完，连接就断了`);
        }
        retried = true;
        startOver();
        await pause(SHORT_RETRY_MS, signal);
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
): Promise<string> {
  const ask = async (switchOff: boolean) => {
    const body = JSON.stringify({
      model: credentials.model,
      temperature: 0,
      // Room for a short answer, and for a model that thinks a little before giving it.
      max_tokens: 64,
      ...(switchOff ? { enable_thinking: false } : {}),
      messages: [{ role: "user", content: "请只回答一个字：好" }],
    });
    return parseJson(
      await callProvider({
        fetch: ctx.fetch,
        url: `${base}/chat/completions`,
        init: { method: "POST", body, headers: headers(ctx, credentials) },
        policy,
        signal,
        secret: credentials.apiKey,
      }),
    );
  };
  // Thinking is switched off where the provider takes that switch, as notes do; a model that
  // refuses to have it switched off is asked again without it, as notes are.
  const switchOff = hasThinkingSwitch(credentials, base);
  let payload: unknown;
  try {
    payload = await ask(switchOff);
  } catch (error) {
    if (!switchOff || !refusesThinkingSwitch(error)) throw error;
    payload = await ask(false);
  }
  if (!isRecord(payload) || !Array.isArray(payload.choices)) throw invalidResponse();
  const first = payload.choices[0];
  const message = isRecord(first) && isRecord(first.message) ? first.message : null;
  const reply = typeof message?.content === "string" ? message.content.trim() : "";
  // A thinking model may spend all of its room thinking: it still answered, with nothing to show.
  return reply.slice(0, 40);
}
