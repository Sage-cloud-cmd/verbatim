// Deleting a video waits a few seconds so it can be undone. Pending ids are hidden from lists
// right away; the DELETE is sent when the window closes, or immediately if the page is left.
import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys } from "../../api/queries";
import { dismissToast, showToast, toast } from "../../components/toast";
import { shortTitle } from "../../lib/format";

const UNDO_MS = 6_000;

/** `deletedAt`: when the server confirmed the delete; null while it can still be undone. */
type Pending = { timer: number; toastId: number; deletedAt: number | null };
const pending = new Map<string, Pending>();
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

async function commit(client: QueryClient, id: string, keepalive = false) {
  const entry = pending.get(id);
  if (!entry) return;
  window.clearTimeout(entry.timer);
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

export function scheduleDelete(client: QueryClient, id: string, title: string) {
  if (pending.has(id)) return;
  const toastId = showToast(`已删除「${shortTitle(title)}」`, {
    tone: "undo",
    durationMs: UNDO_MS,
    action: { label: "撤销", onClick: () => undoDelete(id) },
  });
  const timer = window.setTimeout(() => void commit(client, id), UNDO_MS);
  pending.set(id, { timer, toastId, deletedAt: null });
  emit();
}

export function undoDelete(id: string) {
  const entry = pending.get(id);
  if (!entry) return;
  window.clearTimeout(entry.timer);
  dismissToast(entry.toastId);
  pending.delete(id);
  emit();
}

/** Sends every pending delete now (sign-out, page close). */
export function flushDeletes(client: QueryClient, keepalive = false): Promise<unknown> {
  return Promise.all([...pending.keys()].map((id) => commit(client, id, keepalive)));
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
