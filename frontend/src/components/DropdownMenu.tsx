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

/**
 * 单选组：用于「跟随系统 / 浅色 / 深色」这类互斥选项。
 * 选中态由 Radix 写成 aria-checked，读屏软件会念出来；勾选图标只是补充。
 * 选中后菜单不关闭（`onSelect` 阻止默认），因为用户常常要连着试两下再决定。
 */
export function DropdownMenuRadioGroup({
  value,
  onValueChange,
  children,
}: {
  value: string;
  onValueChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <Radix.RadioGroup value={value} onValueChange={onValueChange}>
      {children}
    </Radix.RadioGroup>
  );
}

export function DropdownMenuRadioItem({
  value,
  children,
  closeOnSelect = false,
}: {
  value: string;
  children: ReactNode;
  /**
   * 选中后关掉菜单。默认 false（连着试两下再决定，例如主题）。
   * 「翻译目标语言」这类**选完就要接着点别的按钮**的场景传 true，
   * 否则菜单挡在翻译按钮上面，用户还要先按一次 Esc。
   */
  closeOnSelect?: boolean | undefined;
}) {
  return (
    <Radix.RadioItem
      value={value}
      className={styles.item}
      {...(closeOnSelect ? {} : { onSelect: (event) => event.preventDefault() })}
    >
      <span style={{ width: 16, display: "inline-flex", justifyContent: "center" }}>
        <Radix.ItemIndicator>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path
              d="M2 6.4l2.6 2.6L10 3.4"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </Radix.ItemIndicator>
      </span>
      {children}
    </Radix.RadioItem>
  );
}

/**
 * 勾选项：用于「完成时通知我」这类开关。
 * 与 RadioItem 一样，选中态由 Radix 写成 aria-checked，读屏会念「已勾选」；
 * 勾选后菜单不关闭——开关通常要连着看一眼状态说明再决定。
 */
export function DropdownMenuCheckboxItem({
  checked,
  disabled,
  onCheckedChange,
  children,
}: {
  checked: boolean;
  disabled?: boolean | undefined;
  onCheckedChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Radix.CheckboxItem
      checked={checked}
      {...(disabled === undefined ? {} : { disabled })}
      className={styles.item}
      onCheckedChange={onCheckedChange}
      onSelect={(event) => event.preventDefault()}
    >
      <span style={{ width: 16, display: "inline-flex", justifyContent: "center" }}>
        <Radix.ItemIndicator>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path
              d="M2 6.4l2.6 2.6L10 3.4"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </Radix.ItemIndicator>
      </span>
      {children}
    </Radix.CheckboxItem>
  );
}

export function DropdownMenuLabel({ children }: { children: ReactNode }) {
  return <Radix.Label className={styles.label}>{children}</Radix.Label>;
}

export function DropdownMenuSeparator() {
  return <Radix.Separator className={styles.separator} />;
}

export const DropdownMenuPrimitive = Radix;
