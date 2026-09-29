import { finishSegments, type RawCue } from "./segments";

// Bilibili API results come from the page and are untrusted: keep only bounded, typed fields.

export type SubtitleTrack = { lan: string; subtitle_url: string; ai_type?: number };

export function resolveCid(pages: unknown, p: number): number | null {
  if (
    !Array.isArray(pages) ||
    pages.length > 10_000 ||
    !Number.isSafeInteger(p) ||
    p < 1 ||
    p > pages.length
  ) {
    return null;
  }
  const cid = (pages[p - 1] as { cid?: unknown } | undefined)?.cid;
  return Number.isSafeInteger(cid) && (cid as number) > 0 ? (cid as number) : null;
}

/** Subtitle files live on Bilibili's own hosts; anything else is refused. */
export function subtitleUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 12_000) return null;
  try {
    const url = new URL(value.startsWith("//") ? `https:${value}` : value);
    const trusted = ["hdslb.com", "bilibili.com"].some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
    );
    if (url.protocol !== "https:" || url.username || url.password || url.port || !trusted)
      return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * The track to read: Chinese human subtitles first, then Bilibili's AI subtitles (`ai-*`), then any
 * other human track. AI translations (`ai_type` 1) are skipped.
 */
export function chooseSubtitleTrack(subtitles: unknown): SubtitleTrack | null {
  if (!Array.isArray(subtitles) || subtitles.length > 100) return null;
  let chosen: SubtitleTrack | null = null;
  let best = Number.POSITIVE_INFINITY;
  for (const track of subtitles) {
    if (!track || typeof track !== "object" || Array.isArray(track)) continue;
    const { lan, ai_type: aiType } = track as { lan?: unknown; ai_type?: unknown };
    if (typeof lan !== "string" || !lan || lan.length > 32 || !subtitleUrl(track.subtitle_url))
      continue;
    if (aiType !== undefined && aiType !== 0 && aiType !== 1) continue;
    if (aiType === 1) continue;
    const ai = lan.startsWith("ai-");
    if (ai && aiType !== 0) continue;
    const rank = lan.startsWith("zh") ? 0 : ai ? 1 : 2;
    if (rank < best) {
      chosen = track as SubtitleTrack;
      best = rank;
    }
  }
  return chosen;
}

/** `ai-zh` → `zh`: the language of the text, whoever wrote it. */
export function subtitleLanguage(track: SubtitleTrack): string | null {
  const code = track.lan.replace(/^ai-/, "");
  return code.length >= 2 && code.length <= 20 ? code : null;
}

/** A subtitle file's `body` (`from` / `to` in seconds) → contract segments. */
export function bilibiliBodyToSegments(body: unknown) {
  if (!Array.isArray(body) || body.length > 50_000) return [];
  const cues: RawCue[] = [];
  let total = 0;
  for (const row of body) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const { from, to, content } = row as { from?: unknown; to?: unknown; content?: unknown };
    if (typeof content !== "string" || content.length > 5_000) continue;
    if (
      typeof from !== "number" ||
      typeof to !== "number" ||
      !Number.isFinite(from) ||
      !Number.isFinite(to)
    ) {
      continue;
    }
    if (from < 0 || to < 0 || from > 172_800 || to > 172_800) continue;
    const text = content.replace(/\\n/g, " ");
    total += text.length;
    if (total > 4_000_000) return [];
    cues.push({ startMs: from * 1000, endMs: to * 1000, text });
  }
  return finishSegments(cues);
}
