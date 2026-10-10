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
  Me,
  Segment,
  VideoDetail,
  VideoPage,
  VideoSummary,
} from "@verbatim/contract";
import { isInProgress } from "../lib/format";
import { api } from "./client";
import { isApiError } from "./errors";
import { PAGE_SIZE, TRANSCRIPT_LIMIT } from "./sizes";

export const POLL_MS = 3_000;
/** While notes are being written the page shows the draft, so it follows more closely. */
export const DRAFT_POLL_MS = 1_000;
export { PAGE_SIZE };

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
  transcript: (id: string) => ["transcript", id] as const,
  notes: (id: string) => ["notes", id] as const,
  search: (q: string) => ["search", q] as const,
  providers: ["providers"] as const,
  tokens: ["tokens"] as const,
  users: ["users"] as const,
  /** The admin page's storage and backups card. */
  system: ["admin", "system"] as const,
};

export const meQuery = queryOptions({
  queryKey: keys.me,
  queryFn: ({ signal }) => api("me", {}, { signal }),
  staleTime: 5 * 60_000,
});

/** How long "nobody is signed in" is taken as still true without asking again. */
const SIGNED_OUT_MS = 10_000;

/**
 * Who is signed in, or null when nobody is; anything else that goes wrong is thrown. Asked once:
 * the answer "nobody" is remembered for a moment, so being sent to the login page does not ask
 * a second time on arrival.
 */
export async function whoIsSignedIn(client: QueryClient): Promise<Me | null> {
  const state = client.getQueryState(keys.me);
  if (
    state?.status === "error" &&
    isApiError(state.error, "unauthorized") &&
    Date.now() - state.errorUpdatedAt < SIGNED_OUT_MS
  )
    return null;
  try {
    return await client.ensureQueryData(meQuery);
  } catch (error) {
    if (isApiError(error, "unauthorized")) return null;
    throw error;
  }
}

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
    // Held for the whole visit: coming back from a video, however long it was watched, finds
    // every loaded page still there (and the scroll position with it) while it refreshes.
    gcTime: Number.POSITIVE_INFINITY,
    // Poll while anything in the list is queued or running; stop once all have settled.
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) => p.items.some(isInProgress)) ? POLL_MS : false,
  });

/** How many videos each category holds; polled while anything in the library is running. */
export const categoriesQuery = queryOptions({
  queryKey: keys.categories,
  queryFn: ({ signal }) => api("libraryCategories", {}, { signal }),
  gcTime: Number.POSITIVE_INFINITY,
  refetchInterval: (query) => ((query.state.data?.active ?? 0) > 0 ? POLL_MS : false),
});

export const videoQuery = (id: string) =>
  queryOptions({
    queryKey: keys.video(id),
    queryFn: ({ signal }) => api("getVideo", { params: { id } }, { signal }),
    refetchInterval: (query) => {
      const video = query.state.data;
      if (!video) return false;
      if (isInProgress(video)) return video.notes.state === "generating" ? DRAFT_POLL_MS : POLL_MS;
      // The text is there; the same text with its speakers is still to come, as a new revision.
      return video.transcriptInfo?.speakersPending ? POLL_MS : false;
    },
  });

/** A video as a loaded list has it. */
export function cachedSummary(client: QueryClient, id: string): VideoSummary | undefined {
  for (const [, data] of client.getQueriesData<InfiniteData<ListPage>>({
    queryKey: keys.videoLists,
  })) {
    for (const page of data?.pages ?? []) {
      const found = page.items.find((v) => v.id === id);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Which revision of a video's transcript there is to read, from what the page already holds: the
 * video itself when it has been fetched, else what a list said about it. A number: that revision.
 * null: there is no transcript. undefined: not known (nothing held, or a list from a server that
 * does not say).
 */
export function knownTranscriptRevision(
  detail: Pick<VideoDetail, "transcriptInfo"> | undefined,
  summary: Pick<VideoSummary, "transcriptRevision"> | undefined,
): number | null | undefined {
  if (detail) return detail.transcriptInfo?.revision ?? null;
  return summary?.transcriptRevision;
}

/**
 * Whether to ask for a transcript, going by the same: yes when one is known to exist; no when
 * none does; and when it is not known, yes if nothing is held at all (asking is how the page
 * finds out) or the list says the transcript is finished.
 */
export function transcriptReadable(
  detail: Pick<VideoDetail, "transcriptInfo"> | undefined,
  summary: Pick<VideoSummary, "transcriptRevision" | "transcript"> | undefined,
): boolean {
  const revision = knownTranscriptRevision(detail, summary);
  if (revision !== undefined) return revision !== null;
  return !summary || summary.transcript.state === "ready";
}

const heldRevision = (client: QueryClient, id: string) =>
  knownTranscriptRevision(
    client.getQueryData<VideoDetail>(keys.video(id)),
    cachedSummary(client, id),
  );

/** A transcript as read: `revision` is null when the video has none (then there are no segments). */
export type TranscriptData = { revision: number | null; segments: Segment[] };

async function readTranscript(
  id: string,
  expectedRevision: number | undefined,
  signal: AbortSignal,
): Promise<TranscriptData> {
  const segments: Segment[] = [];
  let revision: number | null = expectedRevision ?? null;
  let cursor: string | undefined;
  // One request holds any transcript; a cursor is followed all the same.
  do {
    const page = await api(
      "getTranscript",
      { params: { id }, query: { limit: TRANSCRIPT_LIMIT, expectedRevision, cursor } },
      { signal },
    );
    segments.push(...page.segments);
    revision = page.revision ?? revision;
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { revision, segments };
}

/**
 * The whole transcript in one request. Asked for by revision whenever the page knows which one
 * there is (from the video, or from the list it was opened from), so the browser keeps the answer
 * and opening the video again reads it without the network; when the server has moved on from
 * that revision, or none is known, it is asked for whatever there is.
 */
export const transcriptQuery = (id: string) =>
  queryOptions({
    queryKey: keys.transcript(id),
    queryFn: async ({ client, signal }): Promise<TranscriptData> => {
      const revision = heldRevision(client, id) ?? undefined;
      try {
        return await readTranscript(id, revision, signal);
      } catch (error) {
        if (revision === undefined || !isApiError(error, "conflict")) throw error;
        return readTranscript(id, undefined, signal);
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 30 * 60_000,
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

/** Whether a video in this notes state has notes to read, or notes on their way. */
export const hasNotes = (video: Pick<VideoSummary, "notes">): boolean =>
  !["waiting", "unconfigured", "none"].includes(video.notes.state);

/**
 * Starts everything a video's page reads, all at once: the video, its notes and its transcript.
 * Run when the page is opened, and when a link to it is about to be followed (pointer resting on
 * it, finger down): then only what is known to exist is fetched, and the transcript only by
 * revision, so nothing is downloaded that the browser would not keep.
 */
export function loadVideoPage(client: QueryClient, id: string, opening: boolean): void {
  const detail = client.getQueryData<VideoDetail>(keys.video(id));
  const summary = cachedSummary(client, id);
  const known = detail ?? summary;
  void client.prefetchQuery(videoQuery(id));
  if (known ? hasNotes(known) : opening) void client.prefetchQuery(notesQuery(id));
  const byRevision = typeof knownTranscriptRevision(detail, summary) === "number";
  if (transcriptReadable(detail, summary) && (opening || byRevision))
    void client.prefetchQuery(transcriptQuery(id));
}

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
