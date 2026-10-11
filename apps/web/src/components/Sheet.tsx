import { useBlocker, useRouter } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ConfirmDialog } from "./Dialog";
import { Icon } from "./Icon";

/** How a sheet's content tells it that closing would lose something; a no-op outside a sheet. */
const GuardContext = createContext<(reason: string) => () => void>(() => () => {});

/**
 * Inside a sheet: while `reason` is set, Esc and the close button show it and ask before closing,
 * and so does leaving the page. For what would be lost for good or is a chore to redo (a token
 * shown once, a long key just typed); null takes the guard away again.
 */
export function useSheetGuard(reason: string | null) {
  const guard = useContext(GuardContext);
  useEffect(() => (reason ? guard(reason) : undefined), [guard, reason]);
}

/**
 * Inside a sheet: whether this content is still the one on the page. A request answered after
 * the sheet was closed (or closed and opened again, which is new content) has nobody waiting for
 * it: it must not close or fill in whatever is open by then, only say what happened.
 */
export function useStillOpen(): () => boolean {
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return useCallback(() => open.current, []);
}

/**
 * Where typing should start in a sheet: the field its content marked with `data-autofocus`, else
 * the first one a person can type in or pick from (not a hidden username kept for the password
 * manager).
 */
function firstField(sheet: HTMLElement): HTMLElement | null {
  const marked = sheet.querySelector<HTMLElement>("[data-autofocus]");
  if (marked) return marked;
  const fields = sheet.querySelectorAll<HTMLElement>("input, select, textarea");
  const usable = (field: HTMLElement) =>
    !field.hasAttribute("hidden") &&
    !field.hasAttribute("disabled") &&
    field.getAttribute("type") !== "hidden";
  return [...fields].find(usable) ?? null;
}

const always = () => true;

/**
 * While a sheet holds a guard, leaving the page asks too: back, forward (a swipe from the edge on
 * a phone) and links within the app with the sheet's own reason, closing or reloading the tab
 * with the browser's question. Only mounted while there is something to lose, so a sheet without
 * a guard leaves the router alone.
 */
function LeaveGuard({ reason, onLeave }: { reason: string; onLeave: () => void }) {
  const leaving = useBlocker({
    shouldBlockFn: always,
    enableBeforeUnload: true,
    withResolver: true,
  });
  return (
    <ConfirmDialog
      open={leaving.status === "blocked"}
      title="确定离开这一页吗？"
      body={reason}
      confirmLabel="离开"
      onConfirm={() => {
        onLeave();
        leaving.proceed?.();
      }}
      onClose={() => leaving.reset?.()}
    />
  );
}

/**
 * The editing panel: floats up in the middle of wide screens, rises from the bottom on phones.
 * A native modal <dialog>, so focus stays inside and Esc closes it. Every sheet holds typed input
 * or something shown once, so a press outside it never closes it: only Esc, the close button and
 * the content's own buttons do. While the content holds a guard (`useSheetGuard`), Esc, the close
 * button and leaving the page ask first.
 */
export function Sheet({
  open,
  title,
  subtitle,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  /** What closing would lose. A ref: the handlers below must not wait for a render to know. */
  const reason = useRef<string | null>(null);
  /** The same, for showing the question about leaving the page. */
  const [guarded, setGuarded] = useState<string | null>(null);
  /** What closing would lose, while the person is being asked. */
  const [asking, setAsking] = useState<string | null>(null);
  // A sheet shown outside any router has no page to leave.
  const routed = useRouter({ warn: false }) != null;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // showModal() gives the focus to the first thing that takes it, the close button: typing
      // goes nowhere and Space or Enter closes the sheet. With a keyboard and mouse the first
      // field gets it instead; on a phone that would pop the keyboard up over the sheet. Closing
      // still returns the focus to what opened the sheet: the dialog remembered it on opening.
      if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
        firstField(dialog)?.focus();
      }
    }
    if (!open && dialog.open) dialog.close();
    if (!open) setAsking(null);
  }, [open]);

  const guard = useCallback((text: string) => {
    reason.current = text;
    setGuarded(text);
    return () => {
      if (reason.current !== text) return;
      reason.current = null;
      setGuarded(null);
    };
  }, []);

  function dismiss() {
    if (reason.current) setAsking(reason.current);
    else onClose();
  }

  return (
    <>
      <dialog
        ref={ref}
        className="sheet"
        aria-labelledby={titleId}
        onClose={(event) => {
          // A dialog inside the content closing is not this one closing.
          if (event.target !== event.currentTarget) return;
          // The browser can close a dialog without asking (Esc again right after a refused Esc):
          // a guarded sheet comes back up and asks.
          if (reason.current) {
            event.currentTarget.showModal();
            setAsking(reason.current);
          } else onClose();
        }}
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          dismiss();
        }}
      >
        {open ? (
          <GuardContext value={guard}>
            <div className="sheet-inner">
              <div className="sheet-head">
                <div>
                  <h2 id={titleId}>{title}</h2>
                  {subtitle ? <p>{subtitle}</p> : null}
                </div>
                <button type="button" className="sheet-close" aria-label="关闭" onClick={dismiss}>
                  <Icon name="close" />
                </button>
              </div>
              {children}
            </div>
          </GuardContext>
        ) : null}
      </dialog>
      <ConfirmDialog
        open={asking !== null}
        title="确定关闭吗？"
        body={asking}
        confirmLabel="关闭"
        onConfirm={() => {
          setAsking(null);
          onClose();
        }}
        onClose={() => setAsking(null)}
      />
      {guarded && routed ? <LeaveGuard reason={guarded} onLeave={onClose} /> : null}
    </>
  );
}

/** A labelled form row: small label above the control. */
export function Field({
  label,
  htmlFor,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      {htmlFor ? (
        <label className="field-label" htmlFor={htmlFor}>
          {label}
        </label>
      ) : (
        <span className="field-label">{label}</span>
      )}
      {children}
    </div>
  );
}

/** An on/off switch row. */
export function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="switch-row"
      onClick={() => onChange(!checked)}
    >
      <span>{label}</span>
      <span className="switch" aria-hidden="true" />
    </button>
  );
}
