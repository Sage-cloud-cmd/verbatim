// Deleting a video waits a few seconds so it can be undone. Pending ids are hidden from lists
// right away; the DELETE is sent when the window closes, or immediately if the page is left.
// Deletes made one after another share one toast and one window, which starts over with each:
// 「已删除 3 个视频 · 撤销」 brings all of them back, however many there were. The window stands
// still while the pointer or focus is on the toast, as the toast's own countdown does.
import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys } from "../../api/queries";
import { dismissToast, showToast, toast, updateToast } from "../../components/toast";
import { shortTitle } from "../../lib/format";

const UNDO_MS = 6_000;

/**
 * `sending`: the DELETE, once it is on its way; from then on there is no undoing it.
 * `deletedAt`: when the server confirmed the delete; null until then.
 */
type Pending = { title: string; sending: Promise<void> | null; deletedAt: number | null };
const pending = new Map<string, Pending>();
/**
 * The toast and the window that every delete still undoable shares. While the toast is held (the
 * pointer or focus is on it) the window stands still: `left` is what remained when it stopped,
 * and `since` when the running window last started.
 */
type UndoWindow = {
  toastId: number;
  timer: number;
  client: QueryClient;
  held: boolean;
  left: number;
  since: number;
};
let undo: UndoWindow | null = null;
let snapshot: PendingDeletes = new Map();
const listeners = new Set<() => void>();

/**
 * Videos deleted on the page whose lists have not caught up yet, with the time the server
 * confirmed each delete (null while it can still be undone). Data fetched after that time no
 * longer has the video, so counts from it need no correction.
 */
export type PendingDeletes = ReadonlyMap<string, number | null>;

function emit() {
  snapshot = new Map([...pending].map(([id, entry]) => [id, entry.deletedAt]));
  for (const listener of listeners) listener();
}

const undoable = () => [...pending].filter(([, entry]) => entry.sending === null);

/** Sends the delete, once; asked again it returns the request already under way. */
function commit(client: QueryClient, id: string, keepalive: boolean): Promise<void> {
  const entry = pending.get(id);
  if (!entry) return Promise.resolve();
  entry.sending ??= send(client, id, entry, keepalive);
  return entry.sending;
}

async function send(client: QueryClient, id: string, entry: Pending, keepalive: boolean) {
  try {
    await api("deleteVideo", { params: { id } }, { keepalive });
    entry.deletedAt = Date.now();
    emit();
    client.removeQueries({ queryKey: keys.video(id) });
    client.removeQueries({ queryKey: keys.notes(id) });
    await client.invalidateQueries({ queryKey: keys.videos });
  } catch (error) {
    toast.error(`删除失败：${describeError(error, { not_found: "视频已经不在了" })}`);
  } finally {
    pending.delete(id);
    emit();
  }
}

/** Lets the window `current` run for `ms` more, then sends what is still pending. */
function run(current: UndoWindow, ms: number) {
  current.left = ms;
  current.since = performance.now();
  current.timer = window.setTimeout(() => void flushDeletes(current.client), ms);
}

/** The toast is held: the window stops, remembering how much of it was left. */
function holdWindow() {
  if (!undo || undo.held) return;
  window.clearTimeout(undo.timer);
  undo.left = Math.max(0, undo.left - (performance.now() - undo.since));
  undo.held = true;
}

/** The toast is let go: the window runs on for what it had left. */
function releaseWindow() {
  if (!undo?.held) return;
  undo.held = false;
  run(undo, undo.left);
}

/** Puts what can still be undone on the one undo toast and starts its window over. */
function announce(client: QueryClient) {
  const before = undo;
  if (before) window.clearTimeout(before.timer);
  const waiting = undoable();
  const first = waiting[0];
  if (!first) {
    // Nothing left to undo: the toast goes, and its letting go has no window to restart.
    undo = null;
    if (before) dismissToast(before.toastId);
    return;
  }
  const text =
    waiting.length === 1
      ? `已删除「${shortTitle(first[1].title)}」`
      : `已删除 ${waiting.length} 个视频`;
  const toastId =
    before && updateToast(before.toastId, text)
      ? before.toastId
      : showToast(text, {
          tone: "undo",
          durationMs: UNDO_MS,
          action: { label: "撤销", onClick: undoAll },
          onHold: holdWindow,
          onRelease: releaseWindow,
        });
  // A toast that is still held (another delete came while the pointer was on it) starts its
  // window over too, but it runs only once the toast is let go.
  const held = before?.held ?? false;
  undo = { toastId, timer: 0, client, held, left: UNDO_MS, since: 0 };
  if (!held) run(undo, UNDO_MS);
}

export function scheduleDelete(client: QueryClient, id: string, title: string) {
  if (pending.has(id)) return;
  pending.set(id, { title, sending: null, deletedAt: null });
  emit();
  announce(client);
}

/** Brings one video back, if its delete has not been sent yet. */
export function undoDelete(id: string) {
  if (pending.get(id)?.sending !== null) return;
  pending.delete(id);
  emit();
  if (undo) announce(undo.client);
}

function undoAll() {
  for (const [id] of undoable()) pending.delete(id);
  emit();
  if (undo) announce(undo.client);
}

/** Sends every pending delete now (the window closed, sign-out, page close). */
export function flushDeletes(client: QueryClient, keepalive = false): Promise<unknown> {
  const sent = Promise.all([...pending.keys()].map((id) => commit(client, id, keepalive)));
  announce(client);
  return sent;
}

export function installDeleteFlush(client: QueryClient) {
  window.addEventListener("pagehide", () => void flushDeletes(client, true));
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function usePendingDeletes(): PendingDeletes {
  return useSyncExternalStore(subscribe, () => snapshot);
}
