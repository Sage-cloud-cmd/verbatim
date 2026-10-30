// Query keys and options shared across pages, so invalidation stays consistent.

import {
  type InfiniteData,
  infiniteQueryOptions,
  keepPreviousData,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import type {
  LibraryCategory,
  LibrarySort,
  VideoDetail,
  VideoPage,
  VideoSummary,
} from "@verbatim/contract";
import { isInProgress } from "../lib/format";
import { api } from "./client";
import { isApiError } from "./errors";

export const POLL_MS = 3_000;
/** While notes are being written the page shows the draft, so it follows more closely. */
export const DRAFT_POLL_MS = 1_000;
export const PAGE_SIZE = 24;

export const keys = {
  me: ["me"] as const,
  limits: ["limits"] as const,
  /** What the person's videos take on the server. */
  myStorage: ["storage"] as const,
  /** Every list of videos and the category counts: what a change to any video invalidates. */
  videos: ["videos"] as const,
  videoLists: ["videos", "list"] as const,
  videoList: (category: LibraryCategory | undefined, sort: LibrarySort) =>
    ["videos", "list", { category: category ?? null, sort }] as const,
  categories: ["videos", "categories"] as const,
  video: (id: string) => ["video", id] as const,
  transcript: (id: string, revision: number) => ["transcript", id, revision] as const,
  notes: (id: string) => ["notes", id] as const,
  search: (q: string) => ["search", q] as const,
  providers: ["providers"] as const,
  tokens: ["tokens"] as const,
  users: ["users"] as const,
  /** Whether this server feeds a DeepTutor, and the person's own account there. */
  deeptutor: ["deeptutor"] as const,
  /** The admin page's DeepTutor card: the connection, lendable models, ready accounts. */
  adminDeeptutor: ["admin", "deeptutor"] as const,
  /** The admin page's invitations, with who joined through each. */
  invites: ["admin", "invites"] as const,
  /** The admin page's storage and backups card. */
  system: ["admin", "system"] as const,
  /** The admin page's lent keys: who lends, the allowance, this month's usage. */
  sponsorship: ["admin", "sponsorship"] as const,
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

export const myStorageQuery = queryOptions({
  queryKey: keys.myStorage,
  queryFn: ({ signal }) => api("myStorage", {}, { signal }),
});

export const systemQuery = queryOptions({
  queryKey: keys.system,
  queryFn: ({ signal }) => api("systemStatus", {}, { signal }),
  staleTime: 60_000,
});

export const sponsorshipQuery = queryOptions({
  queryKey: keys.sponsorship,
  queryFn: ({ signal }) => api("getSponsorship", {}, { signal }),
});

/**
 * After audio was deleted or the retention changed: the storage figures, how long audio stays,
 * and every video's player and 「重新转录」 may differ now.
 */
export function afterAudioChange(client: QueryClient) {
  for (const queryKey of [keys.myStorage, keys.system, keys.limits, ["video"]]) {
    void client.invalidateQueries({ queryKey });
  }
}

/** A page of a list, marked with the order it is in (shown while the next order loads). */
export type ListPage = VideoPage & { sort: LibrarySort };

export const videosQuery = (category: LibraryCategory | undefined, sort: LibrarySort) =>
  infiniteQueryOptions({
    queryKey: keys.videoList(category, sort),
    queryFn: async ({ pageParam, signal }): Promise<ListPage> => ({
      ...(await api(
        "listVideos",
        { query: { cursor: pageParam, limit: PAGE_SIZE, category, sort } },
        { signal },
      )),
      sort,
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Picking another category or order keeps the current list up, dimmed, until the new one is in.
    placeholderData: keepPreviousData,
    // Poll while anything in the list is queued or running; stop once all have settled.
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) => p.items.some(isInProgress)) ? POLL_MS : false,
  });

/** How many videos each category holds; polled while anything in the library is running. */
export const categoriesQuery = queryOptions({
  queryKey: keys.categories,
  queryFn: ({ signal }) => api("libraryCategories", {}, { signal }),
  refetchInterval: (query) => ((query.state.data?.active ?? 0) > 0 ? POLL_MS : false),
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

/** Asked on every page (the top bar's 「DeepTutor」 depends on it), so it is kept for a while. */
export const deeptutorQuery = queryOptions({
  queryKey: keys.deeptutor,
  queryFn: ({ signal }) => api("deeptutorStatus", {}, { signal }),
  staleTime: 5 * 60_000,
});

export const adminDeeptutorQuery = queryOptions({
  queryKey: keys.adminDeeptutor,
  queryFn: ({ signal }) => api("adminDeepTutor", {}, { signal }),
});

export const invitesQuery = queryOptions({
  queryKey: keys.invites,
  queryFn: ({ signal }) => api("listInvites", {}, { signal }),
});

/** After a mutation returns a fresh summary, fold it into the cached detail and lists. */
export function applySummary(client: QueryClient, summary: VideoSummary) {
  client.setQueryData<VideoDetail>(keys.video(summary.id), (old) =>
    old ? { ...old, ...summary } : old,
  );
  client.setQueriesData<InfiniteData<ListPage>>({ queryKey: keys.videoLists }, (old) =>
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
