// The iPadOS-style top bar: three floating glass pieces. Left: the wordmark, or a page's back
// button. Middle: the section tabs. Right: the page's own actions, then the avatar menu.
// Pages put their pieces in through portals (<TopBarBack>, <TopBarActions>, <TopBarMenu>), so
// the bar never re-renders a page and a page's buttons keep their own state.
// Where the server feeds a DeepTutor, the way into it sits after the tabs; where the bar has no
// room for it (phones, narrower windows on a page with actions) it is a menu item instead.
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate, useRouterState } from "@tanstack/react-router";
import type { Me } from "@verbatim/contract";
import { createContext, type ReactNode, use, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { deeptutorQuery } from "../api/queries";
import { Icon } from "./Icon";
import { Logo } from "./Logo";
import { Menu, MenuItem } from "./Menu";

type Slots = {
  left: HTMLElement | null;
  actions: HTMLElement | null;
  menu: HTMLElement | null;
};
const SlotsContext = createContext<Slots>({ left: null, actions: null, menu: null });

type Section = "library" | "settings" | "admin" | "deeptutor";
function sectionOf(pathname: string): Section {
  if (pathname.startsWith("/settings") || pathname.startsWith("/connect")) return "settings";
  if (pathname.startsWith("/admin")) return "admin";
  if (pathname.startsWith("/sso/")) return "deeptutor";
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
  const deeptutor = useQuery(deeptutorQuery).data?.enabled === true;
  const navigate = useNavigate();
  const rightRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const accountId = useId();
  const moreId = useId();
  const name = me?.name.trim() || me?.email || "";
  const deeptutorItem = deeptutor ? (
    <span className="tb-out-item">
      <MenuItem icon="school" onSelect={() => void navigate({ to: "/sso/deeptutor" })}>
        打开 DeepTutor
      </MenuItem>
      <span className="menu-sep" />
    </span>
  ) : null;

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
          <Link to="/" className="tb-tab" data-active={section === "library"}>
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
          {deeptutor ? (
            <Link
              to="/sso/deeptutor"
              className="tb-tab tb-out"
              data-active={section === "deeptutor"}
            >
              DeepTutor
              <Icon name="open_in_new" />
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
          {deeptutorItem}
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
          {deeptutorItem}
          <MenuItem icon="logout" onSelect={onSignOut}>
            退出（{name}）
          </MenuItem>
        </Menu>
      </header>
      {children}
    </SlotsContext>
  );
}

/** Replaces the wordmark with a back button. */
export function TopBarBack({ to, label }: { to: LinkProps["to"]; label: string }) {
  const { left } = use(SlotsContext);
  if (!left) return null;
  return createPortal(
    <Link to={to} className="tb-back" aria-label={label} title={label}>
      <Icon name="chevron_left" />
    </Link>,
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
