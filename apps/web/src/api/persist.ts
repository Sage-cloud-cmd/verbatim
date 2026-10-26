// What the page last showed, kept in the browser so the next visit opens on it at once instead
// of on a spinner: who is signed in, the lists of the library looked at last (the very last one
// with the first few pages that were loaded, so a reload comes back to where the person had
// scrolled, near the top; the others their first page), the category counts, the limits, and the
// videos opened lately with their notes. It is put back before the first page is drawn, marked as
// out of date, and everything asks the server again straight away; the answers replace it in place.
//
// It belongs to one person. What is kept carries its owner's id, is written only by a tab the
// server has told who is signed in, and goes when that person signs out, when the server no
// longer knows the session, and when the server names somebody else. Nothing is kept that the
// page does not show anyway: no tokens, no provider settings, nothing of the admin pages.
// Transcripts are not kept here either: asked for by revision, the browser's own cache has them.

import type { InfiniteData, Query, QueryClient, QueryKey } from "@tanstack/react-query";
import { LibraryCategory, LibrarySort, type Me, routes } from "@verbatim/contract";
import { z } from "zod";
import { isApiError } from "./errors";
import { keys, type ListPage } from "./queries";

/** Goes up when what is kept changes shape in a way old code would misread. */
const VERSION = 1;
/** Sessions last a week: past that the server will not know this one, so nothing is opened on. */
const MAX_AGE_MS = 7 * 24 * 3_600_000;
const MAX_LISTS = 4;
const MAX_VIDEOS = 12;
/** For everything kept together, measured as JSON. */
const MAX_CHARS = 600_000;
/**
 * How many of the pages after the first are kept, of the list looked at last: three pages in all.
 * A list put back asks again for every page it holds, one after the other, when it is opened and
 * each time a video finishes or is added; each is a listing of the whole library on the server.
 */
const MAX_MORE_PAGES = 2;
/** Changes are written this long after the first of them, together. */
const WRITE_AFTER_MS = 1_000;

/** A video, or its notes. */
type KeptOfVideo = { kind: "video" | "notes"; at: number; id: string; data: unknown };
/**
 * `data`: the first page of the list in this category and order. `more`: the pages loaded after
 * it, in order (an older build reads `data` alone, as it always did). `viewed`: when the library
 * last showed it; absent when it never did (fetched ahead only), and in what older builds wrote.
 */
type KeptList = {
  kind: "list";
  at: number;
  category: string | null;
  sort: string;
  data: unknown;
  more?: unknown[];
  viewed?: number;
};
type Kept =
  | { kind: "me" | "limits" | "categories"; at: number; data: unknown }
  | KeptList
  | KeptOfVideo;

/** As it lies in the browser. `confirmedAt`: when the server last said `owner` is signed in. */
export type Snapshot = { v: number; owner: string; confirmedAt: number; queries: Kept[] };

/** Where the one snapshot lies (IndexedDB in the browser: ./persistStore.ts). */
export type Shelf = {
  read(): Promise<unknown>;
  /**
   * Reads what lies there and writes what `change` makes of it, as one step no other tab can
   * come between. `undefined` leaves it as it is; `null` takes it away.
   */
  update(change: (lying: unknown) => Snapshot | null | undefined): Promise<void>;
};

/**
 * A snapshot found fit to open on: whose it is, and what goes back into the page (a list with
 * when it was last looked at).
 */
export type Restorable = {
  owner: string;
  queries: { key: QueryKey; data: unknown; at: number; viewed?: number }[];
};

const [VIDEO] = keys.video("");
const [NOTES] = keys.notes("");
/** What is kept is also held in the page for the whole visit, so a later write still has it. */
const HELD: QueryKey[] = [keys.me, keys.limits, keys.videos, [VIDEO], [NOTES]];

/** A list's place in the library, as its query key carries it. */
const ListKey = z.object({ category: LibraryCategory.nullable(), sort: LibrarySort });

const isPresent = <T>(value: T | null | undefined): value is T => value != null;

/** One of the library's lists, in some category and order. */
const isList = ({ queryKey: [head, second, third] }: Query) =>
  head === keys.videoLists[0] && second === keys.videoLists[1] && third !== undefined;

/** When the library last showed each list (see `keepQueries`). */
type Viewed = (query: Query) => number | undefined;

/** The entry for one of the page's queries, or null when it is not one that is kept. */
function entryOf(query: Query, viewed: Viewed): Kept | null {
  const { data, dataUpdatedAt: at, status, error } = query.state;
  if (data === undefined) return null;
  // The server's last word was something else than this (gone, refused): not to be opened on.
  if (status === "error" && !isApiError(error, "network")) return null;
  const key = query.queryKey;
  const [head, second, third] = key;
  if (key.length === 1) {
    if (head === keys.me[0]) return { kind: "me", at, data };
    if (head === keys.limits[0]) return { kind: "limits", at, data };
  }
  if (key.length === 2) {
    if (head === keys.categories[0] && second === keys.categories[1]) {
      return { kind: "categories", at, data };
    }
    if (typeof second !== "string") return null;
    if (head === VIDEO) return { kind: "video", at, id: second, data };
    if (head === NOTES) return { kind: "notes", at, id: second, data };
  }
  if (key.length === 3 && isList(query)) {
    const where = ListKey.safeParse(third);
    const [first, ...more] = (data as Partial<InfiniteData<ListPage>>).pages ?? [];
    if (where.success && first)
      return { kind: "list", at, viewed: viewed(query), ...where.data, data: first, more };
  }
  return null;
}

const sizes = new WeakMap<object, number>();
/** How much a piece of data takes, as JSON. Remembered: unchanged data is the same object. */
function sizeOfData(data: unknown): number {
  if (typeof data !== "object" || data === null) return 8;
  let size = sizes.get(data);
  if (size === undefined) {
    size = JSON.stringify(data).length;
    sizes.set(data, size);
  }
  return size;
}

/** How much one entry takes, as JSON. */
function sizeOf(entry: Kept): number {
  const more = entry.kind === "list" ? (entry.more ?? []) : [];
  return more.reduce((sum: number, page) => sum + sizeOfData(page), sizeOfData(entry.data));
}

/** A list with the first `pages` of its later pages, in order. */
const withMore = (list: KeptList, pages: number): KeptList => ({
  ...list,
  more: (list.more ?? []).slice(0, pages),
});

/** Whether two picks hold the same data, page for page: then there is nothing new to write. */
function samePick(a: readonly Kept[], b: readonly Kept[]): boolean {
  const pagesOf = (e: Kept | undefined) => (e?.kind === "list" ? (e.more ?? []) : []);
  return (
    a.length === b.length &&
    a.every((entry, i) => {
      const other = b[i];
      const more = pagesOf(entry);
      const otherMore = pagesOf(other);
      return (
        entry.data === other?.data &&
        more.length === otherMore.length &&
        more.every((page, j) => page === otherMore[j])
      );
    })
  );
}

/**
 * What of the page's queries is kept, within the limits: the lists looked at last (the very last
 * one with the pages loaded after its first, the others with their first page; lists only fetched
 * ahead after those, newest first), the videos opened last (each with its notes), as many as fit.
 */
function pick(client: QueryClient, viewed: Viewed): Kept[] {
  const found = client
    .getQueryCache()
    .getAll()
    .map((query) => entryOf(query, viewed))
    .filter(isPresent);
  const newestFirst = (a: Kept, b: Kept) => b.at - a.at;
  // Not by when its data last changed: one video changing is written into every list at once.
  const lastViewed = (list: KeptList) => list.viewed ?? Number.NEGATIVE_INFINITY;
  const kept = found.filter(
    (e) => e.kind === "me" || e.kind === "limits" || e.kind === "categories",
  );
  const lists = found
    .filter((e): e is KeptList => e.kind === "list")
    .sort((a, b) => lastViewed(b) - lastViewed(a) || newestFirst(a, b))
    .slice(0, MAX_LISTS);
  kept.push(...lists.map((list, i) => withMore(list, i === 0 ? MAX_MORE_PAGES : 0)));
  let room = MAX_CHARS - kept.reduce((sum, entry) => sum + sizeOf(entry), 0);
  const ofVideos = found.filter((e): e is KeptOfVideo => e.kind === "video" || e.kind === "notes");
  const videos = ofVideos.filter((e) => e.kind === "video").sort(newestFirst);
  for (const video of videos.slice(0, MAX_VIDEOS)) {
    const notes = ofVideos.find((e) => e.kind === "notes" && e.id === video.id);
    const group = [video, notes].filter(isPresent);
    room -= group.reduce((sum, entry) => sum + sizeOf(entry), 0);
    if (room < 0) break;
    kept.push(...group);
  }
  return kept;
}

function parsed<S extends z.ZodType>(schema: S, value: unknown): z.output<S> | undefined {
  const result = schema.safeParse(value);
  return result.success ? result.data : undefined;
}

/**
 * One kept entry as the query it goes back into, checked against the contract like an answer
 * from the server: what was written by an older build, or damaged, is left out.
 */
/**
 * A kept list as the query it goes back into: its first page, then the later ones for as long as
 * each carries on from the one before (the cursor that page ends with is what asked for the next),
 * no more of them than are kept now (an earlier build kept more).
 */
function restoredList(first: unknown, more: unknown, sort: LibrarySort) {
  const page = parsed(routes.listLibraryItems.response, first);
  if (!page) return undefined;
  const list: InfiniteData<ListPage, string | undefined> = {
    pages: [{ ...page, sort }],
    pageParams: [undefined],
  };
  for (const next of Array.isArray(more) ? more.slice(0, MAX_MORE_PAGES) : []) {
    const cursor = list.pages.at(-1)?.nextCursor;
    const later = parsed(routes.listLibraryItems.response, next);
    if (!cursor || !later) break;
    list.pages.push({ ...later, sort });
    list.pageParams.push(cursor);
  }
  return list;
}

function restorable(entry: unknown): Restorable["queries"][number] | null {
  if (typeof entry !== "object" || entry === null) return null;
  const { kind, at, data, id, category, sort, more, viewed } = entry as Record<string, unknown>;
  if (typeof at !== "number") return null;
  const query = (key: QueryKey, value: unknown) =>
    value === undefined ? null : { key, data: value, at };
  switch (kind) {
    case "me":
      return query(keys.me, parsed(routes.me.response, data));
    case "limits":
      return query(keys.limits, parsed(routes.limits.response, data));
    case "categories":
      return query(keys.categories, parsed(routes.libraryCategories.response, data));
    case "list": {
      const where = parsed(ListKey, { category, sort });
      if (!where) return null;
      const list = restoredList(data, more, where.sort);
      const restored = query(keys.videoList(where.category ?? undefined, where.sort), list);
      // Without it (never shown, or written by an older build) the list ranks after those that
      // were, by the time of its data, as that build ranked them all.
      return restored && typeof viewed === "number" ? { ...restored, viewed } : restored;
    }
    case "video": {
      const video = parsed(routes.getVideo.response, data);
      return typeof id === "string" && video?.id === id ? query(keys.video(id), video) : null;
    }
    case "notes": {
      if (typeof id !== "string") return null;
      // No notes yet is an answer too.
      return query(keys.notes(id), data === null ? null : parsed(routes.getNotes.response, data));
    }
    default:
      return null;
  }
}

/** Whose snapshot lies there; null when none does, or one this build does not read. */
function ownerOf(lying: unknown): string | null {
  if (typeof lying !== "object" || lying === null) return null;
  const { v, owner } = lying as Record<string, unknown>;
  return v === VERSION && typeof owner === "string" ? owner : null;
}

/**
 * What lies on the shelf, if it is fit to open on: readable, not too old, and naming as signed
 * in the same person it belongs to. Entries that do not pass are left out one by one.
 */
function accept(lying: unknown, now: number): Restorable | null {
  const owner = ownerOf(lying);
  if (owner === null) return null;
  const { confirmedAt, queries } = lying as Record<string, unknown>;
  if (typeof confirmedAt !== "number" || now - confirmedAt > MAX_AGE_MS) return null;
  if (!Array.isArray(queries)) return null;
  const good = queries.map(restorable).filter(isPresent);
  const me = good.find((query) => query.key === keys.me)?.data as Me | undefined;
  return me?.id === owner ? { owner, queries: good } : null;
}

/** Reads the shelf; null when there is nothing fit to open on, or no shelf to read. */
export async function loadKept(shelf: Shelf | null, now = Date.now()): Promise<Restorable | null> {
  if (!shelf) return null;
  try {
    return accept(await shelf.read(), now);
  } catch {
    return null;
  }
}

export type Keeper = {
  /** Puts a snapshot into the page, as last known: every query in it asks again when read. */
  restore(snapshot: Restorable): void;
  /** The page shows what was kept, and the server has not said yet who is signed in. */
  unconfirmed(): boolean;
  /**
   * The server no longer knows the session: what is kept of this person is taken out of the
   * browser. It stays out until the server says again who is signed in.
   */
  forget(): Promise<void>;
  /** Writes now what was waiting to be written (the tab is being put away). */
  flush(): Promise<void>;
  /**
   * Whether the list the library shows would come back whole from what is kept: it holds no more
   * pages than are kept. Scrolled further down, a reload would lose the place.
   */
  keepsWhole(): boolean;
};

/**
 * Keeps `client`'s queries on `shelf` from now on. `onOtherPerson`: the server named somebody
 * else than the person whose data the page holds. That data is dropped and asked for again
 * here; whatever else the page worked out from who was signed in is the caller's to redo.
 */
export function keepQueries(
  client: QueryClient,
  shelf: Shelf | null,
  { onOtherPerson, now = Date.now }: { onOtherPerson: () => void; now?: () => number },
): Keeper {
  /** Whose data the page holds; null when nobody's. */
  let shown: string | null = null;
  /** What the page holds was put back from the shelf, and the server has not spoken yet. */
  let fromLastTime = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let written: Kept[] = [];
  /**
   * When the library last showed each list: when it last started to (a list the page reads is
   * one it shows), or, for one put back from the shelf, when it last did in an earlier visit.
   */
  const shownAt = new WeakMap<Query, number>();
  const viewed: Viewed = (query) => shownAt.get(query);

  for (const queryKey of HELD) {
    client.setQueryDefaults(queryKey, { gcTime: Number.POSITIVE_INFINITY });
  }

  const write = (change: Parameters<Shelf["update"]>[0]): Promise<void> =>
    shelf ? shelf.update(change).catch(() => undefined) : Promise.resolve();

  async function save(): Promise<void> {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const owner = shown;
    if (owner === null) return;
    const queries = pick(client, viewed);
    if (samePick(queries, written)) return;
    written = queries;
    // Only into this person's own snapshot. One that was taken away (signed out, the session
    // ended) or is another person's by now stays as it is, until the server speaks again.
    await write((lying) =>
      ownerOf(lying) === owner ? { ...(lying as Snapshot), queries } : undefined,
    );
  }

  /** Nothing is written of a page the server has not told who is signed in during this visit. */
  function schedule() {
    if (timer !== null || shown === null || fromLastTime) return;
    timer = setTimeout(() => void save(), WRITE_AFTER_MS);
  }

  /** The query that says who is signed in. */
  const isMe = (query: Query) => query.queryKey.length === 1 && query.queryKey[0] === keys.me[0];

  function serverSays(me: Me) {
    if (shown !== null && shown !== me.id) {
      // What the page holds is another person's: all of it goes at once and is asked for again,
      // as the person the server names.
      void client.resetQueries({ predicate: (query) => !isMe(query) });
      onOtherPerson();
    }
    shown = me.id;
    fromLastTime = false;
    // Whatever the shelf holds now (it may have been emptied since), the next write is a full one.
    written = [];
    const confirmedAt = now();
    // This person's snapshot is theirs for another while; anybody else's makes way for an empty
    // one of this person's.
    void write((lying) =>
      ownerOf(lying) === me.id
        ? { ...(lying as Snapshot), confirmedAt }
        : { v: VERSION, owner: me.id, confirmedAt, queries: [] },
    );
    schedule();
  }

  client.getQueryCache().subscribe((event) => {
    const who = isMe(event.query);
    if (event.type === "observerAdded" && isList(event.query)) {
      // The library shows this list now, in place of the one before.
      shownAt.set(event.query, now());
      schedule();
    }
    if (event.type === "removed") {
      // The page was emptied (signed out, about to sign in): it holds nobody's data now.
      if (who) {
        shown = null;
        fromLastTime = false;
      }
      schedule();
    }
    if (event.type !== "updated") return;
    const { action } = event;
    // An answer from the server, not something the page put there itself.
    if (who && action.type === "success" && !action.manual) {
      serverSays(event.query.state.data as Me);
    } else if (action.type === "success" || action.type === "error" || action.type === "setState") {
      schedule();
    }
  });

  return {
    restore(snapshot) {
      for (const { key, data, at, viewed: when } of snapshot.queries) {
        client.setQueryData(key, data, { updatedAt: at });
        const query = client.getQueryCache().find({ queryKey: key, exact: true });
        if (query && when !== undefined) shownAt.set(query, when);
      }
      void client.invalidateQueries({ refetchType: "none" });
      shown = snapshot.owner;
      fromLastTime = true;
    },
    unconfirmed: () => fromLastTime,
    forget() {
      const owner = shown;
      // Another person's snapshot (they signed in from another tab since) is theirs to keep.
      return write((lying) => (owner === null || ownerOf(lying) === owner ? null : undefined));
    },
    flush: () => (timer === null ? Promise.resolve() : save()),
    keepsWhole() {
      let shownLast: Query | undefined;
      let latest = Number.NEGATIVE_INFINITY;
      for (const query of client.getQueryCache().getAll()) {
        const when = shownAt.get(query);
        if (when === undefined || when < latest) continue;
        latest = when;
        shownLast = query;
      }
      const pages = (shownLast?.state.data as Partial<InfiniteData<ListPage>> | undefined)?.pages;
      return (pages?.length ?? 0) <= 1 + MAX_MORE_PAGES;
    },
  };
}
