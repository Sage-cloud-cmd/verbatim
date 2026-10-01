import type { Credentials } from "@verbatim/core";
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
  withRetry,
} from "../net/http";

export type ChatContext = { fetch: Fetch; userAgent: string };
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

/** A timed-out request may already have been billed, so only refusals and resets are retried. */
function retryable(problem: HttpProblem): boolean {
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

/**
 * Reads an OpenAI-style event stream, passing the answer so far to `onText` after every network
 * chunk that added to it. Only `content` is the answer: `reasoning_content` (what thinking models
 * stream before answering) is dropped, though its bytes still count as signs of life for the idle
 * timeout. When the stream ends early (no `[DONE]`, or an error event) whatever arrived is still
 * returned: the notes quality gate decides whether it is whole.
 */
async function readStream(
  exchange: Exchange,
  maxBytes: number,
  secret: string,
  onText: (soFar: string) => void,
): Promise<string> {
  const decoder = new TextDecoder();
  let content = "";
  let streamError: string | null | undefined;
  /** Handles one line; false once the stream has said it is done. */
  const handle = (line: string): boolean => {
    if (!line.startsWith("data:")) return true;
    const data = line.slice(5).trim();
    if (data === "[DONE]") return false;
    let event: unknown;
    try {
      event = JSON.parse(data);
    } catch {
      return true;
    }
    if (isRecord(event) && event.error) {
      const error = isRecord(event.error) ? event.error : {};
      streamError = safeCode(error.code, secret) ?? safeCode(error.type, secret);
      return false;
    }
    const choice = firstChoice(event);
    const delta = choice && isRecord(choice.delta) ? choice.delta : {};
    const message = choice && isRecord(choice.message) ? choice.message : {};
    content += text(delta.content) || text(message.content);
    return true;
  };
  let pending = "";
  let total = 0;
  let open = true;
  for await (const chunk of exchange.chunks()) {
    total += chunk.byteLength;
    if (total > maxBytes) throw new HttpFailure({ kind: "too_large" });
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    const before = content;
    open = lines.every((line) => handle(line.trim()));
    if (content !== before) onText(content);
    if (!open) break;
  }
  if (open) handle(pending.trim());
  const answer = content.trim();
  if (answer !== "") return answer;
  if (streamError !== undefined) throw new HttpFailure({ kind: "stream_error", code: streamError });
  throw invalidResponse();
}

/** Some reasoning models put their thinking inline; it is not part of the answer. */
function withoutThinking(content: string): string {
  return content.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "");
}

/** The answer in a stream so far: empty while an inline `<think>` block is still open. */
function answerSoFar(raw: string): string {
  if (/^\s*<think>/.test(raw) && !raw.includes("</think>")) return "";
  return withoutThinking(raw).trim();
}

/**
 * Providers whose newer models think before answering unless told not to. Their OpenAI-compatible
 * APIs take a top-level `enable_thinking`; a typed OpenAI-compatible API gets nothing extra, since
 * a strict one answers an unknown field with 400.
 */
const THINKING_SWITCH = new Set<Credentials["provider"]>(["dashscope", "siliconflow"]);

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
   * The answer written so far, thinking left out, each time more of it arrives. A request that is
   * retried starts over from its first characters.
   */
  onText?: (soFar: string) => void;
};

export type NotesChat = (
  messages: ChatMessage[],
  signal: AbortSignal,
  hooks?: NotesHooks,
) => Promise<string>;

/**
 * Chat completions for the notes, streamed, at temperature 0. 百炼 and 硅基流动 are asked not to
 * think first (`enable_thinking: false`): their newer models otherwise think for minutes before
 * writing a word. A provider that refuses the switch (a 400 about it) gets the same request once
 * more without it, and the rest of this chat's requests leave it out.
 */
export function notesChat(ctx: ChatContext, base: string, credentials: Credentials): NotesChat {
  let switchThinkingOff = THINKING_SWITCH.has(credentials.provider);
  const once = (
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
    let shown = "";
    const onText = (raw: string) => {
      const answer = answerSoFar(raw);
      if (answer === "" || answer === shown) return;
      shown = answer;
      hooks.onText?.(answer);
    };
    return withRetry(
      {
        attempts: NOTES_POLICY.attempts,
        delaysMs: NOTES_POLICY.delaysMs,
        signal,
        retryable,
        onFailure: (problem) => {
          if (isCongestion(problem)) hooks.onCongestion?.();
        },
      },
      async () => {
        shown = "";
        const exchange = await openProvider(request);
        try {
          const type = exchange.header("content-type") ?? "";
          if (type.includes("text/event-stream")) {
            return withoutThinking(
              await readStream(exchange, NOTES_POLICY.maxBytes, credentials.apiKey, onText),
            );
          }
          // Some relays ignore `stream` and answer with one JSON body.
          const choice = firstChoice(parseJson(await exchange.bytes(NOTES_POLICY.maxBytes)));
          const content = text(isRecord(choice?.message) ? choice.message.content : null).trim();
          if (content === "") throw invalidResponse();
          onText(content);
          return withoutThinking(content);
        } finally {
          exchange.close();
        }
      },
    );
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
