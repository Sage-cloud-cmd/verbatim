// `/sso/deeptutor`: one account opens both. Whoever lands here signed in (the `_app` guard saw to
// it) asks the server for a one-time link and is sent on with it; DeepTutor's own sign-in page
// sends people here too, with the page they were after in `next`.
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { ApiError, api } from "../../api/client";
import { describeError } from "../../api/errors";
import { deeptutorQuery, meQuery } from "../../api/queries";
import { Icon } from "../../components/Icon";

/** The link as an address a browser may be sent to: http(s) only, whatever the server answered. */
function webAddress(url: string): string | null {
  try {
    const address = new URL(url, window.location.origin);
    return address.protocol === "https:" || address.protocol === "http:" ? address.href : null;
  } catch {
    return null;
  }
}

async function signInLink(next: string | undefined): Promise<string> {
  const { url } = await api("openDeepTutor", { body: next === undefined ? {} : { next } });
  const address = webAddress(url);
  if (address === null) throw new ApiError("invalid_response", "登录链接不是一个网址", null);
  return address;
}

export function DeepTutorSso({ next }: { next: string | undefined }) {
  const status = useQuery(deeptutorQuery);
  const me = useQuery(meQuery).data;
  const open = useMutation({
    mutationFn: () => signInLink(next),
    // Replaces this page in the history: 「后退」 from DeepTutor returns to where the person was.
    onSuccess: (address) => window.location.replace(address),
  });
  const connected = status.data?.enabled === true;
  // Asked once per visit; StrictMode's second effect run and re-renders must not ask again.
  const asked = useRef(false);
  const { mutate } = open;
  useEffect(() => {
    if (!connected || asked.current) return;
    asked.current = true;
    mutate();
  }, [connected, mutate]);

  if (status.data && !status.data.enabled) {
    return (
      <main className="message-page">
        <span className="message-page-icon">
          <Icon name="link_off" />
        </span>
        <h1>这里没有连接 DeepTutor</h1>
        <p>这台 Verbatim 没有接上 DeepTutor，所以没法从这里进去。</p>
        <Link to="/" className="btn btn-card">
          回到视频库
        </Link>
      </main>
    );
  }

  const failure = status.error ?? open.error;
  if (failure) {
    const retry = () => (status.isError ? void status.refetch() : mutate());
    return (
      <main className="message-page">
        <span className="message-page-icon">
          <Icon name="error" />
        </span>
        <h1>没能进入 DeepTutor</h1>
        <div className="note note-error" role="alert">
          <span className="note-text">{describeError(failure)}</span>
        </div>
        <p className="sso-hint">
          {me?.role === "admin" ? (
            <>
              在<Link to="/admin">管理</Link>页能看到 DeepTutor 的连接情况。
            </>
          ) : (
            "一直不行的话，把上面这句话发给管理员。"
          )}
        </p>
        <div className="sso-actions">
          <button type="button" className="btn btn-primary" onClick={retry}>
            <Icon name="refresh" />
            重试
          </button>
          <Link to="/" className="btn btn-gray">
            先用 Verbatim
          </Link>
        </div>
      </main>
    );
  }

  // Still shown once the link is here: the browser is on its way out.
  return (
    <main className="message-page" aria-live="polite">
      <span className="message-page-icon sso-waiting">
        <span className="spinner" />
      </span>
      <h1>正在进入 DeepTutor…</h1>
      {status.data && status.data.account !== "ready" ? (
        <p>第一次要准备一下你的账号，大约几秒钟。</p>
      ) : null}
    </main>
  );
}
