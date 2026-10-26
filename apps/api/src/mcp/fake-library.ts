import type {
  Notes,
  Segment,
  SeriesOverview,
  TranscriptState,
  VideoDetail,
} from "@verbatim/contract";
import {
  countCategories,
  DomainError,
  type Library,
  type TokenAuth,
  type UploadLinks,
} from "@verbatim/core";
import type { Pipeline } from "./pipeline";

// Test double for the MCP tests (and a local Inspector run): an in-memory library per person,
// scoped the way the contract requires. Not used by the server itself; `listing.ts` uses it to
// list the tools without a database, for the deploy to compare releases by.

export type FakeVideo = {
  owner: string;
  detail: VideoDetail;
  segments: Segment[];
  notes: Notes | null;
  /**
   * Transcript states still to come: every `getVideo` moves the video on to the next one, the way
   * a worker would between two looks; the last one stays.
   */
  script?: TranscriptState[];
};

export function fakeVideo(
  owner: string,
  id: string,
  overrides: Partial<VideoDetail> = {},
  segments: Segment[] = [],
  notes: Notes | null = null,
): FakeVideo {
  return {
    owner,
    segments,
    notes,
    detail: {
      id,
      title: `视频 ${id}`,
      platform: "bilibili",
      sourceUrl: `https://www.bilibili.com/video/BV1${id.padEnd(9, "x")}`,
      durationMs: 600_000,
      coverUrl: null,
      createdAt: "2026-09-01T08:00:00.000Z",
      transcript: { state: "ready" },
      notes: notes
        ? { state: "ready", edited: notes.edited, stale: notes.stale }
        : { state: "unconfigured" },
      language: "zh",
      transcriptInfo: null,
      media: { available: false, expiresAt: null },
      transcribeAgain: true,
      notesDraft: null,
      notesThinking: null,
      ...overrides,
    },
  };
}

/** `count` segments of 5 seconds each; every tenth one leaves a pause so paragraphs vary. */
export function fakeSegments(
  count: number,
  text = (i: number) => `第 ${i} 句话的内容。`,
): Segment[] {
  const segments: Segment[] = [];
  let startMs = 0;
  for (let index = 0; index < count; index++) {
    segments.push({ index, startMs, endMs: startMs + 5_000, text: text(index) });
    startMs += index % 10 === 9 ? 12_000 : 5_000;
  }
  return segments;
}

/** A series' overview as the fake's `getSeries` gives it, by series id (none when absent). */
export function fakeLibrary(
  videos: FakeVideo[],
  seriesOverviews: ReadonlyMap<string, SeriesOverview> = new Map(),
): Library {
  const own = (userId: string, id: string) => {
    const video = videos.find((v) => v.detail.id === id && v.owner === userId);
    if (!video) throw new DomainError("not_found");
    return video;
  };
  const unsupported = async (): Promise<never> => {
    throw new DomainError("internal", "not in the fake");
  };
  return {
    async listVideos(userId, { cursor, limit }) {
      const mine = videos.filter((v) => v.owner === userId).map((v) => v.detail);
      const start = cursor ? Number(cursor) : 0;
      const items = mine.slice(start, start + limit);
      const next = start + limit < mine.length ? String(start + limit) : null;
      return { items, nextCursor: next, total: mine.length };
    },
    async libraryCategories(userId) {
      return countCategories(videos.filter((v) => v.owner === userId).map((v) => v.detail));
    },
    async getVideo(userId, id) {
      const video = own(userId, id);
      const transcript = video.script?.shift();
      if (transcript) video.detail = { ...video.detail, transcript };
      return video.detail;
    },
    async submit(userId, request) {
      if (request.kind !== "url") return unsupported();
      const existing = videos.find((v) => v.owner === userId && v.detail.sourceUrl === request.url);
      if (existing) return { video: existing.detail, reused: true };
      if (!request.url.includes("bilibili.com")) throw new DomainError("unsupported_source");
      const video = fakeVideo(userId, `new${videos.length}`, {
        sourceUrl: request.url,
        transcript: { state: "queued", position: 1 },
        notes: { state: "waiting" },
      });
      videos.push(video);
      return { video: video.detail, reused: false };
    },
    async listLibraryItems() {
      return unsupported();
    },
    async getSeries(userId, id) {
      const parts = videos
        .filter((v) => v.owner === userId && v.detail.series?.id === id)
        .map((v) => v.detail)
        .sort((a, b) => (a.series?.index ?? 0) - (b.series?.index ?? 0));
      const first = parts[0];
      if (!first?.series) throw new DomainError("not_found");
      const own = videos.filter((v) => v.owner === userId);
      return {
        series: {
          id,
          title: first.series.title,
          platform: first.platform,
          sourceUrl: null,
          partsTotal: first.series.total,
          parts: { inLibrary: parts.length, ready: parts.length, active: 0, failed: 0 },
          durationMs: null,
          coverUrl: null,
          createdAt: first.createdAt,
          updatedAt: first.createdAt,
        },
        overview: seriesOverviews.get(id) ?? {
          state: "none",
          markdown: null,
          stale: false,
          updatedAt: null,
          model: null,
          error: null,
        },
        parts: parts.map((video) => {
          const notes = own.find((v) => v.detail.id === video.id)?.notes ?? null;
          return {
            index: video.series?.index ?? 1,
            video,
            notes: notes
              ? {
                  markdown: notes.markdown,
                  revision: notes.revision,
                  edited: notes.edited,
                  stale: notes.stale,
                }
              : null,
          };
        }),
      };
    },
    regenerateSeriesOverview: unsupported,
    renameSeries: unsupported,
    importFromExtension: unsupported,
    bilibiliParts: unsupported,
    importBilibiliParts: unsupported,
    async lookup(userId, pageUrl) {
      return (
        videos.find((v) => v.owner === userId && v.detail.sourceUrl === pageUrl)?.detail ?? null
      );
    },
    rename: unsupported,
    remove: unsupported,
    retry: unsupported,
    async transcript(userId, id, { cursor, limit }) {
      const { segments } = own(userId, id);
      const start = cursor ? Number(cursor) : 0;
      const page = segments.slice(start, start + limit);
      const next = start + limit < segments.length ? String(start + limit) : null;
      return { segments: page, totalSegments: segments.length, nextCursor: next };
    },
    async notes(userId, id) {
      const { notes } = own(userId, id);
      if (!notes) throw new DomainError("not_found");
      return notes;
    },
    editNotes: unsupported,
    regenerateNotes: unsupported,
    async search(userId, { q, limit }) {
      const hits = videos
        .filter((v) => v.owner === userId)
        .flatMap((v) =>
          [
            ...(v.detail.title.includes(q)
              ? [{ match: "title" as const, startMs: null, snippet: v.detail.title }]
              : []),
            ...v.segments
              .filter((s) => s.text.includes(q))
              .map((s) => ({ match: "transcript" as const, startMs: s.startMs, snippet: s.text })),
          ].map((hit) => ({
            ...hit,
            videoId: v.detail.id,
            title: v.detail.title,
            platform: v.detail.platform,
            sourceUrl: v.detail.sourceUrl,
            coverUrl: v.detail.coverUrl,
          })),
        );
      return { hits: hits.slice(0, limit) };
    },
  };
}

export function fakeTokens(tokens: Record<string, string>): TokenAuth {
  return {
    async userForToken(kind, token) {
      return kind === "mcp" ? (tokens[token] ?? null) : null;
    },
  };
}

/**
 * A pipeline where everything is as it should be and nothing is known yet: a worker is there, the
 * job has only just started, and no transcription has finished before. Tests override the parts
 * they are about.
 */
export function fakePipeline(overrides: Partial<Pipeline> = {}): Pipeline {
  return {
    workerAlive: () => true,
    jobClock: () => ({ queuedMs: 0, runningMs: 0 }),
    requeuedMs: () => null,
    recentRuns: () => [],
    uploadingMs: () => null,
    textSoFar: () => [],
    ...overrides,
  };
}

/** For tests without upload links: no link exists and none can be made. */
export const noUploadLinks: UploadLinks = {
  async create() {
    throw new Error("upload links are not part of this test");
  },
  async status() {
    throw new DomainError("not_found");
  },
};
