import * as RadixDialog from "@radix-ui/react-dialog";
import type { ReactNode, RefObject } from "react";

import { cx } from "../lib/cx";
import styles from "./Dialog.module.css";

/**
 * 模态对话框。
 *
 * 审计结论：老代码有 4 处各写各的焦点陷阱，其中扩展弹窗完全没有焦点陷阱；
 * 另有两个「锁滚动」的类名在 CSS 里根本没有对应规则，等于写了没生效。
 *
 * 这里把这些统一交给 Radix：焦点陷阱、Esc 关闭、点遮罩关闭、关闭后焦点还原、
 * body 锁滚动（Radix 内部用 react-remove-scroll，并在 body 上打
 * data-scroll-locked，global.css 里另有一条兜底规则）。
 * 本组件只负责视觉与进出场动画，不重新实现任何行为。
 */

export interface DialogProps {
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** 非受控用法：把触发元素传进来，焦点还原由 Radix 自动处理。 */
  trigger?: ReactNode | undefined;
  title: ReactNode;
  /** 说明文字。省略时会自动加 aria-describedby={undefined}，避免 Radix 告警。 */
  description?: ReactNode | undefined;
  children?: ReactNode | undefined;
  footer?: ReactNode | undefined;
  size?: "sm" | "md" | "lg" | undefined;
  /** 关掉「点遮罩关闭」。用于不能误关的破坏性流程。 */
  dismissible?: boolean | undefined;
  returnFocusRef?: RefObject<HTMLElement | null> | undefined;
  onOpenAutoFocus?: ((event: Event) => void) | undefined;
}

export function Dialog({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  children,
  footer,
  size = "md",
  dismissible = true,
  returnFocusRef,
  onOpenAutoFocus,
}: DialogProps) {
  return (
    <RadixDialog.Root
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
    >
      {trigger ? <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger> : null}
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={styles.overlay} />
        <RadixDialog.Content
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={returnFocusRef ? (event) => {
            event.preventDefault();
            returnFocusRef.current?.focus();
          } : undefined}
          className={cx(styles.content, styles[size])}
          // 没有说明文字时必须显式清掉 aria-describedby，否则 Radix 会指向一个
          // 不存在的节点并在控制台告警。有说明时交给 Radix 自己接。
          {...(description === undefined
            ? { "aria-describedby": undefined as string | undefined }
            : {})}
          onPointerDownOutside={(event) => {
            if (!dismissible) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (!dismissible) event.preventDefault();
          }}
        >
          <div className={styles.header}>
            <div className={styles.heading}>
              <RadixDialog.Title className={styles.title}>{title}</RadixDialog.Title>
              {description !== undefined ? (
                <RadixDialog.Description className={styles.description}>
                  {description}
                </RadixDialog.Description>
              ) : null}
            </div>
            <RadixDialog.Close className={styles.close} aria-label="关闭">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M4 4l8 8m0-8l-8 8"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            </RadixDialog.Close>
          </div>
          {children ? <div className={styles.bodyArea}>{children}</div> : null}
          {footer ? <div className={styles.footer}>{footer}</div> : null}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/** 需要更自由的结构时直接用底层原语，但样式仍应复用上面的类。 */
export const DialogPrimitive = RadixDialog;
export const DialogClose = RadixDialog.Close;
