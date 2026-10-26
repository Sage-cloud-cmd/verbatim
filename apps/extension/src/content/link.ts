import type { BackgroundRequest, BackgroundResponse } from "../lib/messages";
import { DEFAULT_PREFS, type Prefs } from "../lib/prefs";
import { ask, contextLost, extensionAlive } from "../lib/runtime";

// The content script's line to the background worker. Every request on it ends: with the answer,
// or with one of three errors that say what to do next.

/** The extension was reloaded or updated under this page: only reloading the page helps. */
export class StaleExtension extends Error {}

/** Nobody waits for the answer any more (the page moved on to another video). */
export class Dropped extends Error {}

/**
 * No answer: the worker was stopped mid-request, or it took far too long. Nothing is wrong with
 * the page; asking again starts the worker again.
 */
export class NoAnswer extends Error {}

export type CallOptions = {
  /** Aborting drops the request, here and on its way to the server. */
  signal?: AbortSignal;
};

export type Call = <M extends BackgroundRequest>(
  message: M,
  options?: CallOptions,
) => Promise<BackgroundResponse[M["type"]]>;

/**
 * How long to wait for the worker, by request: a little longer than the worker itself gives the
 * server (`lib/api.ts`), so its own "连接慢" arrives first whenever it is alive to say so.
 */
function patience(type: BackgroundRequest["type"]): number {
  switch (type) {
    case "page_import":
    case "import_join":
      return 640_000;
    case "panel_transcript":
      return 30_000;
    case "course_import":
      return 40_000;
    case "page_state":
    case "course_lookup":
    case "bilibili_part_count":
    case "bilibili_parts":
    case "panel_video":
    case "panel_notes":
    case "panel_so_far":
      return 12_000;
    case "video_action":
    case "bilibili_parts_import":
      return 20_000;
    default:
      return 6_000;
  }
}

let sent = 0;
const lineId = Math.random().toString(36).slice(2, 10);

/** `ask` that always ends, and tells an orphaned script apart from a request that got no answer. */
export const call: Call = (message, options = {}) => {
  type Answer = BackgroundResponse[(typeof message)["type"]];
  const { signal } = options;
  if (!extensionAlive()) return Promise.reject(new StaleExtension());
  if (signal?.aborted) return Promise.reject(new Dropped());
  const requestId = `${lineId}-${++sent}`;
  const outgoing = signal ? { ...message, requestId } : message;
  return new Promise<Answer>((resolve, reject) => {
    let over = false;
    const end = (settle: () => void) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", drop);
      settle();
    };
    const cancel = () => {
      if (signal) void ask({ type: "cancel", requestIds: [requestId] }).catch(() => undefined);
    };
    const drop = () =>
      end(() => {
        cancel();
        reject(new Dropped());
      });
    const timer = setTimeout(
      () =>
        end(() => {
          cancel();
          reject(new NoAnswer());
        }),
      patience(message.type),
    );
    signal?.addEventListener("abort", drop, { once: true });
    ask(outgoing).then(
      (answer) =>
        end(() => (answer === undefined ? reject(new NoAnswer()) : resolve(answer as Answer))),
      (error: unknown) =>
        end(() => reject(contextLost(error) ? new StaleExtension() : new NoAnswer())),
    );
  });
};

/**
 * The stored preferences, or the defaults when the worker gives no answer: what waits for them
 * (the launcher, which shows only once they are known) is not held back for good by one request
 * that got lost. Only an extension gone from under the page fails (`StaleExtension`).
 */
export async function readPrefs(send: Call = call): Promise<Prefs> {
  try {
    return await send({ type: "prefs_get" });
  } catch (error) {
    if (error instanceof StaleExtension) throw error;
    return DEFAULT_PREFS;
  }
}
