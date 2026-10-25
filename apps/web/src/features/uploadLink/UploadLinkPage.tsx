import type { UploadLinkInfo } from "@verbatim/contract";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { createUploadLinkClient, type UploadLinkClient } from "../../api/uploadLink";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../components/icons.gen";
import { Logo } from "../../components/Logo";
import { UploadCard } from "../../components/UploadCard";
import { UPLOAD_ACCEPT } from "../../lib/audio/prepare";
import { formatBytes, transcriptIcon, transcriptLabel, transcriptTone } from "../../lib/format";
import { useTitle } from "../../lib/useTitle";
import { hideLinkCode, openedWithoutLink, readLinkCode } from "./code";
import { useLinkUpload } from "./useLinkUpload";

type Link =
  | { kind: "loading" }
  /** Opened without any link: the code did not come along (see `openedWithoutLink`). */
  | { kind: "missing" }
  /** A damaged code, or one the server does not know. */
  | { kind: "invalid" }
  /** The server was not reached, or answered with something else than the link. */
  | { kind: "unreachable" }
  | { kind: "known"; info: UploadLinkInfo; justUploaded: boolean };

/** The link, asked from the server; null for a code it does not know. Throws when not reached. */
async function fetchLink(client: UploadLinkClient): Promise<UploadLinkInfo | null> {
  try {
    return await client("uploadLinkInfo");
  } catch (e) {
    if (e instanceof ApiError && (e.code === "unauthorized" || e.code === "not_found")) return null;
    throw e;
  }
}

export function UploadLinkPage() {
  useTitle("上传文件");
  const [code, setCode] = useState(() => readLinkCode());
  // Asked before the code leaves the address bar below: afterwards every tab looks bare.
  const [bare, setBare] = useState(() => openedWithoutLink());
  const [link, setLink] = useState<Link>({ kind: "loading" });
  const client = useMemo(() => (code ? createUploadLinkClient(code) : null), [code]);

  // The code leaves the address bar as soon as the page has it; a second link opened in the same
  // tab (only the fragment changes) is picked up the same way.
  useEffect(() => {
    hideLinkCode();
    const onHash = () => {
      if (window.location.hash.length <= 1) return;
      setCode(readLinkCode());
      setBare(false);
      hideLinkCode();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const load = useCallback(async () => {
    if (!client) {
      setLink({ kind: bare ? "missing" : "invalid" });
      return;
    }
    setLink({ kind: "loading" });
    try {
      const info = await fetchLink(client);
      setLink(info ? { kind: "known", info, justUploaded: false } : { kind: "invalid" });
    } catch {
      setLink({ kind: "unreachable" });
    }
  }, [client, bare]);
  useEffect(() => void load(), [load]);

  /** After a failed step: has the link been used or run out meanwhile? Then the page says so. */
  const recheck = useCallback(async () => {
    if (!client) return null;
    const info = await fetchLink(client);
    if (!info) setLink({ kind: "invalid" });
    else if (info.state !== "open") setLink({ kind: "known", info, justUploaded: false });
    return info;
  }, [client]);

  return (
    <div className="ulink">
      <header className="ulink-brand">
        <Logo />
        <b>Verbatim</b>
      </header>
      <main className="ulink-main">
        {link.kind === "loading" ? (
          <p className="ulink-loading" role="status">
            <span className="spinner" />
            正在打开上传链接…
          </p>
        ) : link.kind === "missing" ? (
          <Message icon="link_off" title="上传链接没有带过来">
            换一个浏览器打开时，链接不会跟着过来。请回到 DeepTutor，重新点一次那个链接。
          </Message>
        ) : link.kind === "invalid" ? (
          <Message icon="link_off" title="这个链接打不开">
            可能复制不完整。回到 DeepTutor 再要一个。
          </Message>
        ) : link.kind === "unreachable" ? (
          <Message
            icon="wifi_off"
            title="连不上 Verbatim"
            action={
              <button type="button" className="btn btn-tinted" onClick={() => void load()}>
                <Icon name="refresh" />
                重试
              </button>
            }
          >
            检查一下网络，再试一次。
          </Message>
        ) : link.info.state === "expired" ? (
          <Message icon="schedule" title="这个链接过期了">
            上传链接 24 小时内有效。回到 DeepTutor 再要一个。
          </Message>
        ) : link.info.state === "used" ? (
          <Uploaded info={link.info} justUploaded={link.justUploaded} />
        ) : code && client ? (
          <OpenLink
            key={code}
            code={code}
            client={client}
            info={link.info}
            onDone={(info) => setLink({ kind: "known", info, justUploaded: true })}
            onLinkChanged={recheck}
          />
        ) : null}
      </main>
      <footer className="ulink-foot">
        Verbatim 把视频变成带时间戳的文字，DeepTutor 从这里读。
      </footer>
    </div>
  );
}

function Message({
  icon,
  title,
  action,
  children,
}: {
  icon: IconName;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="ulink-message">
      <span className="ulink-message-icon">
        <Icon name={icon} />
      </span>
      <h1>{title}</h1>
      <p>{children}</p>
      {action}
    </section>
  );
}

/** The link has made its video: just now, or when the page is opened again later. */
function Uploaded({ info, justUploaded }: { info: UploadLinkInfo; justUploaded: boolean }) {
  const video = info.video;
  return (
    <section className="ulink-message" data-tone="ok">
      <span className="ulink-message-icon">
        <Icon name="check" />
      </span>
      <h1>{justUploaded ? "已交给 Verbatim，正在转录" : "这个链接已经传过了"}</h1>
      {video ? (
        <div className="ulink-video">
          <b>{video.title}</b>
          <span className="tag" data-tone={transcriptTone(video.transcript)}>
            <Icon name={transcriptIcon(video.transcript)} />
            <span>{transcriptLabel(video.transcript)}</span>
          </span>
        </div>
      ) : null}
      <p>回到 DeepTutor，跟它说「传好了」。</p>
    </section>
  );
}

function hoursLeft(expiresAt: string): string {
  const hours = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 3_600_000);
  return hours <= 1 ? "1 小时内" : `${hours} 小时内`;
}

function OpenLink({
  code,
  client,
  info,
  onDone,
  onLinkChanged,
}: {
  code: string;
  client: UploadLinkClient;
  info: UploadLinkInfo;
  onDone: (info: UploadLinkInfo) => void;
  onLinkChanged: () => Promise<UploadLinkInfo | null>;
}) {
  const upload = useLinkUpload({ code, client, info, onDone, onLinkChanged });
  const picker = useRef<HTMLInputElement>(null);
  const { stage } = upload;
  const busy = stage.kind === "busy";

  // Closing the tab mid-upload loses it: the browser asks first.
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  return (
    <section className="ulink-open">
      <p className="eyebrow">DeepTutor 请你上传</p>
      <h1>{info.title ?? "一个视频或一段录音"}</h1>
      <p className="ulink-lead">选好文件就会开始上传。传完回到 DeepTutor，它就能读到逐字稿。</p>

      {stage.kind === "busy" ? (
        <UploadCard state={stage.progress} onCancel={upload.cancel} />
      ) : (
        <>
          {stage.kind === "failed" ? (
            <p className="note note-error" role="alert">
              <Icon name="error" />
              <span className="note-text">{stage.message}</span>
            </p>
          ) : null}
          {stage.kind === "failed" && stage.canRetry ? (
            <button
              type="button"
              className="btn btn-primary ulink-pick"
              onClick={() => void upload.retry()}
            >
              <Icon name="refresh" />
              重试
            </button>
          ) : null}
          <button
            type="button"
            className={
              stage.kind === "failed" && stage.canRetry
                ? "btn btn-card ulink-pick"
                : "btn btn-primary ulink-pick"
            }
            onClick={() => picker.current?.click()}
          >
            <Icon name="upload" />
            {stage.kind === "failed" ? "换一个文件" : "选择视频或录音"}
          </button>
        </>
      )}
      <input
        ref={picker}
        type="file"
        accept={UPLOAD_ACCEPT}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void upload.start(file);
        }}
      />

      <ul className="ulink-hints">
        <li>
          <Icon name="download" />
          <span>抖音的视频：先在抖音里点「分享」→「保存本地」，再从相册里选。</span>
        </li>
        <li>
          <Icon name="graphic_eq" />
          <span>录屏要有声音：iPhone 录之前别静音；安卓录屏时，声音选「媒体声音」。</span>
        </li>
        <li>
          <Icon name="speed" />
          <span>大视频只上传声音，省流量也更快。上传时别关这个页面。</span>
        </li>
        <li>
          <Icon name="schedule" />
          <span>
            最大 {formatBytes(info.maxUploadBytes)}。这个链接只能传一个文件，
            {hoursLeft(info.expiresAt)}有效。
          </span>
        </li>
      </ul>
    </section>
  );
}
