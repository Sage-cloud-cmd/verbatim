// Page-wide problems, placed by how much they affect: the server being unreachable hangs a
// banner under the top bar and retries on its own; an expired session stops the page with a
// dialog. Module-level stores so the query cache in main.tsx can raise them.
import { useQueryClient } from "@tanstack/react-query";
import { type SyntheticEvent, useEffect, useState, useSyncExternalStore } from "react";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * Why the API cannot be reached: `restarting`, the server is restarting (a release) and the proxy
 * in front of it answers for it; `unreachable`, no answer at all (the network, the server down).
 */
export type ServerDown = "unreachable" | "restarting";

const serverDown = store<ServerDown | null>(null);
const sessionExpired = store(false);

/** A query could not reach the API at all / one succeeded again. */
export const markServerDown = (why: ServerDown = "unreachable") => serverDown.set(why);
export const markServerUp = () => serverDown.set(null);
const useServerDownWhy = () => useSyncExternalStore(serverDown.subscribe, serverDown.get);
/** Whether the API cannot be reached now. */
export const useServerDown = () => useServerDownWhy() !== null;

export const markSessionExpired = () => sessionExpired.set(true);
export const clearSessionExpired = () => sessionExpired.set(false);
export const useSessionExpired = () =>
  useSyncExternalStore(sessionExpired.subscribe, sessionExpired.get);

const RETRY_SECONDS = 5;

export function OfflineBanner() {
  const why = useServerDownWhy();
  return why ? <Retrying why={why} /> : null;
}

function Retrying({ why }: { why: ServerDown }) {
  const queryClient = useQueryClient();
  const [seconds, setSeconds] = useState(RETRY_SECONDS);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (seconds > 1) {
        setSeconds(seconds - 1);
        return;
      }
      void queryClient.refetchQueries({ type: "active" });
      setSeconds(RETRY_SECONDS);
    }, 1_000);
    return () => window.clearTimeout(timer);
  }, [seconds, queryClient]);

  return (
    <div className="banner" role="status">
      <Icon name={why === "restarting" ? "autorenew" : "wifi_off"} />
      <span>
        {/* A release restarts the server for a few seconds: not the person's network. */}
        {why === "restarting" ? "服务器正在重启，" : "连不上服务器，"}
        <span className="tabular">{seconds}</span> 秒后自动重试
      </span>
      <button
        type="button"
        className="btn btn-gray"
        onClick={() => {
          setSeconds(RETRY_SECONDS);
          void queryClient.refetchQueries({ type: "active" });
        }}
      >
        立即重试
      </button>
    </div>
  );
}

/**
 * Esc is refused, but a browser can still close a modal dialog over the page's head (Chrome: Esc
 * again right after a refused one). Without a session the page behind is dead and this dialog is
 * the only way on, so while the session is expired it comes straight back up.
 */
function stayUp(event?: SyntheticEvent<HTMLDialogElement>) {
  const dialog = event?.currentTarget;
  if (dialog && !dialog.open && sessionExpired.get()) dialog.showModal();
}

export function SessionExpiredDialog({ onSignIn }: { onSignIn: () => void }) {
  const expired = useSessionExpired();
  return (
    <Dialog open={expired} title="登录已过期" icon="lock_clock" tone="warn" onClose={stayUp}>
      <p className="dialog-body">请重新登录。登录后会回到现在这一页。</p>
      <div className="dialog-actions">
        <button type="button" className="btn btn-primary" onClick={onSignIn}>
          重新登录
        </button>
      </div>
    </Dialog>
  );
}
