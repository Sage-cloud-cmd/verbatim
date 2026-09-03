import * as Radix from "@radix-ui/react-dropdown-menu";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { cx } from "../lib/cx";
import styles from "./DropdownMenu.module.css";

/**
 * 下拉菜单。
 *
 * 方向键导航、Home/End、首字母跳转、Esc 关闭、关闭后焦点还原、点外部关闭
 * 全部由 Radix 提供，这里只负责视觉与进出场。老代码的菜单只能用鼠标点，
 * 键盘用户走不进去。
 */

export interface DropdownMenuProps {
  trigger: ReactNode;
  children: ReactNode;
  align?: "start" | "center" | "end" | undefined;
  side?: "top" | "right" | "bottom" | "left" | undefined;
  /** 与触发元素的间距，默认 6px。 */
  sideOffset?: number | undefined;
}

export function DropdownMenu({
  trigger,
  children,
  align = "start",
  side = "bottom",
  sideOffset = 6,
}: DropdownMenuProps) {
  return (
    <Radix.Root>
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          className={styles.content}
          align={align}
          side={side}
          sideOffset={sideOffset}
          collisionPadding={8}
        >
          {children}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

export interface DropdownMenuItemProps extends ComponentPropsWithoutRef<typeof Radix.Item> {
  /** 破坏性菜单项。用色 + 悬停底色双重区分，不只靠颜色。 */
  danger?: boolean | undefined;
}

export function DropdownMenuItem({ danger, className, ...rest }: DropdownMenuItemProps) {
  return <Radix.Item {...rest} className={cx(styles.item, danger && styles.danger, className)} />;
}

export function DropdownMenuLabel({ children }: { children: ReactNode }) {
  return <Radix.Label className={styles.label}>{children}</Radix.Label>;
}

export function DropdownMenuSeparator() {
  return <Radix.Separator className={styles.separator} />;
}

export const DropdownMenuPrimitive = Radix;
