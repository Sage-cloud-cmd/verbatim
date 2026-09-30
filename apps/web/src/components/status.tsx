// Page-wide problems, placed by how much they affect: the server being unreachable hangs a
// banner under the top bar and retries on its own; an expired session stops the page with a
// dialog. Module-level stores so the query cache in main.tsx can raise them.
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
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

const serverDown = store(false);
const sessionExpired = store(false);

/** A query could not reach the API at all / one succeeded again. */
export const markServerDown = () => serverDown.set(true);
export const markServerUp = () => serverDown.set(false);
export const useServerDown = () => useSyncExternalStore(serverDown.subscribe, serverDown.get);

export const markSessionExpired = () => sessionExpired.set(true);
export const clearSessionExpired = () => sessionExpired.set(false);
export const useSessionExpired = () =>
  useSyncExternalStore(sessionExpired.subscribe, sessionExpired.get);

const RETRY_SECONDS = 5;

export function OfflineBanner() {
  const down = useServerDown();
  return down ? <Retrying /> : null;
}

function Retrying() {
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
      <Icon name="wifi_off" />
      <span>
        连不上服务器，<span className="tabular">{seconds}</span> 秒后自动重试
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

export function SessionExpiredDialog({ onSignIn }: { onSignIn: () => void }) {
  const expired = useSessionExpired();
  return (
    <Dialog open={expired} title="登录已过期" icon="lock_clock" tone="warn" onClose={() => {}}>
      <p className="dialog-body">请重新登录。登录后会回到现在这一页。</p>
      <div className="dialog-actions">
        <button type="button" className="btn btn-primary" onClick={onSignIn}>
          重新登录
        </button>
      </div>
    </Dialog>
  );
}
