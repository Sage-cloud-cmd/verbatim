/**
 * AI 设置（会员个人 BYOK）。
 *
 * 与老弹窗（static/ai-settings.js）的**唯一行为差异**是密钥只写不回显：
 * 老弹窗每次打开都把已存的 key 填回 `<input>`，一把长期有效的密钥于是常驻
 * DOM —— 截图、录屏、共享屏幕、任何读 value 的扩展都能顺走。这里改成
 * 「已保存密钥，留空表示不改」，眼睛按钮只作用于**正在输入的新值**。
 * 存储契约（键名、JSON 形状、账号隔离）逐字节不变，见 api/ai.ts。
 *
 * 另外三条交互是从老弹窗体检结论里继承下来的，别回退：
 *   · 点遮罩**不关闭**（`dismissible={false}`）：在输入框里选中文字拖到框外
 *     松手，浏览器照样派发 click 到遮罩上，于是一次正常的选字操作会把整份
 *     还没保存的配置扔掉；
 *   · 有未保存修改时关闭要两步（按钮变「放弃修改」，Esc 同理）；
 *   · 「清除」是破坏性操作，走行内二次确认。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { Dialog } from "../components/Dialog";
import { Field } from "../components/Field";
import { useToast } from "../components/Toast";
import { EyeIcon, EyeOffIcon } from "../design/icons";
import { describeError, useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import {
  clearPersonalAIConfig,
  draftAIHeaders,
  readPersonalAIMeta,
  savePersonalAIConfig,
  testAIConnection,
  type PersonalAIMeta,
} from "../api/ai";
import { fetchHealth } from "../api/detail";
import type { CurrentUser } from "../api/session";
import {
  cleanKey,
  draftFingerprint,
  normalizeBase,
  personalStatusLine,
  requestPreview,
  testSuccessLine,
  validateDraft,
  validateForTest,
  type AIDraft,
  type SharedAISnapshot,
} from "./aiSettings";
import styles from "./dialogs.module.css";

const EMPTY: AIDraft = { base: "", model: "", key: "" };

export interface AiSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: CurrentUser | undefined;
}

export function AiSettingsDialog({ open, onOpenChange, user }: AiSettingsDialogProps) {
  const toast = useToast();
  const [draft, setDraft] = useState<AIDraft>(EMPTY);
  const [meta, setMeta] = useState<PersonalAIMeta>({ base_url: "", model: "", has_key: false });
  const [shared, setShared] = useState<SharedAISnapshot | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [status, setStatus] = useState<{ text: string; kind: "info" | "ok" | "error" } | null>(null);
  // 关闭的二次确认。有未保存修改时第一次关闭只是布防。
  const [discardArmed, setDiscardArmed] = useState(false);
  const snapshot = useRef(draftFingerprint(EMPTY));

  const isAdmin = user?.role === "admin";

  // 每次打开都从存储重新读一次：用户可能在另一个标签页里改过。
  useEffect(() => {
    if (!open || isAdmin) return;
    const current = readPersonalAIMeta(user);
    setMeta(current);
    const next: AIDraft = { base: current.base_url, model: current.model, key: "" };
    setDraft(next);
    snapshot.current = draftFingerprint(next);
    setShowKey(false);
    setDiscardArmed(false);
    setStatus(null);
  }, [open, isAdmin, user]);

  // 「不填会怎样」由 /api/health 的 shared_ai 回答。拿不到就当没有共享。
  useEffect(() => {
    if (!open || isAdmin) return;
    const controller = new AbortController();
    fetchHealth(controller.signal)
      .then((health) =>
        setShared(health.shared_ai?.enabled ? { enabled: true, model: health.shared_ai.model } : null),
      )
      .catch(() => setShared(null));
    return () => controller.abort();
  }, [open, isAdmin]);

  const dirty = draftFingerprint(draft) !== snapshot.current;

  const edit = (patch: Partial<AIDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setDiscardArmed(false);
    setStatus(null);
  };

  const save = useAsyncAction(
    async () => {
      // 清洗后的值写回输入框：所见即所存。
      const tidy: AIDraft = {
        base: normalizeBase(draft.base),
        model: draft.model.trim(),
        key: cleanKey(draft.key),
      };
      setDraft(tidy);
      const problem = validateDraft(tidy, meta.has_key);
      if (problem) throw new Error(problem);
      savePersonalAIConfig(user, { key: tidy.key, base_url: tidy.base, model: tidy.model });
      snapshot.current = draftFingerprint({ ...tidy, key: "" });
      return tidy;
    },
    {
      silent: true,
      onSuccess: () => {
        toast.success("AI 配置已保存");
        onOpenChange(false);
      },
      onError: (caught) => setStatus({ text: describeError(caught), kind: "error" }),
    },
  );

  const test = useAsyncAction(
    async () => {
      const tidy: AIDraft = {
        base: normalizeBase(draft.base),
        model: draft.model.trim(),
        key: cleanKey(draft.key),
      };
      setDraft(tidy);
      const problem = validateForTest(tidy);
      if (problem) throw new Error(problem);
      setStatus({ text: "正在连接…", kind: "info" });
      // headers 里可能带着已存的密钥，但那是 api/ai.ts 在模块内部合并的，
      // 这里从头到尾不读它，只往下传。
      return testAIConnection(draftAIHeaders(user, { key: tidy.key, base_url: tidy.base, model: tidy.model }));
    },
    {
      silent: true,
      onSuccess: (result) => setStatus({ text: testSuccessLine(result), kind: "ok" }),
      // 400 / 502 的 detail 由 api/client.ts 原样带出来，这里照抄。
      onError: (caught) => setStatus({ text: describeError(caught), kind: "error" }),
    },
  );

  const attemptClose = useCallback(() => {
    if (!dirty || discardArmed) {
      onOpenChange(false);
      return;
    }
    setDiscardArmed(true);
    setStatus({
      text: "有未保存的修改：再点一次「放弃修改」（或再按一次 Esc）直接退出，想保留就点「保存」。",
      kind: "error",
    });
  }, [dirty, discardArmed, onOpenChange]);

  const preview = requestPreview(draft.base);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          onOpenChange(true);
          return;
        }
        attemptClose();
      }}
      title={isAdmin ? "AI 设置" : "个人 AI 设置"}
      description={
        isAdmin
          ? "站长没有个人配置。"
          : "可选。填写后，生成总结、问答、翻译与智能分段会使用你自己的额度和模型。"
      }
      /* 点遮罩不关闭：在输入框里选字拖到框外松手也会触发 click。 */
      dismissible={false}
      footer={
        isAdmin ? (
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            知道了
          </Button>
        ) : (
          <div className={styles.actions}>
            <ConfirmAction
              label="清除"
              confirmLabel="确认清除？"
              variant="ghost"
              armDwellMs={400}
              timeout={4000}
              disabled={!meta.has_key}
              onConfirm={() => {
                clearPersonalAIConfig(user);
                const cleared = { base_url: "", model: "", has_key: false };
                setMeta(cleared);
                setDraft(EMPTY);
                snapshot.current = draftFingerprint(EMPTY);
                setDiscardArmed(false);
                setStatus({ text: "已清除个人 AI 配置。", kind: "info" });
                toast.success("已清除 AI 配置");
              }}
            />
            <div className={styles.actionsEnd}>
              <Button {...test.buttonProps} loadingLabel="测试中…">
                测试连接
              </Button>
              <Button variant="ghost" onClick={attemptClose}>
                {discardArmed ? "放弃修改" : "关闭"}
              </Button>
              <Button variant="primary" {...save.buttonProps} loadingLabel="保存中…">
                保存
              </Button>
            </div>
          </div>
        )
      }
    >
      {isAdmin ? (
        <div className={styles.adminNote}>
          你是站长，账号本身没有个人 AI 配置。这台服务器上的 AI 走的是
          <strong>全站共享配置</strong>：自动流水线和没有填写个人 Key 的会员都用它。
          去 <a href="/next/admin#shared-ai">站长后台 · 共享 AI</a> 修改。
        </div>
      ) : (
        <div className={styles.stack}>
          <div className={styles.tight}>
            <Field
              label="接口地址（OpenAI 兼容）"
              value={draft.base}
              onChange={(value) => edit({ base: value })}
              placeholder="https://api.deepseek.com/v1"
              autoComplete="off"
              onSubmit={() => void save.run()}
            />
            {/* 实际会请求哪个地址，当场亮出来：误粘 /chat/completions 一眼可见。 */}
            <p className={cx(styles.preview, "mono")}>{preview}</p>
          </div>

          <Field
            label="模型名"
            value={draft.model}
            onChange={(value) => edit({ model: value })}
            placeholder="deepseek-chat"
            autoComplete="off"
            onSubmit={() => void save.run()}
          />

          <Field
            label="API Key"
            type={showKey ? "text" : "password"}
            value={draft.key}
            onChange={(value) => edit({ key: value })}
            autoComplete="new-password"
            placeholder={meta.has_key ? "已保存密钥，留空表示不改" : "sk-…"}
            hint={
              meta.has_key
                ? "已保存的密钥不会被显示出来。只改地址或模型时这一栏留空即可；要换一把就直接填新的。"
                : "只保存在这台浏览器里，按登录账号隔离，服务器不存储、不记录。"
            }
            onSubmit={() => void save.run()}
            trailing={
              <button
                type="button"
                className={styles.eye}
                data-press="lift"
                aria-pressed={showKey}
                aria-label={showKey ? "隐藏正在输入的 Key" : "显示正在输入的 Key"}
                /* 不抢输入框焦点：切换可见性不该打断打字。 */
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setShowKey((current) => !current)}
              >
                {showKey ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
              </button>
            }
          />

          <p
            className={cx(
              styles.status,
              status?.kind === "ok" && styles.statusOk,
              status?.kind === "error" && styles.statusError,
            )}
            role={status?.kind === "error" ? "alert" : "status"}
            aria-live={status?.kind === "error" ? "assertive" : "polite"}
          >
            {status?.text ?? personalStatusLine(meta, shared)}
          </p>
        </div>
      )}
    </Dialog>
  );
}
