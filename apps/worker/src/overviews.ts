import { JobFailure, type Platforms } from "@verbatim/core";
import {
  claimSeriesOverview,
  type Db,
  failSeriesOverview,
  loadCredentials,
  releaseSeriesOverview,
  renewSeriesOverviewLease,
  requeueExpiredSeriesOverviews,
  type SecretBox,
  saveSeriesOverview,
  seriesOverviewParts,
} from "@verbatim/db";
import type { WorkerSettings } from "./config";
import { redactKey } from "./jobs/transcribe";

/** How often the worker looks for a series whose overview is due. */
export const OVERVIEW_EVERY_MS = 30_000;
/** One overview is one or two requests to the model; past this it is given up as timed out. */
const OVERVIEW_TIMEOUT_MS = 20 * 60_000;
/** At most this many overviews a round, so a round always ends; the rest wait for the next one. */
const OVERVIEWS_PER_ROUND = 20;

export type OverviewDeps = {
  db: Db;
  platforms: Platforms;
  box: SecretBox;
  settings: WorkerSettings;
  now: () => number;
  /** Ids, counts, lengths, times and error codes only: never notes, titles or keys. */
  log: (message: string) => void;
};

/**
 * Writes series overviews beside the queue, one at a time: takes the next one due (see
 * `claimSeriesOverview`), writes it from its parts' notes as they are now with the owner's notes
 * model, and saves it with the revisions it was written from. An owner with no notes model gets a
 * failure recorded once (`llm_not_configured`), not a try every round.
 */
export function createOverviewWriter(deps: OverviewDeps) {
  const { db, settings } = deps;
  const controller = new AbortController();
  let current: Promise<void> | null = null;

  async function writeOne(): Promise<boolean> {
    if (controller.signal.aborted) return false;
    requeueExpiredSeriesOverviews(db, deps.now());
    const claim = claimSeriesOverview(db, settings.workerId, settings.leaseMs, deps.now());
    if (!claim) return false;
    const { row } = claim;
    const owner = settings.workerId;
    const startedAt = performance.now();
    const took = () => `${((performance.now() - startedAt) / 1000).toFixed(1)}s`;
    const parts = seriesOverviewParts(db, row);
    if (parts.length === 0) {
      releaseSeriesOverview(db, claim, owner, true);
      return true;
    }
    const credentials = loadCredentials(db, deps.box, row.userId, "llm");
    if (!credentials) {
      failSeriesOverview(db, claim, owner, {
        code: "llm_not_configured",
        detail: "请先在设置里配置写笔记的模型",
      });
      deps.log(`overview ${row.id} not written: llm_not_configured`);
      return true;
    }
    const attempt = new AbortController();
    let lost = false;
    let timedOut = false;
    const renew = setInterval(() => {
      try {
        if (!renewSeriesOverviewLease(db, row.id, owner, settings.leaseMs, deps.now())) {
          lost = true;
          attempt.abort(new Error("lease lost"));
        }
      } catch {
        // A busy database: the next renewal, well inside the lease, tries again.
      }
    }, settings.renewEveryMs);
    const deadline = setTimeout(() => {
      timedOut = true;
      attempt.abort(new Error("timed out"));
    }, OVERVIEW_TIMEOUT_MS);
    try {
      const written = await deps.platforms.writeSeriesOverview(
        {
          title: row.title,
          platform: row.platform,
          parts: parts.map(({ index, title, notes }) => ({ index, title, notes })),
        },
        credentials,
        AbortSignal.any([controller.signal, attempt.signal]),
      );
      const sources = Object.fromEntries(parts.map((part) => [part.videoId, part.revision]));
      if (saveSeriesOverview(db, claim, owner, { ...written, sources }, deps.now())) {
        deps.log(
          `overview ${row.id} written in ${took()}: ${parts.length} parts, ${written.markdown.length} chars`,
        );
      } else {
        deps.log(`overview ${row.id} lost its lease; result dropped`);
      }
    } catch (error) {
      if (lost) {
        deps.log(`overview ${row.id} lost its lease; result dropped`);
      } else if (controller.signal.aborted && !timedOut) {
        releaseSeriesOverview(db, claim, owner);
      } else {
        const failure = redactKey(error, credentials);
        const { code, detail } = timedOut
          ? { code: "timed_out" as const, detail: `超过 ${OVERVIEW_TIMEOUT_MS / 60_000} 分钟上限` }
          : failure instanceof JobFailure
            ? { code: failure.code, detail: failure.detail }
            : { code: "internal" as const, detail: null };
        failSeriesOverview(db, claim, owner, { code, detail });
        const reason =
          failure instanceof JobFailure ? "" : ` (${(failure as Error)?.name ?? "error"})`;
        deps.log(`overview ${row.id} failed after ${took()}: ${code}${reason}`);
      }
    } finally {
      clearInterval(renew);
      clearTimeout(deadline);
    }
    return true;
  }

  return {
    /**
     * Writes what is due, one after another, until nothing is; a round already going on is
     * joined. Never rejects: it runs unawaited beside the queue.
     */
    round(): Promise<void> {
      current ??= (async () => {
        for (let n = 0; n < OVERVIEWS_PER_ROUND && (await writeOne()); n++) {}
      })()
        .catch((error) => deps.log(`overview round failed: ${(error as Error)?.message ?? error}`))
        .finally(() => {
          current = null;
        });
      return current;
    },

    /** Stops the overview being written, handing it back to wait for the next worker. */
    async stop(): Promise<void> {
      controller.abort(new Error("worker stopping"));
      await current;
    },
  };
}
