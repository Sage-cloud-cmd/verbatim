import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker } from "@tanstack/react-router";
import type { Notes as NotesData, VideoDetail } from "@verbatim/contract";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError, describeJobError, isApiError, isSettingsProblem } from "../../api/errors";
import { applySummary, keys, notesQuery } from "../../api/queries";
import { CopyButton, ErrorNote, Loading, ProgressBar } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { toast } from "../../components/toast";
import { formatRelative } from "../../lib/format";
import { Markdown } from "./Markdown";

type Draft = { text: string; baseRevision: number };

export function Notes({ video, onSeek }: { video: VideoDetail; onSeek: (ms: number) => void }) {
  const queryClient = useQueryClient();
  const n = video.notes;
  const hasAny = n.state !== "waiting" && n.state !== "unconfigured" && n.state !== "none";
  const notes = useQuery({ ...notesQuery(video.id), enabled: hasAny });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [conflict, setConflict] = useState(false);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);

  // When a generation finishes, fetch the new text.
  const previous = useRef(n.state);
  useEffect(() => {
    if (previous.current !== n.state && n.state === "ready") {
      void queryClient.invalidateQueries({ queryKey: keys.notes(video.id) });
    }
    previous.current = n.state;
  }, [n.state, queryClient, video.id]);

  const dirty = draft !== null && draft.text !== notes.data?.markdown;
  useBlocker({
    shouldBlockFn: () => dirty && !window.confirm("笔记还没保存，确定离开吗？"),
    enableBeforeUnload: () => dirty,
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

  const header = (
    <div className="section-head">
      <h2>笔记</h2>
      {notes.data && !draft ? (
        <span className="muted small-text">
          {notes.data.edited ? "已编辑" : "AI 生成"}
          {notes.data.model ? ` · ${notes.data.model}` : ""} ·{" "}
          {formatRelative(notes.data.updatedAt)}
        </span>
      ) : null}
    </div>
  );

  if (n.state === "waiting") {
    return (
      <section className="notes card" aria-label="笔记">
        {header}
        <p className="muted">转录完成后会自动生成笔记。</p>
      </section>
    );
  }
  if (n.state === "unconfigured") {
    return (
      <section className="notes card" aria-label="笔记">
        {header}
        <p>还没有配置 LLM，所以不会生成笔记。</p>
        <Link to="/settings" hash="providers" className="button small">
          去配置 LLM
        </Link>
      </section>
    );
  }

  if (n.state === "none") {
    return (
      <section className="notes card" aria-label="笔记">
        {header}
        <p>转录完成时还没有配置 LLM，所以还没有笔记。</p>
        <button
          type="button"
          className="button small"
          onClick={() => regenerate.mutate()}
          disabled={regenerate.isPending}
        >
          生成笔记
        </button>
      </section>
    );
  }

  const running = n.state === "queued" || n.state === "generating";
  return (
    <section className="notes card" aria-label="笔记">
      {header}

      {running ? (
        <div className="note note-info">
          <span>{n.state === "queued" ? "笔记排队中…" : `正在生成笔记 ${n.progress}%`}</span>
          {n.state === "generating" ? <ProgressBar value={n.progress} label="笔记进度" /> : null}
          {notes.data ? (
            <span className="muted small-text">生成完成后会替换下面的旧版本。</span>
          ) : null}
        </div>
      ) : null}

      {n.state === "failed" ? (
        <div className="note note-error" role="alert">
          <span>笔记生成失败：{describeJobError(n.error.code)}</span>
          <span className="actions">
            {isSettingsProblem(n.error.code) ? (
              <Link to="/settings" hash="providers" className="button small">
                去设置
              </Link>
            ) : null}
            <button
              type="button"
              className="small"
              onClick={askRegenerate}
              disabled={regenerate.isPending}
            >
              重新生成
            </button>
          </span>
        </div>
      ) : null}

      {n.state === "ready" && n.stale && !draft ? (
        <div className="note note-warn">
          <span>转录更新过，这份笔记可能过时了。</span>
          <button
            type="button"
            className="small"
            onClick={askRegenerate}
            disabled={regenerate.isPending}
          >
            重新生成
          </button>
        </div>
      ) : null}

      {notes.isPending && hasAny ? <Loading label="正在载入笔记…" /> : null}
      {notes.isError ? (
        <ErrorNote message={describeError(notes.error)} onRetry={() => void notes.refetch()} />
      ) : null}

      {notes.data && !draft ? (
        <>
          <div className="toolbar">
            <button
              type="button"
              className="small"
              onClick={() => {
                if (notes.data)
                  setDraft({ text: notes.data.markdown, baseRevision: notes.data.revision });
              }}
            >
              编辑
            </button>
            {n.state === "ready" ? (
              <button
                type="button"
                className="small"
                onClick={askRegenerate}
                disabled={regenerate.isPending}
              >
                {regenerate.isPending ? "提交中…" : "重新生成"}
              </button>
            ) : null}
            <CopyButton text={notes.data.markdown} label="复制 Markdown" />
          </div>
          <Markdown source={notes.data.markdown} onSeek={onSeek} />
        </>
      ) : null}

      {notes.data === null && !running && n.state !== "failed" ? (
        <p className="muted">还没有笔记。</p>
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
            <div className="note note-warn" role="alert">
              <span>
                笔记在别处有了新版本（可能是 AI 重新生成，或你在另一个窗口改过）。你的修改还在下面。
              </span>
              <span className="actions">
                <button type="button" className="small" onClick={() => void reloadLatest()}>
                  载入最新版本（放弃我的修改）
                </button>
                <button type="button" className="small" onClick={() => void overwriteWithMine()}>
                  用我的版本覆盖
                </button>
              </span>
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
          <p className="muted small-text">支持 Markdown；写成 [mm:ss] 的时间戳可以点击跳转。</p>
          <div className="actions">
            <button type="submit" className="primary" disabled={save.isPending || !dirty}>
              {save.isPending ? "保存中…" : "保存"}
            </button>
            <button
              type="button"
              onClick={() => {
                if (!dirty || window.confirm("放弃未保存的修改？")) {
                  setDraft(null);
                  setConflict(false);
                }
              }}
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
        body={<p>你改过这份笔记。重新生成会用 AI 的新版本覆盖你的修改。</p>}
        confirmLabel="覆盖并重新生成"
        busy={regenerate.isPending}
        onConfirm={() => regenerate.mutate()}
        onClose={() => setConfirmRegenerate(false)}
      />
    </section>
  );
}
