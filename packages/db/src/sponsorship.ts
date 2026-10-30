import { UpdateSponsorshipRequest } from "@verbatim/contract";
import { DEFAULT_SPONSOR_MONTHLY_MINUTES } from "@verbatim/core";
import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import { user } from "./auth-schema";
import type { Conn } from "./open";
import { siteSettings, sponsoredUsage } from "./schema";
import { SITE_SETTINGS_ROW, saveSiteSettings } from "./settings";

/*
 * Lent keys (`Sponsorship` in the contract): who lends and how much is a site setting, read where
 * it applies, every time, so switching it takes effect at once in the API and the worker. What
 * each person has had transcribed on lent keys is `sponsored_usage`. Which key a slot actually
 * runs on is decided in `providers.ts` (`effectiveProviders`).
 */

export type SponsorshipSetting = {
  /** The admin whose keys are lent; null while nothing is lent. */
  sponsorId: string | null;
  /** Minutes of audio each person may have transcribed on lent keys in a calendar month. */
  monthlyMinutes: number;
};

/**
 * Who lends, and how much. A sponsor counts only while that account is still an enabled admin: one
 * who was demoted or disabled could no longer switch the lending of their own keys off.
 */
export function sponsorship(conn: Conn): SponsorshipSetting {
  const row = conn
    .select({
      sponsorId: siteSettings.sponsorUserId,
      monthlyMinutes: siteSettings.sponsorMonthlyMinutes,
      role: user.role,
      banned: user.banned,
    })
    .from(siteSettings)
    .leftJoin(user, eq(user.id, siteSettings.sponsorUserId))
    .where(eq(siteSettings.id, SITE_SETTINGS_ROW))
    .get();
  const lending = row?.role === "admin" && row.banned !== true;
  // A number the page would not offer (written by hand) reads as the default.
  const minutes = UpdateSponsorshipRequest.shape.monthlyMinutes.safeParse(row?.monthlyMinutes);
  return {
    sponsorId: lending ? (row.sponsorId ?? null) : null,
    monthlyMinutes: minutes.success ? minutes.data : DEFAULT_SPONSOR_MONTHLY_MINUTES,
  };
}

export function setSponsorship(conn: Conn, next: SponsorshipSetting, now = Date.now()): void {
  saveSiteSettings(
    conn,
    { sponsorUserId: next.sponsorId, sponsorMonthlyMinutes: next.monthlyMinutes },
    now,
  );
}

/** Seconds of audio a person has had transcribed on lent keys in `month` (`YYYY-MM`, UTC). */
export function sponsoredSeconds(conn: Conn, userId: string, month: string): number {
  const row = conn
    .select({ seconds: sponsoredUsage.seconds })
    .from(sponsoredUsage)
    .where(and(eq(sponsoredUsage.userId, userId), eq(sponsoredUsage.month, month)))
    .get();
  return row?.seconds ?? 0;
}

/** Counts a finished transcription on lent keys; call in the transaction that finishes its job. */
export function addSponsoredSeconds(
  conn: Conn,
  userId: string,
  month: string,
  seconds: number,
  now = Date.now(),
): void {
  const updatedAt = new Date(now);
  conn
    .insert(sponsoredUsage)
    .values({ userId, month, seconds, updatedAt })
    .onConflictDoUpdate({
      target: [sponsoredUsage.userId, sponsoredUsage.month],
      set: { seconds: sql`${sponsoredUsage.seconds} + ${seconds}`, updatedAt },
    })
    .run();
}

export type SponsoredUsageRow = { id: string; name: string; email: string; seconds: number };

/** Everyone who used lent keys in `month`, most first. */
export function sponsoredUsageIn(conn: Conn, month: string): SponsoredUsageRow[] {
  return conn
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      seconds: sponsoredUsage.seconds,
    })
    .from(sponsoredUsage)
    .innerJoin(user, eq(user.id, sponsoredUsage.userId))
    .where(and(eq(sponsoredUsage.month, month), gt(sponsoredUsage.seconds, 0)))
    .orderBy(desc(sponsoredUsage.seconds), asc(user.id))
    .all();
}
