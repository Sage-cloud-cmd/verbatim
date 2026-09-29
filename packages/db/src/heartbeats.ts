import { desc, lt } from "drizzle-orm";
import type { Conn } from "./open";
import { workerHeartbeats } from "./schema";

export function recordHeartbeat(conn: Conn, workerId: string, now = Date.now()): void {
  conn
    .insert(workerHeartbeats)
    .values({ workerId, lastSeenAt: new Date(now) })
    .onConflictDoUpdate({ target: workerHeartbeats.workerId, set: { lastSeenAt: new Date(now) } })
    .run();
}

export function latestHeartbeat(conn: Conn): Date | null {
  return (
    conn
      .select({ at: workerHeartbeats.lastSeenAt })
      .from(workerHeartbeats)
      .orderBy(desc(workerHeartbeats.lastSeenAt))
      .limit(1)
      .get()?.at ?? null
  );
}

/** Forgets workers not seen for a day (each restart registers a new worker id). */
export function pruneHeartbeats(conn: Conn, now = Date.now()): void {
  conn
    .delete(workerHeartbeats)
    .where(lt(workerHeartbeats.lastSeenAt, new Date(now - 86_400_000)))
    .run();
}
