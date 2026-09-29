/**
 * 连接 AI 工具（MCP）。
 *
 * 一屏讲清三件事：地址是什么、令牌怎么拿、在各个 AI 工具里怎么填。
 *
 * 令牌的规矩与扩展的导入令牌一致，只会更严（它能读全部转录）：
 *   · 明文只在「生成」之后出现在揭示框里，关闭弹窗即丢弃；
 *   · 列表只显示名称与前缀，认得出是哪一枚，但拿不回明文；
 *   · 吊销不可撤销，必须行内二次确认。
 */
import { useEffect, useMemo, useState } from "react";

import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { Dialog } from "../components/Dialog";
import { Field } from "../components/Field";
import { Skeleton } from "../components/Skeleton";
import { useToast } from "../components/Toast";
import { describeError, useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import {
  createMcpToken,
  fetchMcpTokens,
  revokeMcpToken,
  type McpToken,
  type McpTokenList,
} from "../api/mcpTokens";
import {
  DEFAULT_TOKEN_NAME,
  TOKEN_NAME_MAX,
  TOKEN_ONCE_WARNING,
  authorizationHeader,
  bearerValue,
  canCreateToken,
  claudeCodeCommand,
  mcpEndpoint,
  tokenTimeText,
} from "./mcpState";
import styles from "./dialogs.module.css";

export interface McpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function McpDialog({ open, onOpenChange }: McpDialogProps) {
  const toast = useToast();
  const [list, setList] = useState<McpTokenList | null>(null);
  const [name, setName] = useState(DEFAULT_TOKEN_NAME);
  /** 刚生成的明文。只在这一次打开弹窗期间存在。 */
  const [revealed, setRevealed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const endpoint = useMemo(() => mcpEndpoint(window.location.origin), []);

  useEffect(() => {
    if (!open) {
      // 关掉就把明文丢掉，不让它跨越一次开关活下来。
      setRevealed(null);
      setError(null);
      setName(DEFAULT_TOKEN_NAME);
      return;
    }
    const controller = new AbortController();
    fetchMcpTokens(controller.signal)
      .then(setList)
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setError(describeError(caught));
      });
    return () => controller.abort();
  }, [open]);

  const create = useAsyncAction(
    async () => {
      setError(null);
      const created = await createMcpToken(name.trim());
      setRevealed(created.token);
      setList((previous) =>
        previous ? { ...previous, tokens: [...previous.tokens, created.item] } : previous,
      );
      // 提示里**不带令牌**：toast 会被读屏念出来，也可能被截图。
      toast.success("令牌已生成", "复制后填进 AI 工具；关闭弹窗后无法再次查看");
    },
    { silent: true, onError: (caught) => setError(describeError(caught)) },
  );

  const copy = useAsyncAction(
    async (text: string) => {
      await navigator.clipboard.writeText(text);
    },
    {
      silent: true,
      onSuccess: () => toast.success("已复制", "粘贴到 AI 工具的设置里即可"),
      onError: () => toast.error("无法自动复制", "请手动选中后复制"),
    },
  );

  function forget(item: McpToken): void {
    setList((previous) =>
      previous ? { ...previous, tokens: previous.tokens.filter((each) => each.id !== item.id) } : previous,
    );
    toast.success("令牌已吊销", `「${item.name}」已失效，用它连接的 AI 工具需要换新令牌`);
  }

  const count = list?.tokens.length ?? 0;
  const limit = list?.limit ?? 5;
  const atLimit = list !== null && count >= limit;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="连接 AI 工具"
      description="让 DeepTutor、Claude 等 AI 工具通过 MCP 读取你的转录、提交视频链接。"
      footer={
        <Button variant="primary" onClick={() => onOpenChange(false)}>
          关闭
        </Button>
      }
    >
      <div className={styles.stack}>
        <div className={styles.tight}>
          <p className={styles.breakdownTerm}>MCP 地址</p>
          <code className={cx(styles.tokenValue, "mono")}>{endpoint}</code>
          <div className={styles.actions}>
            <Button size="sm" onClick={() => void copy.run(endpoint)}>
              复制地址
            </Button>
          </div>
        </div>

        <div className={styles.tight}>
          <Field
            label="新令牌的名称"
            value={name}
            onChange={setName}
            maxLength={TOKEN_NAME_MAX}
            required
            hint="按 AI 工具分别起名，以后不用哪个就吊销哪个。"
            disabled={create.pending}
            onSubmit={() => {
              if (canCreateToken(count, limit, name)) void create.run();
            }}
          />
          <div className={styles.actions}>
            <Button
              variant="primary"
              disabled={list === null || !canCreateToken(count, limit, name)}
              loadingLabel="生成中…"
              {...create.buttonProps}
            >
              生成令牌
            </Button>
            {atLimit ? (
              <span className={styles.noteQuiet}>最多 {limit} 个令牌，请先吊销不用的。</span>
            ) : null}
          </div>
          {error ? (
            <p className={cx(styles.status, styles.statusError)} role="alert">
              {error}
            </p>
          ) : null}
          {revealed ? (
            <div className={styles.tokenBox}>
              <code className={cx(styles.tokenValue, "mono")}>{revealed}</code>
              <span className={styles.tokenWarn}>{TOKEN_ONCE_WARNING}</span>
              <div className={styles.actions}>
                <Button size="sm" onClick={() => void copy.run(revealed)}>
                  复制令牌
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        <div className={styles.tight}>
          <p className={styles.breakdownTerm}>
            已有令牌{list ? `（${count}/${limit}）` : ""}
          </p>
          {list === null ? (
            <Skeleton height={64} />
          ) : count === 0 ? (
            <p className={styles.noteQuiet}>还没有令牌。起个名字，点「生成令牌」。</p>
          ) : (
            list.tokens.map((item) => (
              <div key={item.id} className={styles.breakdownItem}>
                <div className={styles.actions}>
                  <strong>{item.name}</strong>
                  <code className="mono">{item.prefix}…</code>
                  <span className={styles.actionsEnd}>
                    <ConfirmAction
                      label="吊销"
                      confirmLabel="确认吊销？"
                      size="sm"
                      variant="ghost"
                      confirmVariant="danger"
                      armDwellMs={400}
                      timeout={6000}
                      loadingLabel="吊销中…"
                      onConfirm={async () => {
                        await revokeMcpToken(item.id);
                        forget(item);
                      }}
                    />
                  </span>
                </div>
                <span className={styles.noteQuiet}>
                  创建于 {tokenTimeText(item.created_at)} · 最近使用：{tokenTimeText(item.last_used_at)}
                </span>
              </div>
            ))
          )}
        </div>

        <div className={styles.tight}>
          <p className={styles.breakdownTerm}>在 AI 工具里怎么填</p>
          <ol className={styles.steps}>
            <li>
              <strong>DeepTutor</strong>
              <span>
                学习空间 → MCP 服务 → 添加 MCP 服务器：传输方式选「远程（SSE / streamable HTTP）」，
                服务器地址填上面的 MCP 地址；HTTP 请求头加一项，名称 <code>Authorization</code>，值{" "}
                <code>{bearerValue(revealed)}</code>
              </span>
            </li>
            <li>
              <strong>Claude Code</strong>
              <span>
                在终端运行 <code>{claudeCodeCommand(endpoint, revealed)}</code>
              </span>
              <div className={styles.actions} style={{ marginTop: "var(--space-2)" }}>
                <Button size="sm" variant="ghost" onClick={() => void copy.run(claudeCodeCommand(endpoint, revealed))}>
                  复制命令
                </Button>
              </div>
            </li>
            <li>
              <strong>其他支持 MCP 的工具</strong>
              <span>
                选择「Streamable HTTP」类型，地址填上面的 MCP 地址，请求头填{" "}
                <code>{authorizationHeader(revealed)}</code>
              </span>
            </li>
          </ol>
          <p className={styles.noteQuiet}>
            AI 工具能用它列出和搜索你的视频、读取笔记与原文，并提交 B 站或音视频链接去转录。
            YouTube、抖音、小鹅通仍需先用浏览器扩展转写。
          </p>
        </div>
      </div>
    </Dialog>
  );
}
