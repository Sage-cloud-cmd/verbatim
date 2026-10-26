import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { CreateVideoResponse, Limits } from "@verbatim/contract";
import { extractUrl } from "@verbatim/core";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { addVideo } from "../../api/lists";
import { applySummary, heldVideo } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { showToast, toast } from "../../components/toast";
import { UploadCard } from "../../components/UploadCard";
import { UPLOAD_ACCEPT } from "../../lib/audio/prepare";
import { formatBytes, submittedText, truncate } from "../../lib/format";
import { useMediaQuery, useReducedMotion } from "../../lib/useMediaQuery";
import { ImportHint } from "../mobile/ImportHint";
import { receiveFiles, useFileDragging } from "./FileDrop";
import { SeriesOffer, useSeries } from "./SeriesOffer";
import { clearUploadError } from "./uploads";
import { useUpload } from "./useUpload";

/** How long a submit is ignored after 粘贴: a double tap is quicker than this, a look is not. */
const PASTE_SETTLE_MS = 400;

/** Inputs that hold a choice, not text: a paste with one of them focused is nobody's. */
const CHOICE_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "file"]);

/** Whether `element` takes what is typed or pasted into it (a field, an editor). */
function takesTyping(element: Element | null): boolean {
  if (element?.tagName === "TEXTAREA") return true;
  if (element?.tagName === "INPUT") return !CHOICE_INPUTS.has((element as HTMLInputElement).type);
  return (element as HTMLElement | null)?.isContentEditable === true;
}

/**
 * Where a phrase in a hint or an error leads: the page that installs the extension, or the phone
 * guide. Not 「上传」 or 「录屏」 alone: 「上传失败：…」 starts every upload error.
 */
const PHRASE_LINKS = [
  { phrase: "浏览器扩展", to: "/connect/extension" },
  { phrase: "手机上怎么用", to: "/mobile" },
  { phrase: "先录屏再上传", to: "/mobile" },
] as const;

/** `text` with every phrase it knows made a link, in the order they stand. */
function linkPhrases(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let from = 0;
  for (;;) {
    let next: { at: number; phrase: string; to: "/connect/extension" | "/mobile" } | null = null;
    for (const link of PHRASE_LINKS) {
      const at = text.indexOf(link.phrase, from);
      if (at >= 0 && (next === null || at < next.at)) next = { at, ...link };
    }
    if (next === null) break;
    parts.push(text.slice(from, next.at));
    parts.push(
      <Link key={next.at} to={next.to}>
        {next.phrase}
      </Link>,
    );
    from = next.at + next.phrase.length;
  }
  if (parts.length === 0) return text;
  parts.push(text.slice(from));
  return <>{parts}</>;
}

export function Composer({
  limits,
  activeJobs,
}: {
  limits: Limits | undefined;
  activeJobs: number;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const dragging = useFileDragging();
  const reduced = useReducedMotion();
  const section = useRef<HTMLElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLInputElement>(null);
  /** When 粘贴 last filled the box. */
  const pastedAt = useRef(Number.NEGATIVE_INFINITY);

  /** Said before the answer is folded into the page: what it held of the video counts. */
  function announce(result: CreateVideoResponse) {
    const open = {
      label: "打开",
      onClick: () => void navigate({ to: "/videos/$id", params: { id: result.video.id } }),
    };
    const said = submittedText(result, heldVideo(queryClient, result.video.id));
    showToast(said, { tone: result.reused ? "info" : "success", action: open });
  }

  const upload = useUpload({ limits, activeJobs, onCreated: announce });
  const series = useSeries();

  // The field is never locked while a link is on its way: the next one can be pasted at once.
  // What the answers find in it by then may be another link, so they look before touching it.
  const typed = useRef(text);
  typed.current = text;
  const inFlight = useRef(new Set<string>());
  const holds = (url: string) => extractUrl(typed.current) === url;

  const submit = useMutation({
    mutationFn: (url: string) => api("createVideo", { body: { kind: "url", url } }),
    onSuccess: (result, url) => {
      if (holds(url)) setText("");
      // A link that went through: the word about the last file is old news.
      upload.clearError();
      announce(result);
      // The card is there with the answer; the lists catch up behind it.
      if (result.reused) applySummary(queryClient, result.video);
      else addVideo(queryClient, result.video);
      // One part of a Bilibili video of several: the rest are offered under the field.
      series.follow(result.video, result.reused);
    },
    onError: (e, url) => {
      const message = describeError(e, {
        limit_reached: `最多同时转 ${limits?.maxActiveJobsPerUser ?? 60} 个，请等前面的转完`,
        // A phone cannot run the extension: there the way is to record the screen, then upload.
        unsupported_source: window.matchMedia("(max-width: 719px)").matches
          ? "抓不了这个链接，请先录屏再上传"
          : "抓不了这个链接，请在视频页用浏览器扩展导入",
        validation_failed: "链接格式不对",
      });
      // Under the field while it still holds that link; otherwise it would blame the next one.
      if (holds(url)) setError(message);
      else toast.error(message);
    },
    onSettled: (_result, _error, url) => {
      inFlight.current.delete(url);
    },
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    // On touch 粘贴 and 转录 are the same place: a double tap pastes, and its second tap would
    // send what was just pasted before it could be looked at.
    if (performance.now() - pastedAt.current < PASTE_SETTLE_MS) return;
    // Enter on an empty field does nothing, as when its button was a disabled 转录 (now 粘贴 on touch).
    if (text.trim() === "") return;
    setError(null);
    const url = extractUrl(text);
    if (!url) {
      setError("没找到链接，请粘贴视频链接或分享文字");
      return;
    }
    // The same link sent twice (Enter held, a double click) is one submission.
    if (inFlight.current.has(url)) return;
    inFlight.current.add(url);
    submit.mutate(url);
    // Still in the field, its text selected: pasting the next link replaces it.
    field.current?.focus();
    field.current?.select();
  }

  /**
   * 粘贴 on touch screens: iOS shows its own 「粘贴」 bubble to tap, Android may ask once. Where
   * reading is not allowed, the field gets focus so the person can long-press and paste.
   */
  async function paste() {
    if (!navigator.clipboard?.readText) {
      field.current?.focus();
      return;
    }
    try {
      const pasted = (await navigator.clipboard.readText()).trim();
      if (pasted !== "") {
        setText(pasted);
        setError(null);
        upload.clearError();
        pastedAt.current = performance.now();
        return;
      }
    } catch {
      // Refused or dismissed: fall through to pasting by hand.
    }
    field.current?.focus();
  }

  function pickFile(files: FileList | null) {
    const file = files?.[0];
    if (file) void upload.start(file);
  }

  /**
   * A file dropped anywhere on the page, or brought from another page: it goes up, and the card
   * that follows it comes into view (it is here, at the top, however far down the page was).
   */
  function takeFile(file: File) {
    void upload.start(file);
    requestAnimationFrame(() =>
      section.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" }),
    );
  }
  const take = useRef(takeFile);
  take.current = takeFile;
  useEffect(() => receiveFiles((file) => take.current(file)), []);

  // The error belongs to the visit: it does not wait on the page for the next one.
  useEffect(() => clearUploadError, []);

  const phone = useMediaQuery("(max-width: 719px)");
  const touch = useMediaQuery("(hover: none) and (pointer: coarse)");

  // On a computer a link is pasted wherever the cursor is: ⌘V or Ctrl+V on the page, with no
  // field taking it, fills the box and puts the cursor there. Not sent: the person looks first,
  // as after pasting into the box itself. Only text with a link in it; anything else stays out.
  const takePaste = useRef<(pasted: string) => boolean>(() => false);
  takePaste.current = (pasted) => {
    if (extractUrl(pasted) === null) return false;
    setText(pasted);
    setError(null);
    upload.clearError();
    field.current?.focus();
    return true;
  };
  useEffect(() => {
    if (touch) return;
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || takesTyping(document.activeElement)) return;
      // Something open over the page (a dialog, a sheet) is what the person is busy with.
      if (document.querySelector("dialog[open]")) return;
      const pasted = event.clipboardData?.getData("text/plain").trim() ?? "";
      if (takePaste.current(pasted)) event.preventDefault();
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [touch]);

  const busyUploading = upload.state !== null;
  const maxUpload = limits ? formatBytes(limits.maxUploadBytes) : null;
  const u = upload.state;
  const ready = text.trim() !== "";
  // The button waits only while the very link in the field is on its way.
  const sending = submit.isPending && inFlight.current.has(extractUrl(text) ?? "");

  return (
    <section ref={section} className="composer" aria-label="添加视频">
      <form className="composer-row" onSubmit={onSubmit}>
        <div
          className="composer-field"
          data-filled={text !== ""}
          data-invalid={error !== null}
          data-dragging={dragging}
        >
          <Icon name="link" />
          <label className="sr-only" htmlFor="composer-input">
            视频链接或分享文字
          </label>
          <input
            ref={field}
            id="composer-input"
            type="text"
            inputMode="url"
            autoComplete="off"
            placeholder={
              phone ? "链接或分享文字" : "粘贴视频链接或分享文字（B 站、抖音、公开音视频链接）"
            }
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
              // Going on to a link: the word about the last file would only stay in the way.
              upload.clearError();
            }}
          />
          {touch && text === "" ? (
            <button
              type="button"
              className="composer-go composer-paste"
              onClick={() => void paste()}
            >
              粘贴
            </button>
          ) : (
            <button
              type="submit"
              className="composer-go"
              data-ready={ready}
              disabled={sending || !ready}
            >
              {sending ? "提交中…" : "转录"}
            </button>
          )}
        </div>
        <button
          type="button"
          className="composer-upload"
          data-labelled={phone}
          data-invalid={upload.error !== null}
          data-dragging={dragging}
          onClick={() => fileInput.current?.click()}
          disabled={busyUploading}
          aria-label="上传文件"
          title="上传视频或音频"
        >
          <Icon name="upload" />
          {phone ? <span>上传</span> : null}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept={UPLOAD_ACCEPT}
          hidden
          onChange={(e) => {
            pickFile(e.target.files);
            e.target.value = "";
          }}
        />
      </form>
      <p className="composer-hint">
        <ImportHint />
        {maxUpload ? `文件最大 ${maxUpload}。` : null}
      </p>

      {(error ?? upload.error) ? (
        <p className="note note-error" role="alert">
          <Icon name="error" />
          <span className="note-text">{linkPhrases(error ?? upload.error ?? "")}</span>
        </p>
      ) : null}

      <SeriesOffer series={series} />

      {u ? <UploadCard state={u} onCancel={upload.cancel} /> : null}

      {/* A file that can go up again as it is: nothing to pick (or cut) a second time. */}
      {upload.held ? (
        <div className="note note-warn" role="alert">
          <Icon name="warning" />
          <span className="note-text">
            「{truncate(upload.held.name, 40)}」
            {upload.held.sent ? "已经传完，但还没能加入转录：" : "没传上去："}
            {upload.held.reason}
          </span>
          <button type="button" className="btn btn-card btn-sm" onClick={() => void upload.retry()}>
            {upload.held.sent ? "再试一次" : "重试"}
          </button>
          <button type="button" className="btn btn-card btn-sm" onClick={upload.dismiss}>
            放弃
          </button>
        </div>
      ) : null}
    </section>
  );
}
