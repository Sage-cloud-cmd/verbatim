// Query keys and options shared across pages, so invalidation stays consistent.

import {
  type InfiniteData,
  infiniteQueryOptions,
  keepPreviousData,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import {
  type LibraryCategory,
  type LibraryItemsPage,
  type LibrarySort,
  type Me,
  routes,
  type Segment,
  type SeriesDetail,
  type SeriesSummary,
  type TextSoFar,
  type VideoDetail,
  type VideoSummary,
} from "@verbatim/contract";
import { isInProgress } from "../lib/format";
import { ApiError, api, routeUrl } from "./client";
import { hasEarly } from "./early";
import { isApiError } from "./errors";
import { seriesOf, videosOf } from "./items";
import {
  keepProgress,
  LIST_POLL_MS,
  openPollMs,
  seriesMoved,
  seriesPollMs,
  settledIds,
  summaryOf,
} from "./progress";
import { PAGE_SIZE, TRANSCRIPT_LIMIT } from "./sizes";

export { PAGE_SIZE };

export const keys = {
  me: ["me"] as const,
  limits: ["limits"] as const,
  health: ["health"] as const,
  /** What the person's videos take on the server. */
  myStorage: ["storage"] as const,
  /** Every list of videos and the category counts: what a change to any video invalidates. */
  videos: ["videos"] as const,
  videoLists: ["videos", "list"] as const,
  videoList: (category: LibraryCategory | undefined, sort: LibrarySort) =>
    ["videos", "list", { category: category ?? null, sort }] as const,
  categories: ["videos", "categories"] as const,
  /** Every series' page: what a change to any of its parts may change. */
  allSeries: ["series"] as const,
  series: (id: string) => ["series", id] as const,
  /** The videos being worked on, as last asked (not a list the page shows: see `followActive`). */
  activeVideos: ["active-videos"] as const,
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

/**
 * Who has just signed in, from the user in the answer to signing in (Better Auth's, which carries
 * the admin plugin's `role`), as `me` would answer: by the server's own rule (apps/api `roleOf`),
 * an admin's role says so and anything else is a member. Null when the answer does not say enough
 * to tell; then the page asks `me` instead.
 */
export function meFromSignIn(user: { id: string; email: string; name: string }): Me | null {
  const { role } = user as { role?: unknown };
  if (typeof role !== "string") return null;
  const me = routes.me.response.safeParse({
    id: user.id,
    email: user.email,
    name: user.name,
    role: role === "admin" ? "admin" : "member",
  });
  return me.success ? me.data : null;
}

/**
 * Nobody is signed in any more (signed out, or the session has ended): everything held goes, and
 * "nobody" is left as the answer `whoIsSignedIn` remembers, so the login page opens at once
 * instead of after asking the server what is already known.
 */
export function forgetWhoIsSignedIn(client: QueryClient): void {
  client.clear();
  client
    .getQueryCache()
    .build(client, { queryKey: keys.me })
    .setState({
      status: "error",
      error: new ApiError("unauthorized", "未登录", 401),
      errorUpdatedAt: Date.now(),
    });
}

export const limitsQuery = queryOptions({
  queryKey: keys.limits,
  queryFn: ({ signal }) => api("limits", {}, { signal }),
  staleTime: 30 * 60_000,
});

/**
 * Whether the server's worker is running. Asked only while the page shows work waiting or under
 * way (the caller enables it), every quarter of a minute.
 */
export const healthQuery = queryOptions({
  queryKey: keys.health,
  queryFn: ({ signal }) => api("health", {}, { signal }),
  refetchInterval: 15_000,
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

/**
 * A page of a list, marked with the order it is in (shown while the next order loads). Its items
 * are videos on their own and series standing for their parts (`listLibraryItems`).
 */
export type ListPage = LibraryItemsPage & { sort: LibrarySort };

export const videosQuery = (category: LibraryCategory | undefined, sort: LibrarySort) =>
  infiniteQueryOptions({
    queryKey: keys.videoList(category, sort),
    queryFn: async ({ pageParam, signal }): Promise<ListPage> => ({
      ...(await api(
        "listLibraryItems",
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
    // Not fetched again on a timer: while videos are worked on, `activeVideosQuery` follows them.
  });

/**
 * How many videos each category holds. Refreshed when the page changes something and when a video
 * finishes, not on a timer.
 */
export const categoriesQuery = queryOptions({
  queryKey: keys.categories,
  queryFn: ({ signal }) => api("libraryCategories", {}, { signal }),
  gcTime: Number.POSITIVE_INFINITY,
});

/**
 * One video in full. Asked again every second while it is worked on (see `openPollMs`). Every
 * answer is also folded into the lists, so a card never lags behind its own page; when the
 * answer shows the work has ended, the lists and counts are refreshed once.
 */
export const videoQuery = (id: string) =>
  queryOptions({
    queryKey: keys.video(id),
    queryFn: async ({ client, signal }) => {
      const video = await api("getVideo", { params: { id } }, { signal });
      const before = client.getQueryData<VideoDetail>(keys.video(id)) ?? cachedSummary(client, id);
      patchLists(client, summaryOf(video));
      if (before && isInProgress(before) && !isInProgress(video))
        void client.invalidateQueries({ queryKey: keys.videos });
      return video;
    },
    refetchInterval: (query) => openPollMs(query.state.data),
  });

/** Every video the held lists show on its own card, once each. */
function listedVideos(client: QueryClient): Map<string, VideoSummary> {
  const listed = new Map<string, VideoSummary>();
  for (const [, data] of client.getQueriesData<InfiniteData<ListPage>>({
    queryKey: keys.videoLists,
  })) {
    for (const page of data?.pages ?? []) for (const v of videosOf(page.items)) listed.set(v.id, v);
  }
  return listed;
}

/** Every series the held lists show as one card, once each. */
function listedSeries(client: QueryClient): SeriesSummary[] {
  const listed = new Map<string, SeriesSummary>();
  for (const [, data] of client.getQueriesData<InfiniteData<ListPage>>({
    queryKey: keys.videoLists,
  })) {
    for (const page of data?.pages ?? []) for (const s of seriesOf(page.items)) listed.set(s.id, s);
  }
  return [...listed.values()];
}

/** A video as a loaded list has it, or as the page of a series it is part of has it. */
export function cachedSummary(client: QueryClient, id: string): VideoSummary | undefined {
  for (const [, data] of client.getQueriesData<InfiniteData<ListPage>>({
    queryKey: keys.videoLists,
  })) {
    for (const page of data?.pages ?? []) {
      const found = videosOf(page.items).find((v) => v.id === id);
      if (found) return found;
    }
  }
  for (const [, data] of client.getQueriesData<SeriesDetail>({ queryKey: keys.allSeries })) {
    const found = data?.parts.find((part) => part.video.id === id);
    if (found) return found.video;
  }
  return undefined;
}

/** A video as the page holds it: its own page's answer, else what a loaded list says. */
export const heldVideo = (client: QueryClient, id: string): VideoSummary | undefined =>
  client.getQueryData<VideoDetail>(keys.video(id)) ?? cachedSummary(client, id);

/** Puts a fresh summary in place of the old one wherever a held list shows the video. */
function patchLists(client: QueryClient, summary: VideoSummary) {
  client.setQueriesData<InfiniteData<ListPage>>({ queryKey: keys.videoLists }, (old) =>
    old
      ? {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            items: page.items.map((item) =>
              item.kind === "video" && item.video.id === summary.id
                ? { kind: "video", video: summary }
                : item,
            ),
          })),
        }
      : old,
  );
}

/**
 * What the server answered when asked which videos are being worked on, folded into what the
 * page holds: each one's state and progress (never less than already shown), and, when a video
 * the page shows as under way is no longer among them, one refresh of the lists and counts, and
 * of that video.
 */
export function followActive(
  client: QueryClient,
  active: readonly VideoSummary[],
  {
    before,
    complete = true,
  }: { before?: readonly VideoSummary[] | undefined; complete?: boolean } = {},
): void {
  const shown = listedVideos(client);
  // A series card counts its parts under way: when one of them settles, or a new one starts,
  // the lists are asked again for its counts.
  if (seriesMoved(listedSeries(client), before, active, complete))
    void client.invalidateQueries({ queryKey: keys.videos });
  for (const video of active) {
    const now = keepProgress(shown.get(video.id), video);
    client.setQueryData<VideoDetail>(keys.video(video.id), (old) =>
      old ? { ...old, ...keepProgress(old, video) } : old,
    );
    patchLists(client, now);
  }
  const done = settledIds([...shown.values()], active);
  if (done.length === 0) return;
  void client.invalidateQueries({ queryKey: keys.videos });
  for (const id of done) void client.invalidateQueries({ queryKey: keys.video(id) });
}

/**
 * The videos being worked on, asked for in one request and folded into the lists (see
 * `followActive`). A list runs it while it shows a video under way.
 */
export const activeVideosQuery = queryOptions({
  queryKey: keys.activeVideos,
  queryFn: async ({ client, signal }) => {
    const limit = 100;
    const before = client.getQueryData<VideoSummary[]>(keys.activeVideos);
    const { items, nextCursor } = await api(
      "listVideos",
      { query: { limit, category: "active", sort: "newest" } },
      { signal },
    );
    followActive(client, items, { before, complete: nextCursor === null });
    return items;
  },
  refetchInterval: LIST_POLL_MS,
  staleTime: 0,
  gcTime: 0,
});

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
 *
 * A video page opened from its address (a link from DeepTutor, a reload) asked for the whole
 * transcript before anything knew which revision it is (./earlyScript.ts). That answer is the
 * server's latest: when it is the revision the page knows of, or a newer one, it is the one read,
 * instead of downloading the same text a second time.
 */
export const transcriptQuery = (id: string) =>
  queryOptions({
    queryKey: keys.transcript(id),
    queryFn: async ({ client, signal }): Promise<TranscriptData> => {
      const revision = heldRevision(client, id) ?? undefined;
      const early = routeUrl("getTranscript", {
        params: { id },
        query: { limit: TRANSCRIPT_LIMIT },
      });
      if (revision !== undefined && hasEarly(early)) {
        const latest = await readTranscript(id, undefined, signal).catch(() => null);
        if (latest && (latest.revision ?? 0) >= revision) return latest;
      }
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

/** How often a video being transcribed is asked what more has been recognised. */
const TEXT_SO_FAR_POLL_MS = 2_000;

/**
 * What a video being transcribed has had recognised so far, read on from where the page stands:
 * each request asks only for what is new, and `fold` adds the answer to what is held (the rules
 * are the caller's: see `foldTextSoFar`). Asked again every two seconds while the page is visible.
 *
 * It is the state of one stretch of transcribing and of nothing else: `stretch` keeps one
 * stretch's text from showing under the next, and nothing is kept once the page lets go of it.
 * It must never be saved across page loads.
 */
export const textSoFarQuery = <Held extends { next: number }>(
  id: string,
  stretch: number,
  fold: (held: Held | undefined, answer: TextSoFar) => Held,
) =>
  queryOptions({
    queryKey: ["text-so-far", id, stretch] as const,
    queryFn: async ({ client, queryKey, signal }): Promise<Held> => {
      const held = client.getQueryData<Held>(queryKey);
      const answer = await api(
        "getTextSoFar",
        { params: { id }, query: { after: held?.next ?? 0 } },
        { signal },
      );
      return fold(held, answer);
    },
    refetchInterval: TEXT_SO_FAR_POLL_MS,
    staleTime: 0,
    gcTime: 0,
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
 * Starts what the library reads (the list in this category and order, the counts, the limits),
 * unless it is held already. Run when the page is opened or about to be: right after signing
 * in, while the welcome is still showing, so the library is there when it ends.
 */
export function loadLibrary(
  client: QueryClient,
  category: LibraryCategory | undefined,
  sort: LibrarySort,
): void {
  const list = videosQuery(category, sort);
  if (!client.getQueryData(list.queryKey)) void client.prefetchInfiniteQuery(list);
  if (!client.getQueryData(keys.categories)) void client.prefetchQuery(categoriesQuery);
  if (!client.getQueryData(keys.limits)) void client.prefetchQuery(limitsQuery);
}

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

/**
 * How many videos fetched ahead may be on their way at once. Every request is a round trip on a
 * slow line; a pointer drawn across the grid must not fill it with cards that were only passed.
 */
const AHEAD_SLOTS = 2;
/** For each page's client: the videos fetched ahead, the one pointed at last at the end. */
const aheadOf = new WeakMap<QueryClient, string[]>();

/**
 * A video's page is about to be opened (the pointer has rested on its card, the card has the
 * keyboard focus, a finger is down on it): what it reads is fetched now (see `loadVideoPage`), so
 * the click finds it there. The two pointed at last go on; what is still on its way for an
 * earlier one gives way, unless that video's page is open and reading it.
 */
export function fetchVideoAhead(client: QueryClient, id: string): void {
  const ahead = [...(aheadOf.get(client) ?? []).filter((other) => other !== id), id];
  while (ahead.length > AHEAD_SLOTS) {
    const passed = ahead.shift() ?? "";
    for (const queryKey of [keys.video(passed), keys.notes(passed), keys.transcript(passed)]) {
      const query = client.getQueryCache().find({ queryKey, exact: true });
      if (query?.state.fetchStatus === "fetching" && query.getObserversCount() === 0)
        void client.cancelQueries({ queryKey, exact: true });
    }
  }
  aheadOf.set(client, ahead);
  loadVideoPage(client, id, false);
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
  patchLists(client, summary);
  void client.invalidateQueries({ queryKey: keys.videos });
  void client.invalidateQueries({ queryKey: keys.video(summary.id) });
  if (summary.series) void client.invalidateQueries({ queryKey: keys.series(summary.series.id) });
}

/**
 * After a series was renamed: its new name wherever the page holds it, at once — its page, its
 * card in the lists, and the trail on its parts' pages (and their cards under 处理中 and 失败).
 * Search results ask again.
 */
export function applySeriesSummary(client: QueryClient, summary: SeriesSummary) {
  const named = <V extends Pick<VideoSummary, "series">>(video: V): V =>
    video.series?.id === summary.id
      ? { ...video, series: { ...video.series, title: summary.title } }
      : video;
  client.setQueryData<SeriesDetail>(keys.series(summary.id), (old) =>
    old
      ? {
          ...old,
          series: { ...old.series, ...summary },
          parts: old.parts.map((part) => ({ ...part, video: named(part.video) })),
        }
      : old,
  );
  client.setQueriesData<InfiniteData<ListPage>>({ queryKey: keys.videoLists }, (old) =>
    old
      ? {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            items: page.items.map((item) =>
              item.kind === "series"
                ? item.series.id === summary.id
                  ? { kind: "series", series: summary }
                  : item
                : { kind: "video", video: named(item.video) },
            ),
          })),
        }
      : old,
  );
  client.setQueriesData<VideoDetail>({ queryKey: ["video"] }, (old) => (old ? named(old) : old));
  void client.invalidateQueries({ queryKey: ["search"] });
}

/**
 * A series with its parts and their notes. Asked again while a part is worked on or its overview
 * is being written (see `seriesPollMs`). Its parts are folded into what the page holds of them,
 * like a video's own page; when one of them has finished, the lists and counts are refreshed.
 */
export const seriesQuery = (id: string) =>
  queryOptions({
    queryKey: keys.series(id),
    queryFn: async ({ client, signal }) => {
      const detail = await api("getSeries", { params: { id } }, { signal });
      const before = client.getQueryData<SeriesDetail>(keys.series(id));
      for (const { video } of detail.parts) {
        client.setQueryData<VideoDetail>(keys.video(video.id), (old) =>
          old ? { ...old, ...keepProgress(old, video) } : old,
        );
        patchLists(client, video);
      }
      const still = detail.parts.map((part) => part.video).filter(isInProgress);
      if (
        before &&
        settledIds(
          before.parts.map((part) => part.video),
          still,
        ).length > 0
      )
        void client.invalidateQueries({ queryKey: keys.videos });
      return detail;
    },
    refetchInterval: (query) => seriesPollMs(query.state.data),
  });
