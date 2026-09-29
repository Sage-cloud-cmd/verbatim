// A tiny global toast queue. Module-level so non-React code (the delete queue, the global
// error handler) can raise one too.
import { useSyncExternalStore } from "react";

export type ToastTone = "info" | "success" | "error";
export type Toast = {
  id: number;
  text: string;
  tone: ToastTone;
  action?: { label: string; onClick: () => void } | undefined;
};

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

export function dismissToast(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function showToast(
  text: string,
  {
    tone = "info",
    action,
    durationMs,
  }: {
    tone?: ToastTone;
    action?: Toast["action"];
    durationMs?: number;
  } = {},
): number {
  const id = nextId++;
  toasts = [...toasts.slice(-3), { id, text, tone, action }];
  emit();
  const ms = durationMs ?? (tone === "error" ? 7_000 : 4_000);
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
        <div key={t.id} className={`toast toast-${t.tone}`}>
          <span>{t.text}</span>
          {t.action ? (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                t.action?.onClick();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          ) : null}
          <button
            type="button"
            className="icon-button"
            aria-label="关闭提示"
            onClick={() => dismissToast(t.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
