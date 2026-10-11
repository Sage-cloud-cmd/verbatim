import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { mcpTools, type TokenInfo, type TokenKind } from "@verbatim/contract";
import { type FormEvent, useId, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys, tokensQuery } from "../../api/queries";
import { CopyButton } from "../../components/CopyButton";
import { ErrorNote } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Segmented } from "../../components/Segmented";
import { Field, Sheet, useSheetGuard, useStillOpen } from "../../components/Sheet";
import { toast } from "../../components/toast";
import { formatRelative, truncate } from "../../lib/format";

const tokenKindLabel: Record<TokenKind, string> = {
  mcp: "MCP（AI 工具）",
  extension: "浏览器扩展",
};
const kindOptions = (["mcp", "extension"] as const).map((value) => ({
  value,
  label: tokenKindLabel[value],
}));
const MAX_PER_KIND = 5;
/** What a connected AI tool lists: the server offers every tool in the contract. */
const MCP_TOOL_COUNT = Object.keys(mcpTools).length;

const mcpUrl = () => `${window.location.origin}/mcp`;

/** Shown once, right after a token is created. */
function NewToken({ token, kind }: { token: string; kind: TokenKind }) {
  const [steps, setSteps] = useState(true);
  // Until the token (or the header value that carries it) has been copied, closing asks first.
  const [taken, setTaken] = useState(false);
  useSheetGuard(taken ? null : "令牌只显示这一次，现在还没有复制。");
  return (
    <div className="new-token">
      <p className="note note-warn">
        <Icon name="warning" />
        <span className="note-text">令牌只显示这一次，关掉后就看不到了。请现在复制保存。</span>
      </p>
      <div className="copy-row">
        <code>{token}</code>
        <CopyButton text={token} onCopied={() => setTaken(true)} />
      </div>
      {kind === "mcp" ? (
        <>
          <Field label="MCP 地址">
            <div className="copy-row">
              <code>{mcpUrl()}</code>
              <CopyButton text={mcpUrl()} />
            </div>
          </Field>
          <button
            type="button"
            className="steps-toggle"
            aria-expanded={steps}
            onClick={() => setSteps((s) => !s)}
          >
            <span>在 DeepTutor 里添加（4 步）</span>
            <Icon name="expand_more" />
          </button>
          {steps ? (
            <ol className="steps">
              <li>打开 DeepTutor 的「学习空间」，进入「MCP 服务」，点添加。</li>
              <li>
                类型选 <code>streamableHttp</code>，地址填上面的 MCP 地址。
              </li>
              <li>
                添加请求头 <code>Authorization</code>，值为 <code>Bearer &lt;令牌&gt;</code>。
                <CopyButton
                  text={`Bearer ${token}`}
                  label="复制请求头的值"
                  className="steps-copy"
                  icon={false}
                  onCopied={() => setTaken(true)}
                />
              </li>
              <li>保存后在 DeepTutor 里测试连接，能看到 {MCP_TOOL_COUNT} 个工具就成功了。</li>
            </ol>
          ) : null}
        </>
      ) : (
        <p className="new-token-hint">
          推荐用「连接扩展」自动配对；也可以在扩展的选项页里手动粘贴这个令牌和服务器地址{" "}
          {window.location.origin}。
        </p>
      )}
    </div>
  );
}

/** `counts`: how many tokens of each kind the person already has. */
function NewTokenForm({
  counts,
  onCreated,
  onCancel,
}: {
  counts: Record<TokenKind, number>;
  onCreated: (created: { token: string; kind: TokenKind }) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const id = useId();
  const [name, setName] = useState("");
  // Starts on a kind there is still room for.
  const [kind, setKind] = useState<TokenKind>(() =>
    counts.mcp >= MAX_PER_KIND && counts.extension < MAX_PER_KIND ? "extension" : "mcp",
  );
  const [error, setError] = useState<string | null>(null);
  /** No room for another of this kind: said before a name is typed, not after it is sent. */
  const full = counts[kind] >= MAX_PER_KIND;
  const stillOpen = useStillOpen();

  const create = useMutation({
    mutationFn: () => api("createToken", { body: { name: name.trim(), kind } }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: keys.tokens });
      if (stillOpen()) return onCreated({ token: result.token, kind: result.info.kind });
      // Cancelled while the request was on its way: the token exists and was never shown.
      toast.error(
        `令牌「${truncate(result.info.name, 24)}」已经创建，但面板已经关了，令牌没有显示。请在列表里删掉它，再新建一个。`,
      );
    },
    onError: (e) =>
      setError(
        describeError(e, {
          limit_reached: `${tokenKindLabel[kind]}令牌最多 ${MAX_PER_KIND} 个，请先删掉不用的`,
          validation_failed: "名称需要 1 到 50 个字",
        }),
      ),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("请给令牌起个名字，比如「DeepTutor」");
      return;
    }
    create.mutate();
  }

  return (
    <form className="sheet-form" onSubmit={submit}>
      <Field label="名称" htmlFor={`${id}-name`}>
        <input
          id={`${id}-name`}
          className="input"
          value={name}
          maxLength={50}
          placeholder="例如 DeepTutor"
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
        />
      </Field>
      <Field label="类型">
        <Segmented
          options={kindOptions}
          value={kind}
          onChange={(k) => {
            setKind(k);
            setError(null);
          }}
          label="令牌类型"
          variant="field"
          className="seg-tall"
        />
      </Field>
      {full ? (
        <p className="note note-warn">
          <Icon name="warning" />
          <span className="note-text">
            {tokenKindLabel[kind]}令牌已经有 {MAX_PER_KIND} 个了，请先在列表里删掉不用的。
          </span>
        </p>
      ) : error ? (
        <p className="note note-error" role="alert">
          <Icon name="error" />
          <span className="note-text">{error}</span>
        </p>
      ) : null}
      <div className="sheet-actions">
        <button type="button" className="btn btn-gray" onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="btn btn-primary" disabled={create.isPending || full}>
          {create.isPending ? "创建中…" : "创建令牌"}
        </button>
      </div>
    </form>
  );
}

export function TokensSection() {
  const queryClient = useQueryClient();
  const tokens = useQuery(tokensQuery);
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<{ token: string; kind: TokenKind } | null>(null);
  const [deleting, setDeleting] = useState<TokenInfo | null>(null);

  const remove = useMutation({
    mutationFn: (id: string) => api("deleteToken", { params: { id } }),
    onSuccess: () => {
      setDeleting(null);
      toast.success("令牌已删除");
      void queryClient.invalidateQueries({ queryKey: keys.tokens });
    },
    onError: (e) => {
      setDeleting(null);
      toast.error(`删除失败：${describeError(e, { not_found: "令牌已经不在了" })}`);
      void queryClient.invalidateQueries({ queryKey: keys.tokens });
    },
  });

  const list = tokens.data?.tokens ?? [];
  const counts: Record<TokenKind, number> = {
    mcp: list.filter((t) => t.kind === "mcp").length,
    extension: list.filter((t) => t.kind === "extension").length,
  };

  /** Both kinds are at their limit: there is nothing 新建 could make. */
  const allFull = counts.mcp >= MAX_PER_KIND && counts.extension >= MAX_PER_KIND;

  function close() {
    setAdding(false);
    setCreated(null);
  }

  return (
    <div className="settings-block">
      <div className="settings-block-head">
        <h2 className="eyebrow">访问令牌</h2>
        <button
          type="button"
          className="add-chip"
          disabled={allFull}
          title={allFull ? "两类令牌都满了，请先删掉不用的" : undefined}
          onClick={() => setAdding(true)}
        >
          <Icon name="add" />
          新建
        </button>
      </div>
      {tokens.isError ? (
        <ErrorNote message={describeError(tokens.error)} onRetry={() => void tokens.refetch()} />
      ) : null}
      <div className="group">
        {tokens.isPending ? <p className="group-empty">加载中…</p> : null}
        {tokens.data && list.length === 0 ? <p className="group-empty">还没有令牌。</p> : null}
        {list.map((t) => (
          <div key={t.id} className="group-row static">
            <span className="group-icon">
              <Icon name={t.kind === "mcp" ? "hub" : "extension"} />
            </span>
            <span className="group-text">
              <b title={t.name}>{t.name}</b>
              <span>
                {t.kind === "mcp" ? "MCP" : "扩展"} · {t.start}… · 创建于{" "}
                {formatRelative(t.createdAt)} ·{" "}
                {t.lastUsedAt ? `最近使用 ${formatRelative(t.lastUsedAt)}` : "从未使用"}
              </span>
            </span>
            <button
              type="button"
              className="icon-btn danger-hover"
              aria-label={`删除令牌「${truncate(t.name, 24)}」`}
              title="删除"
              onClick={() => setDeleting(t)}
            >
              <Icon name="delete" />
            </button>
          </div>
        ))}
      </div>
      <p className="settings-foot">
        MCP 令牌给 DeepTutor、Claude 等 AI 工具读你的视频库；扩展令牌给浏览器扩展用。每类最多{" "}
        {MAX_PER_KIND} 个（MCP {counts.mcp}/{MAX_PER_KIND} · 扩展 {counts.extension}/{MAX_PER_KIND}
        ）。{allFull ? "两类都满了，要新建请先删掉不用的。" : null}
      </p>

      <Sheet
        open={adding}
        title={created ? "新令牌" : "新建访问令牌"}
        subtitle={created ? undefined : "给令牌起个名字，方便以后辨认是哪个工具在用。"}
        onClose={close}
      >
        {created ? (
          <>
            <NewToken token={created.token} kind={created.kind} />
            <div className="sheet-actions">
              <button type="button" className="btn btn-primary" onClick={close}>
                我已保存，关闭
              </button>
            </div>
          </>
        ) : (
          <NewTokenForm counts={counts} onCreated={setCreated} onCancel={close} />
        )}
      </Sheet>

      <ConfirmDialog
        open={deleting !== null}
        title={`删除令牌「${truncate(deleting?.name ?? "", 24)}」？`}
        body="用这个令牌的工具会立刻失去访问，需要重新配置新令牌。"
        confirmLabel="删除"
        busy={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}
