import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { focusWhenExposed } from "../lib/focus";
import { useAsyncAction, type AsyncActionOptions } from "../hooks/useAsyncAction";
import { Button, type ButtonSize, type ButtonVariant } from "./Button";
import styles from "./ConfirmAction.module.css";

/**
 * 行内二次确认，取代原生 confirm()。
 *
 * 审计结论：老代码同时存在原生 confirm（6 处）、prompt、alert 和优雅的行内
 * 二次确认四种方式。原生弹窗会阻塞主线程、样式不可控、移动端表现不一致，
 * 而且和页面的视觉体系完全脱节。这里把老代码里做得好的那一种固化下来：
 * 第一次点击把按钮变成「确认…？」，再点一次才真正执行。
 *
 * 比弹窗轻的代价是「误触发」风险，所以：
 *   - 超时自动撤防（默认 4 秒，有一条走完的倒计时细线）
 *   - 失焦、按 Esc 立即撤防
 *   - 破坏性操作用 danger 变体，撤防态和待确认态视觉必须不同
 *   - 执行阶段走 useAsyncAction，天然防连点
 */

export interface ConfirmActionProps {
  /** 平时的按钮文案。 */
  label: ReactNode;
  /** 待确认时的文案，应当把后果说清楚，例如「确认删除？」。 */
  confirmLabel: ReactNode;
  onConfirm: () => Promise<unknown> | unknown;
  /** 平时的按钮变体。 */
  variant?: ButtonVariant | undefined;
  /** 待确认时的按钮变体，默认 danger。 */
  confirmVariant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  disabled?: boolean | undefined;
  /** 自动撤防时间（毫秒），传 0 表示不自动撤防。 */
  timeout?: number | undefined;
  loadingLabel?: ReactNode | undefined;
  actionOptions?: AsyncActionOptions<unknown> | undefined;
  /**
   * 挂载时直接处于待确认态并自动聚焦。
   *
   * 用于「破坏性操作是从菜单里选进来的」这种场景：第一次点击已经发生在菜单项上，
   * 行内再要求点两次就变成三步。撤防的全部保护（倒计时、Esc、失焦、点外部）
   * 一条不减，所以它不是「少一道确认」，只是把已经发生的那一次点击算进来。
   */
  autoArm?: boolean | undefined;
  /**
   * 待确认态刚建立的这段时间里忽略确认点击（毫秒，0 = 不设防）。
   *
   * 为什么需要：行内二次确认的「两次点击」在**同一个手势**里也能凑齐——
   * 一次快速双击（两下相隔 60–150ms）第一下布防、第二下就确认了，
   * 于是这道确认在双击面前等于不存在。站长后台的删除账号会连同该账号的
   * 全部任务、媒体与导出文件一起清掉且不可撤销，不能靠「用户不会双击」兜底。
   *
   * 默认 0：其余页面的行为一行不变。破坏性操作显式传一个大于常见双击间隔的值。
   * 被挡下的那一次点击**不撤防**——按钮仍然停在「确认」，用户再点一次就成，
   * 不会变成「点了没反应还退回去了」。
   */
  armDwellMs?: number | undefined;
  /** 撤防时回调。调用方用它把「删除中」这类行状态收回去。 */
  onDisarm?: (() => void) | undefined;
}

export function ConfirmAction({
  label,
  confirmLabel,
  onConfirm,
  variant = "ghost",
  confirmVariant = "danger",
  size = "md",
  disabled = false,
  timeout = 4000,
  loadingLabel,
  actionOptions,
  autoArm = false,
  armDwellMs = 0,
  onDisarm,
}: ConfirmActionProps) {
  const [armed, setArmed] = useState(autoArm);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  // 布防的时刻。用 ref 而不是 state：同一帧内连发的第二次点击读不到新 state。
  const armedAt = useRef(autoArm ? Date.now() : 0);

  // 从菜单选进来时焦点还在触发按钮上（Radix 会还原），必须主动接过来，
  // 否则键盘用户按 Enter 会再次打开菜单而不是确认。
  useEffect(() => {
    if (!autoArm) return;
    // 不能同步聚焦：触发它的菜单还在做关闭动画，这期间 Radix 给页面主体挂着
    // aria-hidden，焦点落进去会被浏览器判为「隐藏的焦点」。
    return focusWhenExposed(() => buttonRef.current);
  }, [autoArm]);

  const action = useAsyncAction(
    async () => {
      const result = await onConfirm();
      setArmed(false);
      return result;
    },
    actionOptions ?? {},
  );

  const disarm = useCallback(() => {
    setArmed(false);
    onDisarm?.();
  }, [onDisarm]);

  useEffect(() => {
    if (!armed || timeout <= 0) return;
    const timer = window.setTimeout(disarm, timeout);
    return () => window.clearTimeout(timer);
  }, [armed, timeout, disarm]);

  useEffect(() => {
    if (!armed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") disarm();
    };
    // 点到别处也撤防：待确认状态不应该跨越用户的注意力转移而存活。
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) disarm();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [armed, disarm]);

  return (
    <span
      ref={wrapRef}
      className={styles.wrap}
      style={{ "--confirm-timeout": `${timeout}ms` } as CSSProperties}
    >
      <Button
        ref={buttonRef}
        variant={armed ? confirmVariant : variant}
        size={size}
        disabled={disabled}
        loading={action.pending}
        {...(loadingLabel === undefined ? {} : { loadingLabel })}
        onClick={() => {
          if (!armed) {
            armedAt.current = Date.now();
            setArmed(true);
            return;
          }
          // 双击的第二下落在这里。停在待确认态，不执行、也不撤防。
          if (armDwellMs > 0 && Date.now() - armedAt.current < armDwellMs) return;
          void action.run();
        }}
        onBlur={() => {
          if (armed) disarm();
        }}
      >
        {armed ? confirmLabel : label}
      </Button>
      {armed && !action.pending && timeout > 0 ? (
        <span className={styles.countdown} aria-hidden="true" />
      ) : null}
      {/* 状态变化必须被读屏软件念出来，否则键盘用户不知道按钮语义已经变了。 */}
      <span
        aria-live="polite"
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          overflow: "hidden",
          clip: "rect(0 0 0 0)",
          whiteSpace: "nowrap",
        }}
      >
        {armed ? "请再点一次确认，或按 Esc 取消" : ""}
      </span>
    </span>
  );
}
