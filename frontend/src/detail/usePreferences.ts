/**
 * 偏好的 React 接线：等 `/api/me` 说清楚「现在是谁」之后再读写分区键。
 *
 * 为什么要等：分区键的后缀是 `:user:{id}`。在知道 id 之前就写，会先落一份
 * `:task:{id}` 的孤儿键，等 id 到了又写一份，同一个偏好在存储里出现两次，
 * 而且旧页面读到的是另一份。所以未就绪期间的写入先**缓存在 ref 里**，
 * 作用域一确定就一次性刷出去——用户在首屏 100ms 内点的那一下不会丢。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  discardLegacyPreferences,
  PARTITIONED_KEYS,
  PREFERENCE_DEFAULTS,
  readPreference,
  scopeFor,
  writePreference,
  type PreferenceBase,
  type PreferenceScope,
} from "./preferences";

export interface DetailPreferences {
  /** 作用域已确定、值已经从 localStorage 读回来了。 */
  ready: boolean;
  values: Record<PreferenceBase, string>;
  set: (base: PreferenceBase, value: string) => void;
}

const ALL_BASES = Object.values(PARTITIONED_KEYS);

export function useDetailPreferences(
  taskId: string,
  userId: string | null | undefined,
  /** `/api/me` 已经有结论（拿到用户或确认拿不到）。在此之前不确定作用域。 */
  identityResolved: boolean,
): DetailPreferences {
  const [scope, setScope] = useState<PreferenceScope>(null);
  const [values, setValues] = useState<Record<PreferenceBase, string>>(
    () => ({ ...PREFERENCE_DEFAULTS }),
  );
  const buffered = useRef(new Map<PreferenceBase, string>());

  useEffect(() => {
    if (!identityResolved) return;
    // 顺序很重要：先清掉可能属于上一个账号的全局旧键，再读本账号的键。
    discardLegacyPreferences();
    const next = scopeFor(userId, taskId);
    const loaded = { ...PREFERENCE_DEFAULTS };
    for (const base of ALL_BASES) {
      loaded[base] = readPreference(base, next);
    }
    // 未就绪期间用户已经改过的，以用户的操作为准，并立刻落盘。
    for (const [base, value] of buffered.current) {
      loaded[base] = value;
      writePreference(base, next, value);
    }
    buffered.current.clear();
    setScope(next);
    setValues(loaded);
  }, [identityResolved, userId, taskId]);

  const set = useCallback(
    (base: PreferenceBase, value: string) => {
      setValues((current) => (current[base] === value ? current : { ...current, [base]: value }));
      if (scope) writePreference(base, scope, value);
      else buffered.current.set(base, value);
    },
    [scope],
  );

  return useMemo(() => ({ ready: scope !== null, values, set }), [scope, values, set]);
}
