import { createElement, type ReactNode } from "react";
import { unreadBadge } from "./presentation.ts";

export function NotificationTrigger({ role, unread, onClick, className, badgeClassName, children }: {
  role?: string | undefined;
  unread: number;
  onClick?: (() => void) | undefined;
  className?: string | undefined;
  badgeClassName?: string | undefined;
  children?: ReactNode;
}) {
  if (role !== "admin") return null;
  const badge = unreadBadge(unread);
  return createElement("button", {
    type: "button", className, onClick,
    "aria-label": `通知，${unread} 条未读`, "aria-haspopup": "dialog",
  }, children, badge === null ? null : createElement("span", { className: badgeClassName, "aria-hidden": true }, badge));
}
