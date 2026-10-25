import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate, useRouterState } from "@tanstack/react-router";
import type { CreateVideoResponse } from "@verbatim/contract";
import { useMemo } from "react";
import { api } from "../../api/client";
import { describeError, isApiError } from "../../api/errors";
import { heldVideo, keys } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { TopBarBack } from "../../components/TopBar";
import { showToast } from "../../components/toast";
import { PhoneWay } from "../../features/mobile/Guide";
import {
  defaultSystem,
  entries,
  type PhoneOnly,
  phoneOnly,
  phoneOnlyOnComputer,
} from "../../features/mobile/mobileGuide";
import { phoneOnlySource, readShare } from "../../features/mobile/share";
import { currentBrowser } from "../../lib/browser";
import { submittedText } from "../../lib/format";
import { useTitle } from "../../lib/useTitle";
import "../../features/mobile/mobile.css";

// Where links shared into Verbatim land (the manifest's share target: Android's share sheet once
// the site is installed; later an iOS shortcut). It never submits by itself: a crafted link must
// not spend anyone's transcription quota, so the person confirms with 「转录」.
export const Route = createFileRoute("/_app/share")({
  component: SharePage,
});

/** Same words as the library's composer, which announces with a toast too. */
function announce(result: CreateVideoResponse, before: ReturnType<typeof heldVideo>) {
  showToast(submittedText(result, before), { tone: result.reused ? "info" : "success" });
}

function SharePage() {
  // The raw query: the router would turn `text=123` into a number.
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const shared = useMemo(() => readShare(new URLSearchParams(searchStr)), [searchStr]);
  const env = useMemo(currentBrowser, []);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  useTitle("转录分享的视频");

  const submit = useMutation({
    mutationFn: (url: string) => api("createVideo", { body: { kind: "url", url } }),
    onSuccess: async (result) => {
      announce(result, heldVideo(queryClient, result.video.id));
      void queryClient.invalidateQueries({ queryKey: keys.videos });
      await navigate({ to: "/videos/$id", params: { id: result.video.id }, replace: true });
    },
  });

  const { url, title } = shared;
  if (!url) return <NoLink />;
  const source = phoneOnlySource(url);
  if (source) return <PhoneOnlyLink url={url} title={title} source={source} env={env} />;
  // The server knows more platforms than the page does: trying again would not help.
  const refused = isApiError(submit.error, "unsupported_source");

  return (
    <main className="share">
      <TopBarBack label="返回视频库" />
      <section className="m-card share-card" aria-live="polite">
        <span className="share-icon" aria-hidden="true">
          <Icon name="link" />
        </span>
        <h1>转录这个视频？</h1>
        {title ? <p className="share-title">{title}</p> : null}
        <p className="share-url">{url}</p>
        {submit.error ? (
          <p className="note note-error" role="alert">
            <Icon name="error" />
            <span className="note-text">
              {describeError(submit.error, { validation_failed: "链接格式不对" })}
              {refused ? (
                <>
                  {" "}
                  <Link to="/mobile">{entries.connect}</Link>
                </>
              ) : null}
            </span>
          </p>
        ) : null}
        <div className="share-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={submit.isPending || refused}
            onClick={() => submit.mutate(url)}
          >
            {submit.isPending ? "提交中…" : submit.error && !refused ? "重试" : "转录"}
          </button>
          <Link to="/" className="btn btn-gray">
            不用了
          </Link>
        </div>
      </section>
    </main>
  );
}

/** Nothing usable came in: say so and go back to the library. */
function NoLink() {
  return (
    <main className="message-page">
      <TopBarBack label="返回视频库" />
      <span className="message-page-icon">
        <Icon name="link_off" />
      </span>
      <h1>没找到视频链接</h1>
      <p>分享过来的内容里没有链接。可以在 App 里点「分享」→「复制链接」，再到视频库粘贴。</p>
      <Link to="/" className="btn btn-card">
        回到视频库
      </Link>
    </main>
  );
}

/** 小鹅通 or YouTube: the server cannot get it, so record it and upload. */
function PhoneOnlyLink({
  url,
  title,
  source,
  env,
}: {
  url: string;
  title: string | null;
  source: PhoneOnly;
  env: ReturnType<typeof currentBrowser>;
}) {
  const words = phoneOnly[source];
  return (
    <main className="share">
      <TopBarBack label="返回视频库" />
      <section className="m-card share-card">
        <span className="share-icon" data-tone="mute" aria-hidden="true">
          <Icon name="screen_record" />
        </span>
        <h1>{words.title}</h1>
        <p>{words.body}</p>
        {title ? <p className="share-title">{title}</p> : null}
        <p className="share-url">{url}</p>
      </section>
      <PhoneWay system={env.mobileOs ?? defaultSystem} />
      <div className="share-actions">
        <Link to="/" className="btn btn-primary">
          <Icon name="upload" />
          去视频库上传
        </Link>
        <Link to="/mobile" className="btn btn-gray">
          {entries.connect}
        </Link>
      </div>
      {env.mobile ? null : (
        <p className="share-foot">
          {phoneOnlyOnComputer} <Link to="/connect/extension">怎么装扩展</Link>
        </p>
      )}
    </main>
  );
}
