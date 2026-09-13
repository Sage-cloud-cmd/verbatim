/**
 * 数字滚动：百分比不硬跳，跟着进度条一起走。
 *
 * 与进度条共用同一个补间时长（调用方传 durationMs = 真实数据到达的节拍），
 * 于是「宽度、环弧、数字」三层是同一条曲线上的三个投影，不会各走各的。
 * 降低动效下直接显示终值。
 */
import { useEffect, useRef, useState } from "react";

export interface RollingNumberProps {
  value: number;
  durationMs: number;
}

export function RollingNumber({ value, durationMs }: RollingNumberProps) {
  const [display, setDisplay] = useState(value);
  const from = useRef(value);
  const frame = useRef(0);

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = from.current;
    if (reduce || start === value || durationMs <= 0) {
      from.current = value;
      setDisplay(value);
      return;
    }
    const startedAt = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - startedAt) / durationMs);
      const next = Math.round(start + (value - start) * k);
      setDisplay(next);
      from.current = next;
      if (k < 1) frame.current = requestAnimationFrame(step);
      else from.current = value;
    };
    frame.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame.current);
  }, [value, durationMs]);

  return <>{display}</>;
}
