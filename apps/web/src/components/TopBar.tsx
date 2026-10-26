// The iPadOS-style top bar: three floating glass pieces. Left: the wordmark, or a page's back
// button. Middle: the section tabs. Right: the page's own actions, then the avatar menu.
// Pages put their pieces in through portals (<TopBarBack>, <TopBarActions>, <TopBarMenu>), so
// the bar never re-renders a page and a page's buttons keep their own state.
import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import type { Me } from "@verbatim/contract";
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  use,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { type BackTarget, backFrom, lastUsedLibrary } from "../features/library/returnTo";
import { Icon } from "./Icon";
import { Logo } from "./Logo";
import { Menu, MenuItem } from "./Menu";

type Slots = {
  left: HTMLElement | null;
  actions: HTMLElement | null;
  menu: HTMLElement | null;
};
const SlotsContext = createContext<Slots>({ left: null, actions: null, menu: null });

type Section = "library" | "settings" | "admin";
function sectionOf(pathname: string): Section {
  if (pathname.startsWith("/settings") || pathname.startsWith("/connect")) return "settings";
  if (pathname.startsWith("/admin")) return "admin";
  return "library";
}

export const initialOf = (me: Pick<Me, "name" | "email"> | undefined) =>
  (me?.name.trim() || me?.email || "?").slice(0, 1).toUpperCase();

export function TopBar({
  me,
  onSignOut,
  children,
}: {
  me: Me | undefined;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [left, setLeft] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const section = useRouterState({ select: (s) => sectionOf(s.location.pathname) });
  const inLibrary = useRouterState({ select: (s) => s.location.pathname === "/" });
  const rightRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const accountId = useId();
  const moreId = useId();
  const name = me?.name.trim() || me?.email || "";

  return (
    <SlotsContext value={{ left, actions, menu }}>
      <header className="topbar">
        <div className="tb-left glass" ref={setLeft}>
          <Link to="/" className="tb-wordmark">
            <Logo />
            Verbatim
          </Link>
        </div>

        <nav className="tb-nav glass" aria-label="主导航">
          {/* From another page it leads back to the category and order last used; on the library itself it starts over with all of it. */}
          <Link
            to="/"
            search={inLibrary ? {} : lastUsedLibrary()}
            className="tb-tab"
            data-active={section === "library"}
          >
            视频库
          </Link>
          <Link to="/settings" className="tb-tab" data-active={section === "settings"}>
            设置
          </Link>
          {me?.role === "admin" ? (
            <Link to="/admin" className="tb-tab" data-active={section === "admin"}>
              管理
            </Link>
          ) : null}
        </nav>

        <div className="tb-right glass" ref={rightRef}>
          <span className="tb-actions" ref={setActions} />
          <span className="tb-sep" />
          <button
            type="button"
            className="tb-me"
            popoverTarget={accountId}
            title={name}
            aria-label={`账号：${name}`}
          >
            <span className="avatar">{initialOf(me)}</span>
          </button>
        </div>
        <Menu id={accountId} anchor={rightRef}>
          <span className="menu-title" title={name}>
            {name}
          </span>
          <span className="menu-sep" />
          <MenuItem icon="logout" onSelect={onSignOut}>
            退出
          </MenuItem>
        </Menu>

        <button
          type="button"
          ref={moreRef}
          className="tb-more glass"
          popoverTarget={moreId}
          aria-label="更多"
          title="更多"
        >
          <Icon name="more_horiz" />
        </button>
        <Menu id={moreId} anchor={moreRef}>
          <span className="tb-menu-slot" ref={setMenu} />
          <span className="menu-sep" />
          <MenuItem icon="logout" onSelect={onSignOut}>
            退出（{name}）
          </MenuItem>
        </Menu>
      </header>
      {children}
    </SlotsContext>
  );
}

/** Goes where a back target leads (see `backFrom`). */
export function goBack(
  router: ReturnType<typeof useRouter>,
  target: BackTarget,
  options: { ignoreBlocker?: boolean } = {},
): void {
  if (target.kind === "history") router.history.back(options);
  else if (target.kind === "series")
    void router.navigate({ to: "/series/$id", params: { id: target.id }, ...options });
  else void router.navigate({ to: "/", search: target.search, ...options });
}

/**
 * Leaves for the library the way the back arrow does: back in history when the library is the
 * page before this one (same category, order, search and scroll), else to the library in the
 * category and order last used.
 */
export function useLeaveForLibrary(): () => void {
  const router = useRouter();
  return () => {
    const target = backFrom(router.state.location.state.__TSR_index);
    goBack(router, target);
  };
}

/**
 * Replaces the wordmark with a back button to the library, or, on the page of a part of a series
 * (`series`), to that series' page.
 */
export function TopBarBack({ label, series }: { label: string; series?: string | null }) {
  const { left } = use(SlotsContext);
  const router = useRouter();
  const index = useRouterState({ select: (s) => s.location.state.__TSR_index });
  if (!left) return null;
  const target = backFrom(index, series);
  // A link, so it can still be opened in a new tab; a plain click goes back when it can.
  const onClick = (event: MouseEvent) => {
    if (target.kind !== "history") return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    router.history.back();
  };
  const arrow = <Icon name="chevron_left" />;
  return createPortal(
    series ? (
      <Link
        to="/series/$id"
        params={{ id: series }}
        className="tb-back"
        aria-label={label}
        title={label}
        onClick={onClick}
      >
        {arrow}
      </Link>
    ) : (
      <Link
        to="/"
        search={target.kind === "library" ? target.search : {}}
        className="tb-back"
        aria-label={label}
        title={label}
        onClick={onClick}
      >
        {arrow}
      </Link>
    ),
    left,
  );
}

/** The page's own buttons, left of the avatar (wide screens). */
export function TopBarActions({ children }: { children: ReactNode }) {
  const { actions } = use(SlotsContext);
  return actions ? createPortal(children, actions) : null;
}

/** The same actions as menu items; on phones they replace the avatar with a "more" menu. */
export function TopBarMenu({ children }: { children: ReactNode }) {
  const { menu } = use(SlotsContext);
  return menu ? createPortal(children, menu) : null;
}
