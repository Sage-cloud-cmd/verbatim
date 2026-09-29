import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TokenInfo, TokenKind } from "@verbatim/contract";
import { type FormEvent, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys, tokensQuery } from "../../api/queries";
import { CopyButton, ErrorNote, Loading } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { toast } from "../../components/toast";
import { formatRelative } from "../../lib/format";

export const tokenKindLabel: Record<TokenKind, string> = {
  mcp: "MCP（AI 工具）",
  extension: "浏览器扩展",
};

export const mcpUrl = () => `${window.location.origin}/mcp`;

/** Shown once, right after a token is created. */
function NewToken({
  token,
  kind,
  onClose,
}: {
  token: string;
  kind: TokenKind;
  onClose: () => void;
}) {
  return (
    <div className="card new-token" role="status">
      <h3>新令牌</h3>
      <p className="note note-warn">令牌只显示这一次，关掉后就看不到了。请现在复制保存。</p>
      <div className="copy-row">
        <code className="secret">{token}</code>
        <CopyButton text={token} />
      </div>
      {kind === "mcp" ? (
        <>
          <p>MCP 地址：</p>
          <div className="copy-row">
            <code>{mcpUrl()}</code>
            <CopyButton text={mcpUrl()} />
          </div>
          <h4>在 DeepTutor 里添加</h4>
          <ol className="steps">
            <li>打开 DeepTutor 的「学习空间」，进入「MCP 服务」，点添加。</li>
            <li>
              类型选 <code>streamableHttp</code>，地址填上面的 MCP 地址。
            </li>
            <li>
              添加请求头：<code>Authorization</code>，值为 <code>Bearer &lt;令牌&gt;</code>：
              <div className="copy-row">
                <code className="secret">Bearer {token}</code>
                <CopyButton text={`Bearer ${token}`} label="复制请求头的值" />
              </div>
            </li>
            <li>保存后在 DeepTutor 里测试连接，能看到 6 个工具就成功了。</li>
          </ol>
        </>
      ) : (
        <p className="muted">
          推荐用「连接扩展」自动配对；也可以在扩展的选项页里手动粘贴这个令牌和服务器地址{" "}
          <code>{window.location.origin}</code>。
        </p>
      )}
      <button type="button" onClick={onClose}>
        我已保存，关闭
      </button>
    </div>
  );
}

export function TokensSection() {
  const queryClient = useQueryClient();
  const tokens = useQuery(tokensQuery);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<TokenKind>("mcp");
  const [created, setCreated] = useState<{ token: string; kind: TokenKind } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<TokenInfo | null>(null);

  const create = useMutation({
    mutationFn: () => api("createToken", { body: { name: name.trim(), kind } }),
    onSuccess: (result) => {
      setCreated({ token: result.token, kind: result.info.kind });
      setName("");
      void queryClient.invalidateQueries({ queryKey: keys.tokens });
    },
    onError: (e) =>
      setError(
        describeError(e, {
          limit_reached: `${tokenKindLabel[kind]}令牌最多 5 个，请先删掉不用的`,
          validation_failed: "名称需要 1 到 50 个字",
        }),
      ),
  });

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
    <section id="tokens" className="settings-section" aria-labelledby="tokens-title">
      <h2 id="tokens-title">访问令牌</h2>
      <p className="muted">
        MCP 令牌给 DeepTutor、Claude 等 AI 工具读你的视频库；扩展令牌给浏览器扩展导入视频。每类最多
        5 个。
      </p>
      {created ? (
        <NewToken token={created.token} kind={created.kind} onClose={() => setCreated(null)} />
      ) : null}
      <form className="card inline-form" onSubmit={submit}>
        <label className="field">
          <span>名称</span>
          <input
            value={name}
            maxLength={50}
            placeholder="例如 DeepTutor"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          <span>类型</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as TokenKind)}>
            <option value="mcp">{tokenKindLabel.mcp}</option>
            <option value="extension">{tokenKindLabel.extension}</option>
          </select>
        </label>
        <button type="submit" className="primary" disabled={create.isPending}>
          {create.isPending ? "创建中…" : "新建令牌"}
        </button>
      </form>
      {error ? (
        <p className="note note-error" role="alert">
          {error}
        </p>
      ) : null}
      {tokens.isPending ? <Loading /> : null}
      {tokens.isError ? (
        <ErrorNote message={describeError(tokens.error)} onRetry={() => void tokens.refetch()} />
      ) : null}
      {tokens.data && tokens.data.tokens.length === 0 ? (
        <p className="muted">还没有令牌。</p>
      ) : null}
      {tokens.data && tokens.data.tokens.length > 0 ? (
        <ul className="token-list">
          {tokens.data.tokens.map((t) => (
            <li key={t.id} className="token-row">
              <div>
                <strong>{t.name}</strong>
                <span className="muted small-text">
                  {" "}
                  · {tokenKindLabel[t.kind]} · <code>{t.start}…</code>
                </span>
                <div className="muted small-text">
                  创建于 {formatRelative(t.createdAt)} ·{" "}
                  {t.lastUsedAt ? `最近使用 ${formatRelative(t.lastUsedAt)}` : "从未使用"}
                </div>
              </div>
              <button type="button" className="small danger-text" onClick={() => setDeleting(t)}>
                删除
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        title={`删除令牌「${deleting?.name ?? ""}」？`}
        body={<p>用这个令牌的工具会立刻失去访问，需要重新配置新令牌。</p>}
        confirmLabel="删除"
        busy={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
        onClose={() => setDeleting(null)}
      />
    </section>
  );
}
