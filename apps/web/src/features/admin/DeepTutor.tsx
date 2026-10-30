import { useQuery } from "@tanstack/react-query";
import type { AdminDeepTutor, AdminUser } from "@verbatim/contract";
import { useId } from "react";
import { describeError } from "../../api/errors";
import { adminDeeptutorQuery, usersQuery } from "../../api/queries";
import { ErrorNote } from "../../components/common";
import { Icon } from "../../components/Icon";

function Row({ label, value, tone }: { label: string; value: string; tone?: "warn" }) {
  return (
    <div className="system-row">
      <span className="system-label">{label}</span>
      <span className="system-value tabular" data-tone={tone}>
        {value}
      </span>
    </div>
  );
}

/** `https://deeptutor.example.com` as people say it. */
const hostOf = (url: string | null) => (url ?? "").replace(/^https?:\/\//, "");

/** How many accounts are set up, how many are not, and how many nobody has opened yet. */
function accountsLine(ready: number, users: AdminUser[] | undefined): string {
  const failed = users?.filter((u) => u.deeptutor === "failed").length ?? 0;
  const unopened = users?.filter((u) => u.deeptutor === "none" && !u.disabled).length ?? 0;
  return [
    `${ready} 个已配好`,
    failed > 0 ? `${failed} 个没配好` : null,
    unopened > 0 ? `${unopened} 个还没进过` : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

function Connected({
  status,
  users,
  onCheck,
  checking,
}: {
  status: AdminDeepTutor;
  users: AdminUser[] | undefined;
  onCheck: () => void;
  checking: boolean;
}) {
  const failed = users?.some((u) => u.deeptutor === "failed") ?? false;
  return (
    <>
      {!status.reachable ? (
        <div className="note note-error system-note" role="alert">
          <Icon name="error" />
          <span className="note-text">
            <b>Verbatim 现在用不了 DeepTutor</b>
            <span>{status.problem ?? "原因不明"}</span>
            <span>恢复之前，大家都进不了 DeepTutor。</span>
          </span>
          <button
            type="button"
            className="btn btn-card btn-sm"
            disabled={checking}
            onClick={onCheck}
          >
            重新检查
          </button>
        </div>
      ) : status.lendableModels === 0 ? (
        <div className="note note-warn system-note" role="alert">
          <Icon name="warning" />
          <span className="note-text">
            <b>朋友能进 DeepTutor，但不能对话</b>
            <span>
              先在 DeepTutor 的「设置 → 模型」里加一个用 API Key
              的模型；登录绑定的模型分不出去。加好以后，朋友从 Verbatim 再进一次就能用。
            </span>
          </span>
        </div>
      ) : failed ? (
        <div className="note note-warn system-note" role="status">
          <Icon name="warning" />
          <span className="note-text">
            <b>有人的 DeepTutor 账号没配好</b>
            <span>
              在上面的用户列表里，名字后面带橙色标记的就是。点那一行的「重新配置 DeepTutor」。
            </span>
          </span>
        </div>
      ) : null}
      <div className="system-list">
        <Row label="地址" value={hostOf(status.url)} />
        <Row
          label="连接"
          value={status.reachable ? "正常" : "连不上"}
          tone={status.reachable ? undefined : "warn"}
        />
        {status.reachable ? (
          <Row
            label="可以借给朋友的模型"
            value={`${status.lendableModels} 个`}
            tone={status.lendableModels === 0 ? "warn" : undefined}
          />
        ) : null}
        <Row label="账号" value={accountsLine(status.accounts, users)} />
      </div>
      <p className="admin-hint system-hint">
        每个人第一次点「DeepTutor」时，Verbatim 替他配好账号：借出模型，接上他自己的视频库。大家只用
        Verbatim 的账号登录，不用另记密码。
      </p>
    </>
  );
}

/** Admin: whether this server feeds a DeepTutor, whether that works, and who is set up there. */
export function DeepTutorAdmin() {
  const id = useId();
  const status = useQuery(adminDeeptutorQuery);
  const users = useQuery(usersQuery).data?.users;
  return (
    <section className="system" aria-labelledby={id}>
      <h2 id={id} className="eyebrow system-head">
        DeepTutor
      </h2>
      {status.isError ? (
        <ErrorNote message={describeError(status.error)} onRetry={() => void status.refetch()} />
      ) : null}
      {status.data?.enabled ? (
        <Connected
          status={status.data}
          users={users}
          checking={status.isFetching}
          onCheck={() => void status.refetch()}
        />
      ) : status.data ? (
        <>
          <div className="system-list">
            <Row label="连接" value="没有连接" />
          </div>
          <p className="admin-hint system-hint">
            这台服务器没有连接 DeepTutor。连上以后，大家用 Verbatim 的账号就能直接进
            DeepTutor。在服务器上运行一次：
            <code>sudo python3 /opt/verbatim/current/deploy/deeptutor/connect.py</code>
          </p>
        </>
      ) : status.isPending ? (
        <p className="system-list system-empty">加载中…</p>
      ) : null}
    </section>
  );
}
