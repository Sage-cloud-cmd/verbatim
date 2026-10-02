import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Notes, NotesVersion } from "@verbatim/contract";
import { useState } from "react";
import { api } from "../../api/client";
import { describeError, isApiError } from "../../api/errors";
import { keys, notesVersionQuery, notesVersionsQuery } from "../../api/queries";
import { ErrorNote, Loading } from "../../components/common";
import { Icon } from "../../components/Icon";
import { Sheet } from "../../components/Sheet";
import { toast } from "../../components/toast";
import { formatDateTime } from "../../lib/format";
import { Markdown } from "./Markdown";

const who = (v: NotesVersion) =>
  v.edited ? "你改过的" : `AI 生成${v.model ? ` · ${v.model}` : ""}`;
const when = (v: NotesVersion) => `${formatDateTime(v.writtenAt)} · ${v.length} 字`;

/**
 * Earlier versions of the notes: a list, newest first, then one of them read in full. Restoring
 * saves its text as an ordinary edit on top of the current notes, which become a version too.
 */
export function NotesHistory({
  open,
  videoId,
  current,
  onClose,
  onSeek,
}: {
  open: boolean;
  videoId: string;
  current: Notes;
  onClose: () => void;
  onSeek: (ms: number) => void;
}) {
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<number | null>(null);
  const list = useQuery({ ...notesVersionsQuery(videoId), enabled: open });
  const version = useQuery({
    ...notesVersionQuery(videoId, picked ?? 0),
    enabled: open && picked !== null,
  });
  const shown = picked !== null ? version.data : undefined;

  function close() {
    setPicked(null);
    onClose();
  }

  const restore = useMutation({
    mutationFn: (markdown: string) =>
      api("updateNotes", {
        params: { id: videoId },
        body: { markdown, baseRevision: current.revision },
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData<Notes | null>(keys.notes(videoId), saved);
      void queryClient.invalidateQueries({ queryKey: keys.notesVersions(videoId) });
      void queryClient.invalidateQueries({ queryKey: keys.video(videoId) });
      toast.success("已恢复，之前的版本也存进了历史");
      close();
    },
    onError: (e) => {
      if (isApiError(e, "conflict")) {
        toast.error("笔记刚刚有了新版本，看过之后再决定要不要恢复");
        void queryClient.invalidateQueries({ queryKey: keys.notes(videoId) });
        close();
      } else {
        toast.error(`恢复失败：${describeError(e, { not_found: "笔记已不存在" })}`);
      }
    },
  });

  const same = shown !== undefined && shown.markdown === current.markdown;

  return (
    <Sheet
      open={open}
      title="历史版本"
      subtitle={
        shown
          ? `${who(shown)} · ${when(shown)}`
          : "笔记每次被改动或重新生成前的样子，保留最近 30 个。"
      }
      onClose={close}
    >
      {picked === null ? (
        <>
          {list.isPending ? <Loading label="正在载入历史版本…" /> : null}
          {list.isError ? (
            <ErrorNote message={describeError(list.error)} onRetry={() => void list.refetch()} />
          ) : null}
          {list.data?.versions.length === 0 ? <p className="loading">还没有历史版本。</p> : null}
          {list.data && list.data.versions.length > 0 ? (
            <ul className="history-list">
              {list.data.versions.map((v) => (
                <li key={v.revision}>
                  <button
                    type="button"
                    className="history-item"
                    onClick={() => setPicked(v.revision)}
                  >
                    <span className="history-item-text">
                      <span className="history-who" title={v.model ?? undefined}>
                        {who(v)}
                      </span>
                      <span className="history-when">{when(v)}</span>
                    </span>
                    <Icon name="chevron_right" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <>
          {version.isPending ? <Loading label="正在载入这个版本…" /> : null}
          {version.isError ? (
            <ErrorNote
              message={describeError(version.error, { not_found: "这个版本已经不在了" })}
              onRetry={() => void version.refetch()}
            />
          ) : null}
          {shown ? (
            <div className="history-preview">
              <Markdown
                source={shown.markdown}
                onSeek={(ms) => {
                  close();
                  onSeek(ms);
                }}
              />
            </div>
          ) : null}
          <div className="sheet-actions">
            <button type="button" className="btn btn-gray" onClick={() => setPicked(null)}>
              <Icon name="chevron_left" />
              全部版本
            </button>
            <span className="spacer" />
            <button
              type="button"
              className="btn btn-primary"
              disabled={!shown || same || restore.isPending}
              title={same ? "和现在的笔记一样" : undefined}
              onClick={() => shown && restore.mutate(shown.markdown)}
            >
              {restore.isPending ? "恢复中…" : same ? "和现在的一样" : "恢复这个版本"}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}
