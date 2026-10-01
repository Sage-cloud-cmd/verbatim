/**
 * Passes on the latest value at most once every `everyMs`. The first one goes out as soon as the
 * current synchronous work is done (so values pushed back to back go out as one), and whatever
 * came last during a wait goes out when the wait is over, so the newest value is never dropped.
 * Values in between are skipped. After `stop()` nothing more is written.
 */
export function latestEvery<T>(everyMs: number, write: (value: T) => void) {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let pending: { value: T } | null = null;
  let stopped = false;

  const flush = () => {
    waiting = undefined;
    if (stopped || pending === null) return;
    const { value } = pending;
    pending = null;
    write(value);
    waiting = setTimeout(flush, everyMs);
  };

  return {
    push(value: T): void {
      if (stopped) return;
      pending = { value };
      waiting ??= setTimeout(flush, 0);
    },
    stop(): void {
      stopped = true;
      pending = null;
      clearTimeout(waiting);
      waiting = undefined;
    },
  };
}
