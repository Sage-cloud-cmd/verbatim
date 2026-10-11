import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { Icon, type IconName } from "./Icon";

/**
 * Without the Popover API (iOS before 17, Chromium before 114, Firefox before 125) no menu would
 * ever open. Those browsers get the polyfill, loaded only there; until it marks a menu open
 * (`.\:popover-open`), ui.css keeps every menu hidden. `elementPrototype`: where the browser
 * would have the API. Whether it was asked for is the answer; a polyfill that fails to load
 * leaves the menus as they were.
 */
export function ensurePopovers(elementPrototype: object, load: () => Promise<unknown>): boolean {
  if ("popover" in elementPrototype) return false;
  load().catch(() => undefined);
  return true;
}

if (typeof HTMLElement !== "undefined") {
  ensurePopovers(HTMLElement.prototype, () => import("@oddbird/popover-polyfill"));
}

/**
 * A glass menu on the popover API: a button with `popoverTarget={id}` opens it, a click outside
 * or Esc closes it. It drops 8px below `anchor`, right edges aligned.
 */
export function Menu({
  id,
  anchor,
  className,
  children,
}: {
  id: string;
  anchor: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const place = (event: Event) => {
      if ((event as ToggleEvent).newState !== "open") return;
      const box = anchor.current?.getBoundingClientRect();
      if (!box) return;
      menu.style.top = `${box.bottom + 8}px`;
      menu.style.right = `${Math.max(8, document.documentElement.clientWidth - box.right)}px`;
    };
    menu.addEventListener("beforetoggle", place);
    return () => menu.removeEventListener("beforetoggle", place);
  }, [anchor]);
  return (
    <div ref={ref} id={id} popover="auto" className={className ? `menu ${className}` : "menu"}>
      {children}
    </div>
  );
}

export function MenuItem({
  icon,
  danger = false,
  disabled = false,
  checked,
  onSelect,
  children,
}: {
  icon?: IconName;
  danger?: boolean;
  disabled?: boolean;
  /** One choice of several (a sort order): the current one gets a check after its name. */
  checked?: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={danger ? "menu-item danger" : "menu-item"}
      disabled={disabled}
      aria-pressed={checked}
      onClick={(event) => {
        event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
        onSelect();
      }}
    >
      {icon ? <Icon name={icon} /> : null}
      <span className="menu-item-label">{children}</span>
      {checked ? <Icon name="check" className="menu-check" /> : null}
    </button>
  );
}
