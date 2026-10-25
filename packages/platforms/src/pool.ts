import { abortFailure } from "./failures";

/**
 * Runs `task` for every item with at most `limit()` in flight (read before each start, so a
 * caller can lower it mid-run). The first failure aborts the tasks still running and is what
 * this throws: one failed chunk almost always means the rest would fail too, and each call costs
 * the person money.
 */
export async function runPool<T, R>(
  items: readonly T[],
  limit: () => number,
  signal: AbortSignal,
  task: (item: T, index: number, signal: AbortSignal) => Promise<R>,
): Promise<R[]> {
  if (signal.aborted) throw abortFailure(signal);
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  const results: R[] = new Array(items.length);
  let next = 0;
  let active = 0;
  const state: { failure: { error: unknown } | null } = { failure: null };
  let wake: (() => void)[] = [];

  const acquire = async () => {
    while (active >= Math.max(1, limit())) await new Promise<void>((resolve) => wake.push(resolve));
    active++;
  };
  const release = () => {
    active--;
    const waiting = wake;
    wake = [];
    for (const resolve of waiting) resolve();
  };

  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      await acquire();
      try {
        if (state.failure !== null) return;
        results[index] = await task(items[index] as T, index, controller.signal);
      } catch (error) {
        state.failure ??= { error };
        controller.abort();
      } finally {
        release();
      }
    }
  };

  try {
    const width = Math.min(items.length, Math.max(1, limit()));
    await Promise.all(Array.from({ length: width }, worker));
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  if (signal.aborted) throw abortFailure(signal);
  if (state.failure !== null) throw state.failure.error;
  return results;
}

/**
 * Runs `task` for the items in order, at most `limit()` at a time, starting each only while
 * `proceed()` says so: unlike `runPool`, one item going wrong is no reason to drop the others,
 * which tasks say in what they record rather than by throwing. A task that throws all the same (a
 * bug) stops further starts, and that error is thrown once the running ones are done. Rejects
 * with the abort's failure when `signal` fires.
 */
export async function runEach<T>(
  items: readonly T[],
  limit: () => number,
  signal: AbortSignal,
  proceed: () => boolean,
  task: (item: T) => Promise<void>,
): Promise<void> {
  if (signal.aborted) throw abortFailure(signal);
  let next = 0;
  let active = 0;
  const state: { thrown: { error: unknown } | null } = { thrown: null };
  let wake: (() => void)[] = [];
  const go = () => state.thrown === null && !signal.aborted && proceed();

  const worker = async () => {
    while (next < items.length && go()) {
      while (active >= Math.max(1, limit()))
        await new Promise<void>((resolve) => wake.push(resolve));
      if (next >= items.length || !go()) return;
      const item = items[next++] as T;
      active++;
      try {
        await task(item);
      } catch (error) {
        state.thrown ??= { error };
      } finally {
        active--;
        const waiting = wake;
        wake = [];
        for (const resolve of waiting) resolve();
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, limit())) }, worker));
  if (signal.aborted) throw abortFailure(signal);
  if (state.thrown !== null) throw state.thrown.error;
}

/**
 * Lets at most `limit` holders in at a time. The limit can be lowered while some are in: they
 * stay, and whoever comes next waits until enough have left.
 */
export class Gate {
  private held = 0;
  private waiting: (() => void)[] = [];

  constructor(public limit: number) {}

  /** Resolves once there is room; rejects with the abort's failure if `signal` fires first. */
  async enter(signal: AbortSignal): Promise<void> {
    while (this.held >= Math.max(1, this.limit)) {
      if (signal.aborted) throw abortFailure(signal);
      await new Promise<void>((resolve) => {
        const proceed = () => {
          signal.removeEventListener("abort", proceed);
          resolve();
        };
        signal.addEventListener("abort", proceed, { once: true });
        this.waiting.push(proceed);
      });
    }
    if (signal.aborted) throw abortFailure(signal);
    this.held++;
  }

  leave(): void {
    this.held--;
    const waiting = this.waiting;
    this.waiting = [];
    for (const proceed of waiting) proceed();
  }
}
