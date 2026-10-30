import { MediaRetentionDays } from "@verbatim/contract";
import { eq } from "drizzle-orm";
import type { Conn } from "./open";
import { siteSettings } from "./schema";

/*
 * Site-wide settings an admin chooses on the admin page. Read where they apply, every time (the
 * API per request, the worker per job and per cleanup), so a change takes effect at once in both
 * processes without a restart.
 */

export const DAY_MS = 86_400_000;

/** Until an admin chooses: audio is kept 30 days after it was transcribed. */
export const DEFAULT_MEDIA_RETENTION_DAYS = 30 satisfies MediaRetentionDays;

/** The one row of `site_settings`. */
export const SITE_SETTINGS_ROW = 1;

/**
 * Writes some of the site's settings and leaves the others as they are. The first write makes the
 * row, and there the retention has to be spelled out: an empty one would mean "for good".
 */
export function saveSiteSettings(
  conn: Conn,
  change: Partial<Omit<typeof siteSettings.$inferInsert, "id" | "updatedAt">>,
  now = Date.now(),
): void {
  const set = { ...change, updatedAt: new Date(now) };
  conn
    .insert(siteSettings)
    .values({ id: SITE_SETTINGS_ROW, mediaRetentionDays: DEFAULT_MEDIA_RETENTION_DAYS, ...set })
    .onConflictDoUpdate({ target: siteSettings.id, set })
    .run();
}

/** How many days audio is kept after transcription; null keeps it for good. */
export function mediaRetentionDays(conn: Conn): MediaRetentionDays {
  const row = conn.select().from(siteSettings).where(eq(siteSettings.id, SITE_SETTINGS_ROW)).get();
  if (!row) return DEFAULT_MEDIA_RETENTION_DAYS;
  // A value no choice offers (written by hand) reads as the default rather than breaking pages.
  const days = MediaRetentionDays.safeParse(row.mediaRetentionDays);
  return days.success ? days.data : DEFAULT_MEDIA_RETENTION_DAYS;
}

/** A retention in days as milliseconds; null stays null (for good). */
export const retentionMs = (days: number | null): number | null =>
  days === null ? null : days * DAY_MS;

/** The retention in force, in milliseconds; null keeps audio for good. */
export function mediaRetentionMs(conn: Conn): number | null {
  return retentionMs(mediaRetentionDays(conn));
}

export function setMediaRetentionDays(
  conn: Conn,
  days: MediaRetentionDays,
  now = Date.now(),
): void {
  saveSiteSettings(conn, { mediaRetentionDays: days }, now);
}
