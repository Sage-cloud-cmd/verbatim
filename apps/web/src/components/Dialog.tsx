import { type ReactNode, useEffect, useRef } from "react";
import { Icon, type IconName } from "./Icon";

/**
 * A centered glass dialog on the native <dialog> element: focus trapping, Esc and the backdrop
 * come for free. Used where the page must stop and ask (confirm a delete, session expired).
 */
export function Dialog({
  open,
  title,
  icon,
  tone,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  icon?: IconName;
  tone?: "warn" | "danger";
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby="dialog-title"
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {open ? (
        <div className="dialog-inner">
          {icon ? (
            <span className="dialog-badge" data-tone={tone}>
              <Icon name={icon} />
            </span>
          ) : null}
          <h2 id="dialog-title" className="dialog-title">
            {title}
          </h2>
          {children}
        </div>
      ) : null}
    </dialog>
  );
}

/**
 * Yes/no confirmation. The confirm button is pale red, or solid red for what cannot be undone
 * (`severe`, e.g. deleting a person).
 */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  icon,
  severe = false,
  busy = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  icon?: IconName;
  severe?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} title={title} icon={icon} tone="danger" onClose={onClose}>
      <div className="dialog-body">{body}</div>
      <div className="dialog-actions">
        <button type="button" className="btn btn-gray" onClick={onClose} disabled={busy}>
          取消
        </button>
        <button
          type="button"
          className={severe ? "btn btn-danger" : "btn btn-danger-soft"}
          onClick={onConfirm}
          disabled={busy}
        >
          {busy ? "处理中…" : confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
