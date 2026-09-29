import type { Progress } from "@verbatim/core";

/**
 * Passes on whole percentages in 0–100, only when they go up: callers may write each one to
 * the database, and downloads report on every network chunk.
 */
export function steadyProgress(onProgress: Progress): Progress {
  let last = -1;
  return (percent) => {
    const value = Math.min(100, Math.max(0, Math.floor(percent)));
    if (value <= last) return;
    last = value;
    onProgress(value);
  };
}
