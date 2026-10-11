import { classifyProblem, HttpFailure } from "../failures";
import { sleep } from "../net/http";
import type { Gate } from "../pool";

/**
 * Pauses before a chunk is tried again after its provider had a bad moment. Each try is a whole
 * round: every request of the chunk with its own three quick attempts (`TRANSCRIBE_POLICY`).
 *
 * Worst case for one chunk: four rounds with 10 + 20 + 40 s between them. Against a provider that
 * answers its errors at once a round is over in about 6 s (the 2 s and 4 s between quick
 * attempts), so the chunk gives up after roughly a minute and a half (measured: 94 s). A request
 * that hangs is cut off after 60 s, three times, and that ends the chunk after about 3 minutes
 * with no further round. The only bound on a provider that holds every attempt for its full
 * 240 s before failing it is the job's own wall-clock limit.
 */
const WAITS_MS: readonly number[] = [10_000, 20_000, 40_000];

/**
 * What a failed round calls for, once its quick attempts are used up.
 *
 * `slow_down`: the provider said "too many requests" (about pace, not about money: an empty
 * balance is told apart by `classifyProblem`) or answered 5xx: wait, with half as many requests
 * in flight from now on.
 * `wait`: the connection failed, which says nothing about the provider's load: wait only.
 * null: no point in another round. That includes timeouts and deadlines: the three quick attempts
 * were three full recognitions already, each waited out to the end.
 */
function afterFailure(error: unknown): "slow_down" | "wait" | null {
  if (!(error instanceof HttpFailure)) return null;
  const problem = error.problem;
  if (problem.kind === "network") return "wait";
  return problem.kind === "status" && classifyProblem(problem) === "transient" ? "slow_down" : null;
}

/**
 * Runs one chunk's `round` through `gate`, the retries too, and gives a provider that is having
 * a bad moment time instead of failing the transcript: the chunks already recognised were paid
 * for. `timeScale` multiplies the pauses; tests shrink it.
 */
export async function withPatience<T>(
  gate: Gate,
  signal: AbortSignal,
  timeScale: number,
  round: () => Promise<T>,
): Promise<T> {
  for (let tried = 0; ; tried++) {
    let wait: number;
    await gate.enter(signal);
    try {
      return await round();
    } catch (error) {
      const next = WAITS_MS[tried];
      const how = next === undefined ? null : afterFailure(error);
      if (next === undefined || how === null) throw error;
      if (how === "slow_down") gate.limit = Math.max(1, Math.floor(gate.limit / 2));
      wait = next;
    } finally {
      gate.leave();
    }
    await sleep(wait * timeScale, signal);
  }
}
