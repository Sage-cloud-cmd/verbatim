// Query keys and options shared across pages, so invalidation stays consistent.

import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import type { VideoDetail, VideoPage, VideoSummary } from "@verbatim/contract";
import { isInProgress } from "../lib/format";
import { api } from "./client";
import { isApiError } from "./errors";

export const POLL_MS = 3_000;
/** While notes are being written the page shows the draft, so it follows more closely. */
export const DRAFT_POLL_MS = 1_000;
export const PAGE_SIZE = 20;

export const keys = {
  me: ["me"] as const,
  limits: ["limits"] as const,
  videos: ["videos"] as const,
  video: (id: string) => ["video", id] as const,
  transcript: (id: string, revision: number) => ["transcript", id, revision] as const,
  notes: (id: string) => ["notes", id] as const,
  search: (q: string) => ["search", q] as const,
  providers: ["providers"] as const,
  tokens: ["tokens"] as const,
  users: ["users"] as const,
};

export const meQuery = queryOptions({
  queryKey: keys.me,
  queryFn: ({ signal }) => api("me", {}, { signal }),
  staleTime: 5 * 60_000,
});

export const limitsQuery = queryOptions({
  queryKey: keys.limits,
  queryFn: ({ signal }) => api("limits", {}, { signal }),
  staleTime: 30 * 60_000,
});

export const videosQuery = infiniteQueryOptions({
  queryKey: keys.videos,
  queryFn: ({ pageParam, signal }) =>
    api("listVideos", { query: { cursor: pageParam, limit: PAGE_SIZE } }, { signal }),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (last) => last.nextCursor ?? undefined,
  // Poll while anything in the list is queued or running; stop once all have settled.
  refetchInterval: (query) =>
    query.state.data?.pages.some((p) => p.items.some(isInProgress)) ? POLL_MS : false,
});

export const videoQuery = (id: string) =>
  queryOptions({
    queryKey: keys.video(id),
    queryFn: ({ signal }) => api("getVideo", { params: { id } }, { signal }),
    refetchInterval: (query) => {
      const video = query.state.data;
      if (!video || !isInProgress(video)) return false;
      return video.notes.state === "generating" ? DRAFT_POLL_MS : POLL_MS;
    },
  });

/** The whole transcript, following cursors page by page. Keyed by revision so a re-run refetches. */
export const transcriptQuery = (id: string, revision: number) =>
  queryOptions({
    queryKey: keys.transcript(id, revision),
    queryFn: async ({ signal }) => {
      const first = await api(
        "getTranscript",
        { params: { id }, query: { limit: 1000 } },
        { signal },
      );
      const segments = [...first.segments];
      let cursor = first.nextCursor;
      while (cursor) {
        const page = await api(
          "getTranscript",
          { params: { id }, query: { limit: 1000, cursor } },
          { signal },
        );
        segments.push(...page.segments);
        cursor = page.nextCursor;
      }
      return segments;
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

/** Notes, or null while none exist yet (the server answers `not_found`). */
export const notesQuery = (id: string) =>
  queryOptions({
    queryKey: keys.notes(id),
    queryFn: async ({ signal }) => {
      try {
        return await api("getNotes", { params: { id } }, { signal });
      } catch (error) {
        if (isApiError(error, "not_found")) return null;
        throw error;
      }
    },
  });

export const providersQuery = queryOptions({
  queryKey: keys.providers,
  queryFn: ({ signal }) => api("getProviders", {}, { signal }),
});

export const tokensQuery = queryOptions({
  queryKey: keys.tokens,
  queryFn: ({ signal }) => api("listTokens", {}, { signal }),
});

export const usersQuery = queryOptions({
  queryKey: keys.users,
  queryFn: ({ signal }) => api("listUsers", {}, { signal }),
});

/** After a mutation returns a fresh summary, fold it into the cached detail and list. */
export function applySummary(client: QueryClient, summary: VideoSummary) {
  client.setQueryData<VideoDetail>(keys.video(summary.id), (old) =>
    old ? { ...old, ...summary } : old,
  );
  client.setQueryData<InfiniteData<VideoPage>>(keys.videos, (old) =>
    old
      ? {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            items: page.items.map((v) => (v.id === summary.id ? summary : v)),
          })),
        }
      : old,
  );
  void client.invalidateQueries({ queryKey: keys.videos });
  void client.invalidateQueries({ queryKey: keys.video(summary.id) });
}
