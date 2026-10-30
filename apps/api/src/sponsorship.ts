import {
  ProviderSlot,
  type SponsoredUse,
  type Sponsorship,
  type UpdateSponsorshipRequest,
} from "@verbatim/contract";
import { DomainError, minutesOf, usageMonth } from "@verbatim/core";
import {
  type Conn,
  type Db,
  effectiveProviders,
  findUserRow,
  providerRow,
  providerRows,
  setSponsorship,
  sponsoredSeconds,
  sponsoredUsageIn,
  sponsorship,
} from "@verbatim/db";

/** Slots in the order pages list them: primary, backup, LLM. */
const inOrder = (slots: Iterable<ProviderSlot>) => {
  const filled = new Set(slots);
  return ProviderSlot.options.filter((slot) => filled.has(slot));
};

/**
 * What a person gets from lent keys (`ProviderSettings.sponsored`): the slots they left empty
 * that the sponsor's keys cover, and where they stand in this month's allowance. Null while
 * nothing is lent, and for the sponsor.
 */
export function sponsoredUse(conn: Conn, userId: string, now = Date.now()): SponsoredUse | null {
  const { sponsorId, monthlyMinutes } = sponsorship(conn);
  if (sponsorId === null || sponsorId === userId) return null;
  const lent = [...effectiveProviders(conn, userId)]
    .filter(([, provider]) => provider.sponsored)
    .map(([slot]) => slot);
  return {
    slots: inOrder(lent),
    monthlyMinutes,
    usedMinutes: minutesOf(sponsoredSeconds(conn, userId, usageMonth(now))),
  };
}

/**
 * Lending the site's keys, for the admin page: whether an admin lends theirs, how much each
 * person may use a month, and who has used how much this month. No key is read here.
 */
export function createSponsorship(deps: { db: Db; now?: () => number }) {
  const { db } = deps;
  const now = deps.now ?? Date.now;

  function get(): Sponsorship {
    const { sponsorId, monthlyMinutes } = sponsorship(db);
    const sponsor = sponsorId === null ? undefined : findUserRow(db, sponsorId);
    return {
      sponsor: sponsor ? { id: sponsor.id, name: sponsor.name } : null,
      monthlyMinutes,
      slots: sponsor ? inOrder(providerRows(db, sponsor.id).map((row) => row.slot)) : [],
      usage: sponsoredUsageIn(db, usageMonth(now())).map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email,
        minutes: minutesOf(row.seconds),
      })),
    };
  }

  return {
    get,

    /** Turning it on makes `actorId` (an admin) the sponsor; turning it off lends nothing. */
    update(actorId: string, request: UpdateSponsorshipRequest): Sponsorship {
      if (request.enabled && !providerRow(db, actorId, "asr_primary")) {
        throw new DomainError(
          "validation_failed",
          "你还没有填语音识别（主）的 Key，没有可以借出的：先在「设置 → 服务商」里填好",
        );
      }
      setSponsorship(
        db,
        { sponsorId: request.enabled ? actorId : null, monthlyMinutes: request.monthlyMinutes },
        now(),
      );
      return get();
    },
  };
}

export type SponsorshipService = ReturnType<typeof createSponsorship>;
