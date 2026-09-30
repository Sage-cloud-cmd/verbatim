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
  action?: { label: string; onClick: () => void } | undefined;
};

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

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

export function dismissToast(id: number) {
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
  }: {
    tone?: ToastTone;
    action?: Toast["action"];
    durationMs?: number;
    icon?: IconName;
  } = {},
): number {
  const id = nextId++;
  const ms = durationMs ?? durations[tone];
  toasts = [
    ...toasts.filter((t) => !t.leaving).slice(-2),
    { id, text, tone, icon: icon ?? icons[tone], durationMs: ms, leaving: false, action },
  ];
  emit();
  window.setTimeout(() => dismissToast(id), ms);
  return id;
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
        <div key={t.id} className="toast" data-tone={t.tone} data-leaving={t.leaving}>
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
              className="toast-countdown"
              style={{ "--countdown": `${t.durationMs}ms` } as CSSProperties}
            />
          ) : null}
        </div>
      ))}
    </div>
  );
}
