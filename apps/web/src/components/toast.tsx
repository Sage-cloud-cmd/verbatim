// A tiny global toast queue. Module-level so non-React code (the delete queue, the global
// error handler) can raise one too. Toasts drop in under the top bar's right end.
import type { CSSProperties } from "react";
import { useSyncExternalStore } from "react";
import { Icon, type IconName } from "./Icon";

/** success: teal icon · info: gray · error: red · undo: gray, with a countdown bar. */
export type ToastTone = "info" | "success" | "error" | "undo";
export type Toast = {
  id: number;
  text: string;
  tone: ToastTone;
  icon: IconName;
  durationMs: number;
  leaving: boolean;
  /** Goes up each time the toast's time starts over, so the countdown bar starts over too. */
  turn: number;
  action?: { label: string; onClick: () => void } | undefined;
  /** The pointer or the keyboard focus is on it, so its time stands still. */
  held: boolean;
  /**
   * For whoever keeps a clock of its own beside the toast's (the undo window of a delete): called
   * when the toast's time stops, and when it runs again. Never twice in a row.
   */
  onHold?: (() => void) | undefined;
  onRelease?: (() => void) | undefined;
};

/** What holds a toast still: the pointer over it, or focus in it. It runs on when neither does. */
type Hold = "pointer" | "focus";

const icons: Record<ToastTone, IconName> = {
  success: "check_circle",
  info: "info",
  error: "error",
  undo: "delete",
};
const durations: Record<ToastTone, number> = {
  success: 3_000,
  info: 4_000,
  error: 6_000,
  undo: 6_000,
};
const LEAVE_MS = 300;
/** How many toasts show at once: a new one pushes the oldest out. */
const MAX_SHOWN = 3;

let toasts: Toast[] = [];
let nextId = 1;
/** When each toast on screen goes by itself. */
const timers = new Map<number, number>();
/** When (`performance.now()`) each running toast goes. */
const deadlines = new Map<number, number>();
/** What holds each toast that is held, and how long it still has to stay. */
const holds = new Map<number, Set<Hold>>();
const timeLeft = new Map<number, number>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

function leaveAfter(id: number, ms: number) {
  window.clearTimeout(timers.get(id));
  timers.delete(id);
  // Held: the time starts when it is let go.
  if (holds.has(id)) {
    timeLeft.set(id, ms);
    return;
  }
  deadlines.set(id, performance.now() + ms);
  timers.set(
    id,
    window.setTimeout(() => dismissToast(id), ms),
  );
}

const onScreen = (id: number) => toasts.find((t) => t.id === id && !t.leaving);

function setHeld(id: number, held: boolean) {
  toasts = toasts.map((t) => (t.id === id ? { ...t, held } : t));
  emit();
}

/** Stops the toast's time while `by` is on it. */
function holdToast(id: number, by: Hold) {
  const current = onScreen(id);
  if (!current) return;
  const holding = holds.get(id) ?? new Set<Hold>();
  holding.add(by);
  holds.set(id, holding);
  if (holding.size > 1) return;
  window.clearTimeout(timers.get(id));
  timers.delete(id);
  timeLeft.set(id, Math.max(0, (deadlines.get(id) ?? performance.now()) - performance.now()));
  setHeld(id, true);
  current.onHold?.();
}

/** Lets the time run again, from where it stopped, once nothing holds the toast. */
function releaseToast(id: number, by: Hold) {
  const holding = holds.get(id);
  if (!holding?.delete(by) || holding.size > 0) return;
  holds.delete(id);
  const left = timeLeft.get(id) ?? 0;
  timeLeft.delete(id);
  setHeld(id, false);
  leaveAfter(id, left);
  toasts.find((t) => t.id === id)?.onRelease?.();
}

export function dismissToast(id: number) {
  // A toast that goes while it is held lets go first, for whoever kept a clock beside it.
  if (holds.has(id)) {
    holds.delete(id);
    timeLeft.delete(id);
    toasts.find((t) => t.id === id)?.onRelease?.();
  }
  window.clearTimeout(timers.get(id));
  timers.delete(id);
  deadlines.delete(id);
  if (!toasts.some((t) => t.id === id && !t.leaving)) return;
  toasts = toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  emit();
  window.setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  }, LEAVE_MS);
}

export function showToast(
  text: string,
  {
    tone = "info",
    action,
    durationMs,
    icon,
    onHold,
    onRelease,
  }: {
    tone?: ToastTone;
    action?: Toast["action"];
    durationMs?: number;
    icon?: IconName;
    onHold?: () => void;
    onRelease?: () => void;
  } = {},
): number {
  const id = nextId++;
  const ms = durationMs ?? durations[tone];
  // Room for the new one comes from the oldest, but never from an undo toast: while it is up,
  // what it would undo has not happened yet, and it is the only way to stop it.
  const staying = toasts.filter((t) => !t.leaving);
  let surplus = staying.length + 1 - MAX_SHOWN;
  toasts = [
    ...staying.filter((t) => t.tone === "undo" || surplus-- <= 0),
    {
      id,
      text,
      tone,
      icon: icon ?? icons[tone],
      durationMs: ms,
      leaving: false,
      turn: 0,
      action,
      held: false,
      onHold,
      onRelease,
    },
  ];
  emit();
  leaveAfter(id, ms);
  return id;
}

/**
 * Changes the words of a toast still on screen and starts its time over, in place: it does not
 * drop in again. False if the toast has gone.
 */
export function updateToast(id: number, text: string): boolean {
  const shown = toasts.find((t) => t.id === id && !t.leaving);
  if (!shown) return false;
  toasts = toasts.map((t) => (t === shown ? { ...t, text, turn: t.turn + 1 } : t));
  emit();
  leaveAfter(id, shown.durationMs);
  return true;
}

export const toast = {
  info: (text: string) => showToast(text),
  success: (text: string) => showToast(text, { tone: "success" }),
  error: (text: string) => showToast(text, { tone: "error" }),
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function Toaster() {
  const items = useSyncExternalStore(subscribe, () => toasts);
  return (
    <div className="toaster" role="status" aria-live="polite">
      {items.map((t) => (
        <div
          key={t.id}
          className="toast"
          data-tone={t.tone}
          data-leaving={t.leaving}
          // A toast with something to press waits while the pointer or focus is on it: it must
          // not run out on the way to the button.
          {...(t.action
            ? {
                onPointerEnter: () => holdToast(t.id, "pointer"),
                onPointerLeave: () => releaseToast(t.id, "pointer"),
                onFocus: () => holdToast(t.id, "focus"),
                onBlur: () => releaseToast(t.id, "focus"),
              }
            : {})}
        >
          <Icon name={t.icon} />
          <span className="toast-text">{t.text}</span>
          {t.action ? (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                t.action?.onClick();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          ) : null}
          {t.tone === "undo" ? (
            <span
              key={t.turn}
              className="toast-countdown"
              style={
                {
                  "--countdown": `${t.durationMs}ms`,
                  animationPlayState: t.held ? "paused" : "running",
                } as CSSProperties
              }
            />
          ) : null}
        </div>
      ))}
    </div>
  );
}
