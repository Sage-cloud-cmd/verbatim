import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { afterAudioChange, myStorageQuery } from "../../api/queries";
import { ErrorNote } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { toast } from "../../components/toast";
import { clearedMessage, formatBytes } from "../../lib/format";

/** 「我的存储」: what one's videos take on the server, how long audio stays, and deleting it all. */
export function StorageSection() {
  const queryClient = useQueryClient();
  const storage = useQuery(myStorageQuery);
  const [asking, setAsking] = useState(false);
  const clear = useMutation({
    mutationFn: () => api("clearMyMedia", {}),
    onSuccess: (cleared) => {
      setAsking(false);
      toast.success(clearedMessage(cleared));
      afterAudioChange(queryClient);
    },
    onError: (e) => {
      setAsking(false);
      toast.error(describeError(e));
    },
  });
  const data = storage.data;
  const retention =
    data === undefined
      ? "…"
      : data.mediaRetentionDays === null
        ? "音频永久保留，由管理员设置"
        : `音频保留 ${data.mediaRetentionDays} 天，由管理员设置`;
  const empty = data !== undefined && data.audioFiles === 0;

  return (
    <section className="settings-block" aria-labelledby="my-storage">
      <h2 id="my-storage" className="eyebrow settings-block-label">
        我的存储
      </h2>
      {storage.isError ? (
        <ErrorNote message={describeError(storage.error)} onRetry={() => void storage.refetch()} />
      ) : null}
      <div className="group">
        <div className="group-row static">
          <span className="group-icon">
            <Icon name="headphones" />
          </span>
          <span className="group-text">
            <b className="tabular">{data ? `音频 ${formatBytes(data.audioBytes)}` : "音频"}</b>
            <span className="tabular">
              {data ? `${data.videos} 个视频 · ${data.audioFiles} 个音频文件` : "加载中…"}
            </span>
          </span>
        </div>
        <div className="group-row static">
          <span className="group-icon">
            <Icon name="schedule" />
          </span>
          <span className="group-text">
            <b>{retention}</b>
            <span>到期的音频会自动删除；文字、笔记和封面一直保留。</span>
          </span>
        </div>
        <button
          type="button"
          className="group-row storage-clear"
          disabled={!data || empty}
          onClick={() => setAsking(true)}
        >
          <span className="group-icon">
            <Icon name="delete" />
          </span>
          <span className="group-text">
            <b>删除我的全部音频</b>
            {empty ? <span>现在没有音频</span> : null}
          </span>
        </button>
      </div>
      <ConfirmDialog
        open={asking}
        title="删除你的全部音频？"
        icon="delete"
        body={
          <>
            {data ? (
              <span className="ellipsis dialog-subject tabular">
                {data.audioFiles} 个音频 · {formatBytes(data.audioBytes)}
              </span>
            ) : null}
            删除后不能恢复：不能再用音频播放和精确跳转；本地上传、抖音、小鹅通的视频不能再重新转录。文字、笔记、封面都保留。正在转录的视频会跳过。
          </>
        }
        confirmLabel="全部删除"
        severe
        busy={clear.isPending}
        onConfirm={() => clear.mutate()}
        onClose={() => setAsking(false)}
      />
    </section>
  );
}
