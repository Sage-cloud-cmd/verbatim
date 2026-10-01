/**
 * Passes on the latest value at most once every `everyMs`: the first at once, and whatever came
 * last during the wait when the wait is over, so the newest value is never dropped. Values in
 * between are skipped. After `stop()` nothing more is written.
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
      if (waiting === undefined) flush();
    },
    stop(): void {
      stopped = true;
      pending = null;
      clearTimeout(waiting);
      waiting = undefined;
    },
  };
}
