/**
 * How long requests in flight get to finish once the API is told to stop. Nothing is accepted
 * meanwhile (the proxy answers 502), so it is short: enough for an answer on its way and the end
 * of an upload, not for a whole large one. `TimeoutStopSec` in `deploy/verbatim-api.service` has
 * to stay above it.
 */
export const STOP_GRACE_MS = 20_000;

export type Stoppable = {
  /** Stops accepting requests; settles once every request in flight has been answered. */
  stopAccepting: () => Promise<void>;
  /** Closes whatever is still connected. */
  closeConnections: () => Promise<void>;
  /** Releases what the requests used (the database); called last. */
  close: () => void;
  graceMs: number;
};

/**
 * Stops the API without dropping what it was doing: no new requests, those in flight are
 * answered, then everything closes. A request that outlasts the grace period is cut, so stopping
 * never takes longer than that. Returns whether everything was answered.
 */
export async function shutDown(api: Stoppable): Promise<{ answered: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), api.graceMs);
  });
  const drained = api.stopAccepting().then(
    () => true,
    () => false,
  );
  const answered = await Promise.race([drained, deadline]);
  clearTimeout(timer);
  await api.closeConnections();
  api.close();
  return { answered };
}
