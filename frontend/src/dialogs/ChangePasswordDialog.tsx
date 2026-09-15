import { useRef, useState, type RefObject } from "react";

import { changePassword } from "../api/auth";
import { ApiError } from "../api/client";
import { changePasswordIssue } from "../auth/authState";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { Field } from "../components/Field";
import { describeError, useAsyncAction } from "../hooks/useAsyncAction";
import styles from "./dialogs.module.css";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef: RefObject<HTMLElement | null>;
}

/** 每次打开重新挂载表单；关闭、成功后不保留密码，也不离开当前页面。 */
export function ChangePasswordDialog(props: Props) {
  return props.open ? <PasswordForm {...props} /> : null;
}

function PasswordForm({ open, onOpenChange, returnFocusRef }: Props) {
  const formRef = useRef<HTMLFormElement>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [saved, setSaved] = useState(false);
  const save = useAsyncAction(async () => {
    const issue = changePasswordIssue(next, confirm);
    if (issue) throw new Error(issue);
    await changePassword(current, next);
    setCurrent("");
    setNext("");
    setConfirm("");
    setRevealed(false);
    setSaved(true);
  }, { silent: true });
  const close = () => { if (!save.pending) onOpenChange(false); };
  const submit = () => {
    if (formRef.current?.reportValidity()) void save.run();
  };
  const expired = save.error instanceof ApiError && save.error.status === 401;

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!value) close(); }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        formRef.current?.querySelector("input")?.focus();
      }}
      returnFocusRef={returnFocusRef} size="sm" title={saved ? "密码已更新" : "修改密码"}
      description={saved ? "当前设备保持登录，可以继续刚才的操作。" : "修改后留在当前页面，其他设备需要重新登录。"}
      dismissible={!save.pending}>
      {saved ? (
        <div className={styles.stack}>
          <p className={`${styles.status} ${styles.statusOk}`} role="status">新密码已生效。</p>
          <Button variant="primary" fullWidth onClick={close} autoFocus>完成</Button>
        </div>
      ) : (
        <form ref={formRef} className={styles.stack} noValidate onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}>
          <Field label="当前密码" name="current-password" type="password" value={current}
            onChange={setCurrent} required maxLength={200} autoComplete="current-password"
            autoFocus disabled={save.pending} onSubmit={submit} />
          <Field label="新密码" name="new-password" type={revealed ? "text" : "password"}
            value={next} onChange={setNext} required minLength={10} maxLength={200}
            autoComplete="new-password" hint="至少 10 个字符，可使用密码管理器自动生成。"
            disabled={save.pending} onSubmit={submit} />
          <Field label="确认新密码" name="confirm-password" type={revealed ? "text" : "password"}
            value={confirm} onChange={setConfirm} required minLength={10} maxLength={200}
            autoComplete="new-password" disabled={save.pending} onSubmit={submit} />
          <Button variant="ghost" size="sm" aria-pressed={revealed}
            onClick={() => setRevealed(!revealed)}>{revealed ? "隐藏新密码" : "显示新密码"}</Button>
          <Button type="submit" variant="primary" fullWidth loading={save.pending} loadingLabel="保存中…">保存新密码</Button>
          {save.error ? <p role="alert" className={styles.inlineError}>
            {expired ? "登录已过期，请重新登录后修改密码。" : describeError(save.error)}
            {expired ? <a href={`/login?next=${encodeURIComponent(window.location.pathname + window.location.search + window.location.hash)}`}>重新登录</a> : null}
          </p> : null}
        </form>
      )}
    </Dialog>
  );
}
