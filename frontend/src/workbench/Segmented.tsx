/**
 * 分段筛选控件（带滑动指示块）。
 *
 * 键盘：左右方向键在选项间移动、Home/End 跳首尾，roving tabindex 保证
 * 整组只占一个 Tab 位。老代码的「全部」按钮挂着 aria-selected 却没有 role="tab"，
 * 而且 roving tabindex 漏了它，于是 tablist 里同时有多个可 Tab 的元素。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import styles from "./workbench.module.css";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  count: number;
}

export interface SegmentedProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: SegmentedProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  const firstPaint = useRef(true);

  // 指示块位置只能量出来（每个选项宽度随文案和计数变化）。
  // 药丸之间有间距、容器没有内边距，所以指示块直接对齐选项的 offsetLeft
  // ——它要和那一枚药丸的 2px 描边严丝合缝地重合。
  useLayoutEffect(() => {
    const active = buttons.current.get(value);
    if (!active) return;
    setThumb({ left: active.offsetLeft, width: active.offsetWidth });
  }, [value, options]);

  useEffect(() => {
    const onResize = () => {
      const active = buttons.current.get(value);
      if (active) setThumb({ left: active.offsetLeft, width: active.offsetWidth });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [value]);

  // 首帧不要让指示块从 0 滑过来。
  const instant = firstPaint.current;
  useEffect(() => {
    firstPaint.current = false;
  }, []);

  const move = (delta: number) => {
    const index = options.findIndex((option) => option.value === value);
    const next = options[(index + delta + options.length) % options.length];
    if (!next) return;
    onChange(next.value);
    buttons.current.get(next.value)?.focus();
  };

  return (
    <div className={styles.segmented} role="tablist" aria-label={ariaLabel} ref={containerRef}>
      {thumb ? (
        <span
          className={styles.segThumb}
          data-instant={instant ? "true" : undefined}
          style={{ width: thumb.width, transform: `translateX(${thumb.left}px)` }}
          aria-hidden="true"
        />
      ) : null}
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          className={styles.seg}
          /* 按下时整枚药丸压进纸里；降低动效下 global.css 靠 data-press 取消位移。 */
          data-press="lift"
          aria-selected={option.value === value}
          tabIndex={option.value === value ? 0 : -1}
          ref={(node) => {
            if (node) buttons.current.set(option.value, node);
            else buttons.current.delete(option.value);
          }}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" || event.key === "ArrowDown") {
              event.preventDefault();
              move(1);
            } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
              event.preventDefault();
              move(-1);
            } else if (event.key === "Home") {
              event.preventDefault();
              const first = options[0];
              if (first) {
                onChange(first.value);
                buttons.current.get(first.value)?.focus();
              }
            } else if (event.key === "End") {
              event.preventDefault();
              const last = options[options.length - 1];
              if (last) {
                onChange(last.value);
                buttons.current.get(last.value)?.focus();
              }
            }
          }}
        >
          {option.label} <em className="mono">{option.count}</em>
        </button>
      ))}
    </div>
  );
}
