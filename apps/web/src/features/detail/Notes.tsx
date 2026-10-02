import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker } from "@tanstack/react-router";
import type { Notes as NotesData, VideoDetail } from "@verbatim/contract";
import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError, describeJobError, isApiError, isSettingsProblem } from "../../api/errors";
import { applySummary, keys, notesQuery, notesVersionsQuery } from "../../api/queries";
import { ErrorNote, Loading, LongText, ProgressBar } from "../../components/common";
import { ConfirmDialog, Dialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { showToast, toast } from "../../components/toast";
import { formatRelative, notesWritingLabel, tidyDraftTail } from "../../lib/format";
import { useReveal } from "../../lib/useReveal";
import { Markdown } from "./Markdown";
import { NotesHistory } from "./NotesHistory";
import { Thinking } from "./Thinking";

type Draft = { text: string; baseRevision: number };

/** Leave-or-stay question for unsaved edits. */
function DiscardDialog({
  open,
  title,
  leaveLabel,
  onStay,
  onLeave,
}: {
  open: boolean;
  title: string;
  leaveLabel: string;
  onStay: () => void;
  onLeave: () => void;
}) {
  return (
    <Dialog open={open} title={title} onClose={onStay}>
      <div className="dialog-actions">
        <button type="button" className="btn btn-gray" onClick={onStay}>
          继续编辑
        </button>
        <button type="button" className="btn btn-danger-soft" onClick={onLeave}>
          {leaveLabel}
        </button>
      </div>
    </Dialog>
  );
}

export function Notes({ video, onSeek }: { video: VideoDetail; onSeek: (ms: number) => void }) {
  const queryClient = useQueryClient();
  const n = video.notes;
  const hasAny = n.state !== "waiting" && n.state !== "unconfigured" && n.state !== "none";
  const notes = useQuery({ ...notesQuery(video.id), enabled: hasAny });
  // Only to know whether there is any history; the sheet reads the list itself.
  const versions = useQuery({ ...notesVersionsQuery(video.id), enabled: hasAny });
  const [history, setHistory] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [conflict, setConflict] = useState(false);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  // What the model has written so far takes the old notes' place while they are regenerated; its
  // thinking shows above that, and is gone once the notes are done.
  const live = n.state === "generating" ? video.notesDraft : null;
  const thinking = n.state === "generating" ? video.notesThinking : null;
  const lastLive = useRef<string | null>(null);
  const [held, setHeld] = useState<string | null>(null);

  // When a generation finishes, fetch the new text. Until it arrives the last draft stays on
  // screen, so the old version does not flash up in between (a layout effect: before paint).
  const previous = useRef(n.state);
  useLayoutEffect(() => {
    if (live) lastLive.current = live;
    if (previous.current !== n.state && n.state === "ready") {
      setHeld(previous.current === "generating" ? lastLive.current : null);
      lastLive.current = null;
      void queryClient
        .invalidateQueries({ queryKey: keys.notes(video.id) })
        .finally(() => setHeld(null));
    }
    previous.current = n.state;
  }, [n.state, live, queryClient, video.id]);

  const dirty = draft !== null && draft.text !== notes.data?.markdown;
  const leaving = useBlocker({
    shouldBlockFn: () => dirty,
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });

  const save = useMutation({
    mutationFn: (d: Draft) =>
      api("updateNotes", {
        params: { id: video.id },
        body: { markdown: d.text, baseRevision: d.baseRevision },
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData<NotesData | null>(keys.notes(video.id), saved);
      setDraft(null);
      setConflict(false);
      void queryClient.invalidateQueries({ queryKey: keys.video(video.id) });
      void queryClient.invalidateQueries({ queryKey: keys.notesVersions(video.id) });
      toast.success("笔记已保存");
    },
    onError: (e) => {
      if (isApiError(e, "conflict")) setConflict(true);
      else toast.error(`保存失败：${describeError(e, { not_found: "笔记已不存在" })}`);
    },
  });

  const regenerate = useMutation({
    mutationFn: () => api("regenerateNotes", { params: { id: video.id } }),
    onSuccess: (summary) => {
      setConfirmRegenerate(false);
      applySummary(queryClient, summary);
      toast.success("已开始重新生成笔记");
    },
    onError: (e) => {
      setConfirmRegenerate(false);
      toast.error(
        describeError(e, {
          conflict: "现在不能重新生成：转录还没完成，或笔记正在生成",
          validation_failed: "还没有配置 LLM，请先到设置里填写",
          limit_reached: "操作太频繁，请稍后再试",
        }),
      );
    },
  });

  async function reloadLatest() {
    const result = await notes.refetch();
    if (result.data) {
      setDraft(null);
      setConflict(false);
    }
  }

  async function overwriteWithMine() {
    if (!draft) return;
    const result = await notes.refetch();
    if (result.data) save.mutate({ text: draft.text, baseRevision: result.data.revision });
  }

  function askRegenerate() {
    if (notes.data?.edited) setConfirmRegenerate(true);
    else regenerate.mutate();
  }

  async function copy(markdown: string) {
    try {
      await navigator.clipboard.writeText(markdown);
      showToast("已复制 Markdown", { tone: "success", icon: "content_copy" });
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  }

  function stopEditing() {
    setDraft(null);
    setConflict(false);
    setConfirmCancel(false);
  }

  const running = n.state === "queued" || n.state === "generating";
  const writing = live || held || null;
  const shownDraft = useReveal(writing);
  const reading = notes.data && !draft && !writing ? notes.data : null;

  return (
    <section className="notes" aria-label="笔记">
      <div className="notes-head">
        <div className="notes-title">
          <span className="eyebrow only-wide">笔记</span>
          {reading ? (
            <span className="notes-meta" title={reading.model ?? undefined}>
              {reading.edited ? "已编辑" : "AI 生成"}
              {reading.model ? <span className="only-wide"> · {reading.model}</span> : null} ·{" "}
              {formatRelative(reading.updatedAt)}
            </span>
          ) : null}
        </div>
        {reading ? (
          <div className="notes-tools">
            <button
              type="button"
              className="tool-btn"
              aria-label="编辑"
              title="编辑"
              onClick={() => setDraft({ text: reading.markdown, baseRevision: reading.revision })}
            >
              <Icon name="edit" />
            </button>
            {n.state === "ready" ? (
              <button
                type="button"
                className="tool-btn"
                aria-label="重新生成"
                title="重新生成"
                onClick={askRegenerate}
                disabled={regenerate.isPending}
              >
                <Icon name="autorenew" />
              </button>
            ) : null}
            {versions.data?.versions.length ? (
              <button
                type="button"
                className="tool-btn"
                aria-label="历史版本"
                title="历史版本"
                onClick={() => setHistory(true)}
              >
                <Icon name="history" />
              </button>
            ) : null}
            <button
              type="button"
              className="tool-btn"
              aria-label="复制 Markdown"
              title="复制 Markdown"
              onClick={() => void copy(reading.markdown)}
            >
              <Icon name="content_copy" />
            </button>
          </div>
        ) : null}
      </div>

      {n.state === "waiting" ? <p className="notes-empty">转录完成后会自动生成笔记。</p> : null}

      {n.state === "unconfigured" ? (
        <div className="notes-empty">
          <p>还没有配置 LLM，所以不会生成笔记。</p>
          <Link to="/settings" hash="providers" className="btn btn-tinted btn-sm">
            <Icon name="key" />
            去配置 LLM
          </Link>
        </div>
      ) : null}

      {n.state === "none" ? (
        <div className="notes-empty">
          <p>转录完成时还没有配置 LLM，所以还没有笔记。</p>
          <button
            type="button"
            className="btn btn-tinted btn-sm"
            onClick={() => regenerate.mutate()}
            disabled={regenerate.isPending}
          >
            <Icon name="auto_awesome" />
            生成笔记
          </button>
        </div>
      ) : null}

      {running ? (
        <div className="notes-progress">
          {/* Announce the phase only; the visible count changes every second. */}
          <span className="sr-only" role="status">
            {n.state === "queued"
              ? "笔记排队中"
              : n.progress >= 90
                ? "正在整理笔记"
                : writing
                  ? "正在写笔记"
                  : thinking
                    ? "正在深度思考"
                    : "正在生成笔记"}
          </span>
          <div className="notes-progress-line" aria-hidden="true">
            <b>
              {n.state === "queued"
                ? "笔记排队中…"
                : notesWritingLabel(n.progress, writing, thinking)}
            </b>
            {writing ? (
              <span>{notes.data ? "写完会自动整理，替换旧版本。" : "写完会自动整理。"}</span>
            ) : notes.data ? (
              <span>生成完成后会替换下面的旧版本。</span>
            ) : null}
          </div>
          {n.state === "generating" ? <ProgressBar value={n.progress} label="笔记进度" /> : null}
        </div>
      ) : null}

      {thinking && !draft ? <Thinking text={thinking} done={live !== null && live !== ""} /> : null}

      {n.state === "failed" ? (
        <div className="note note-error notes-alert" role="alert">
          <Icon name="error" />
          <span className="note-text">
            笔记生成失败：{describeJobError(n.error.code)}
            {n.error.detail ? (
              <LongText className="job-detail" text={n.error.detail} lines={3} />
            ) : null}
          </span>
          {isSettingsProblem(n.error.code) ? (
            <Link to="/settings" hash="providers" className="btn btn-card btn-sm">
              去设置
            </Link>
          ) : null}
          <button
            type="button"
            className="btn btn-card btn-sm"
            onClick={askRegenerate}
            disabled={regenerate.isPending}
          >
            重新生成
          </button>
        </div>
      ) : null}

      {n.state === "ready" && n.stale && !draft ? (
        <div className="note note-warn notes-alert">
          <Icon name="history" />
          <span className="note-text">转录更新过，这份笔记可能过时了。</span>
          <button
            type="button"
            className="btn btn-card btn-sm"
            onClick={askRegenerate}
            disabled={regenerate.isPending}
          >
            重新生成
          </button>
        </div>
      ) : null}

      {notes.isPending && hasAny && !writing ? <Loading label="正在载入笔记…" /> : null}
      {notes.isError ? (
        <ErrorNote message={describeError(notes.error)} onRetry={() => void notes.refetch()} />
      ) : null}

      {reading ? <Markdown source={reading.markdown} onSeek={onSeek} /> : null}

      {shownDraft && !draft ? (
        <div className="notes-writing" aria-busy="true">
          <Markdown source={tidyDraftTail(shownDraft)} onSeek={onSeek} />
        </div>
      ) : null}

      {notes.data === null && !running && n.state !== "failed" ? (
        <p className="notes-empty">还没有笔记。</p>
      ) : null}

      {draft ? (
        <form
          className="notes-editor"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(draft);
          }}
        >
          {conflict ? (
            <div className="notes-conflict" role="alert">
              <p>
                笔记在别处有了新版本（可能是 AI 重新生成，或你在另一个窗口改过）。你的修改还在下面。
              </p>
              <div className="notes-editor-actions">
                <button
                  type="button"
                  className="btn btn-gray btn-sm"
                  onClick={() => void reloadLatest()}
                >
                  载入最新版本（放弃我的修改）
                </button>
                <button
                  type="button"
                  className="btn btn-gray btn-sm"
                  onClick={() => void overwriteWithMine()}
                >
                  用我的版本覆盖
                </button>
              </div>
            </div>
          ) : null}
          <label className="sr-only" htmlFor="notes-draft">
            笔记 Markdown
          </label>
          <textarea
            id="notes-draft"
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            rows={18}
            maxLength={200_000}
            spellCheck={false}
          />
          <p className="notes-hint">支持 Markdown；写成 [mm:ss] 的时间戳可以点击跳转。</p>
          <div className="notes-editor-actions">
            <button type="submit" className="btn btn-primary" disabled={save.isPending || !dirty}>
              {save.isPending ? "保存中…" : "保存"}
            </button>
            <button
              type="button"
              className="btn btn-gray"
              onClick={() => (dirty ? setConfirmCancel(true) : stopEditing())}
              disabled={save.isPending}
            >
              取消
            </button>
          </div>
        </form>
      ) : null}

      <ConfirmDialog
        open={confirmRegenerate}
        title="重新生成笔记？"
        body="你改过这份笔记。重新生成会用 AI 的新版本替换它；你改过的版本会存进「历史版本」，随时可以恢复。"
        confirmLabel="重新生成"
        icon="autorenew"
        busy={regenerate.isPending}
        onConfirm={() => regenerate.mutate()}
        onClose={() => setConfirmRegenerate(false)}
      />
      {notes.data ? (
        <NotesHistory
          open={history}
          videoId={video.id}
          current={notes.data}
          onClose={() => setHistory(false)}
          onSeek={onSeek}
        />
      ) : null}
      <DiscardDialog
        open={confirmCancel}
        title="放弃未保存的修改？"
        leaveLabel="放弃"
        onStay={() => setConfirmCancel(false)}
        onLeave={stopEditing}
      />
      <DiscardDialog
        open={leaving.status === "blocked"}
        title="笔记还没保存，确定离开吗？"
        leaveLabel="离开"
        onStay={() => leaving.reset?.()}
        onLeave={() => leaving.proceed?.()}
      />
    </section>
  );
}
