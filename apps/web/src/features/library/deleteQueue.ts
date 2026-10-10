// Deleting a video waits a few seconds so it can be undone. Pending ids are hidden from lists
// right away; the DELETE is sent when the window closes, or immediately if the page is left.
// Deletes made one after another share one toast and one window, which starts over with each:
// 「已删除 3 个视频 · 撤销」 brings all of them back, however many there were.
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
/** The toast and the timer that every delete still undoable shares. */
let undo: { toastId: number; timer: number; client: QueryClient } | null = null;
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

/** Puts what can still be undone on the one undo toast and starts its window over. */
function announce(client: QueryClient) {
  if (undo) window.clearTimeout(undo.timer);
  const waiting = undoable();
  const first = waiting[0];
  if (!first) {
    if (undo) dismissToast(undo.toastId);
    undo = null;
    return;
  }
  const text =
    waiting.length === 1
      ? `已删除「${shortTitle(first[1].title)}」`
      : `已删除 ${waiting.length} 个视频`;
  const toastId =
    undo && updateToast(undo.toastId, text)
      ? undo.toastId
      : showToast(text, {
          tone: "undo",
          durationMs: UNDO_MS,
          action: { label: "撤销", onClick: undoAll },
        });
  const timer = window.setTimeout(() => void flushDeletes(client), UNDO_MS);
  undo = { toastId, timer, client };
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
