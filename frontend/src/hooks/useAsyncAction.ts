import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useToastOptional } from "../components/Toast";

/**
 * 异步操作的统一入口。
 *
 * 审计结论：老代码有 16 处异步处理器完全没有防重复点击保护，其中管理后台的
 * 账号操作（含重置密码）连点会产生多个并发危险请求。所有触发网络请求的按钮
 * 都必须走这条路径，不要再在页面里各写各的 `let busy = false`。
 *
 * 三件事：
 *   1. in-flight 互斥（用 ref 同步判定，React 状态更新是异步的，靠 state 挡不住连点）
 *   2. 错误捕获（不让 unhandled rejection 冒到 window）
 *   3. 结果反馈（有 ToastProvider 就自动发 toast，没有就静默）
 */

export interface AsyncActionOptions<TResult> {
  /** 成功后的 toast 文案。省略则不提示。 */
  successMessage?: string | ((result: TResult) => string) | undefined;
  /** 失败后的 toast 文案。省略则用错误自身的信息。 */
  errorMessage?: string | ((error: unknown) => string) | undefined;
  onSuccess?: ((result: TResult) => void) | undefined;
  onError?: ((error: unknown) => void) | undefined;
  /** 关掉自动 toast，由调用方自行反馈。 */
  silent?: boolean | undefined;
}

export interface AsyncActionState<TArgs extends unknown[], TResult> {
  run: (...args: TArgs) => Promise<TResult | undefined>;
  pending: boolean;
  error: unknown;
  reset: () => void;
  /** 直接摊到 <Button {...action.buttonProps}>，省得每处都手写 loading/onClick。 */
  buttonProps: { loading: boolean; onClick: () => void };
}

/** 把任意抛出物变成一句可读的中文提示。 */
export function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "操作失败，请稍后重试";
}

export function useAsyncAction<TArgs extends unknown[], TResult>(
  action: (...args: TArgs) => Promise<TResult>,
  options: AsyncActionOptions<TResult> = {},
): AsyncActionState<TArgs, TResult> {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const toast = useToastOptional();

  // 同步互斥闸：点击在同一帧内连发时，state 还没更新，只有 ref 拦得住。
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 回调放进 ref，避免调用方每次渲染传新函数导致 run 的身份变化。
  const latest = useRef({ action, options });
  latest.current = { action, options };

  const run = useCallback(
    async (...args: TArgs): Promise<TResult | undefined> => {
      if (inFlight.current) return undefined;
      inFlight.current = true;
      setPending(true);
      setError(null);
      const { action: fn, options: opts } = latest.current;
      try {
        const result = await fn(...args);
        if (mounted.current) setPending(false);
        opts.onSuccess?.(result);
        if (!opts.silent && opts.successMessage !== undefined) {
          const text =
            typeof opts.successMessage === "function"
              ? opts.successMessage(result)
              : opts.successMessage;
          toast?.success(text);
        }
        return result;
      } catch (caught) {
        if (mounted.current) {
          setPending(false);
          setError(caught);
        }
        opts.onError?.(caught);
        if (!opts.silent) {
          const text =
            typeof opts.errorMessage === "function"
              ? opts.errorMessage(caught)
              : (opts.errorMessage ?? describeError(caught));
          toast?.error(text);
        }
        return undefined;
      } finally {
        inFlight.current = false;
      }
    },
    [toast],
  );

  const reset = useCallback(() => setError(null), []);

  const buttonProps = useMemo(
    () => ({
      loading: pending,
      onClick: () => {
        void (run as (...args: unknown[]) => Promise<unknown>)();
      },
    }),
    [pending, run],
  );

  return { run, pending, error, reset, buttonProps };
}

/**
 * `useAsyncAction` 的非 React 版本：给同一个异步函数加互斥闸。
 *
 * 用于 React 之外的地方（事件订阅、轮询回调）。在飞行中重复调用直接返回
 * undefined，不会排队也不会并发。
 */
export function withBusy<TArgs extends unknown[], TResult>(
  action: (...args: TArgs) => Promise<TResult>,
): (...args: TArgs) => Promise<TResult | undefined> {
  let busy = false;
  return async (...args: TArgs): Promise<TResult | undefined> => {
    if (busy) return undefined;
    busy = true;
    try {
      return await action(...args);
    } finally {
      busy = false;
    }
  };
}
