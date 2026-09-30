// The looping demo beside the sign-in card: progress runs to 100%, timestamped lines type in,
// the teal reading highlight follows them, then a note point appears. With reduced motion only
// the final frame is shown.
import { useEffect, useState } from "react";
import { Icon } from "../../components/Icon";
import { useReducedMotion } from "../../lib/useMediaQuery";

const LINES = [
  ["00:01", "今天我们讲线性代数里最重要的一个概念：特征值和特征向量。"],
  ["00:46", "方向不变、只被拉伸的向量，就叫做这个变换的特征向量。"],
  ["01:32", "沿着这条对角线的向量，变换后仍在这条线上，拉伸倍数是三。"],
] as const;

const TICK_MS = 350;
const TICKS = 40;
const READY_AT = 12; // progress reaches 100%
const LINE_EVERY = 5; // ticks between lines
const NOTE_AT = 30; // the note point appears and the highlight settles on 00:46
const TYPED_BY = 28;

export function TranscriptDemo() {
  const reduced = useReducedMotion();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (reduced) return;
    const timer = window.setInterval(() => setTick((t) => (t + 1) % TICKS), TICK_MS);
    return () => window.clearInterval(timer);
  }, [reduced]);

  const now = reduced ? TICKS - 1 : tick;
  const progress = Math.min(100, Math.round((now / READY_AT) * 100));
  const ready = progress >= 100;
  const shown =
    now < READY_AT ? 0 : Math.min(LINES.length, Math.floor((now - READY_AT) / LINE_EVERY) + 1);
  const active = now >= NOTE_AT ? 1 : shown - 1;
  const noted = now >= NOTE_AT;

  return (
    <div className="demo" aria-hidden="true">
      <div className="demo-head">
        <span className="demo-title">【线性代数】特征值与特征向量的几何意义</span>
        <span className="demo-chip" data-ready={ready}>
          <Icon name={ready ? "check" : "graphic_eq"} />
          {ready ? "已转录" : `转录中 ${progress}%`}
        </span>
      </div>
      <div className="demo-bar" data-ready={ready}>
        <div style={{ width: `${progress}%` }} />
      </div>
      <div className="demo-lines">
        {LINES.map(([ts, text], i) => {
          const visible = i < shown;
          const typing = visible && i === shown - 1 && now < TYPED_BY && !reduced;
          const chars = typing
            ? Math.min(
                text.length,
                Math.round(((now - READY_AT - i * LINE_EVERY + 1) / LINE_EVERY) * text.length),
              )
            : text.length;
          return (
            <div key={ts} className="demo-line" data-visible={visible} data-active={i === active}>
              <span className="demo-ts">{ts}</span>
              <span className="demo-text">
                {text.slice(0, Math.max(0, chars))}
                {typing && chars < text.length ? <span className="demo-caret" /> : null}
              </span>
            </div>
          );
        })}
      </div>
      <div className="demo-note" data-visible={noted}>
        <Icon name="auto_awesome" />
        <span>
          <b>笔记要点</b>　特征向量：变换后方向不变、只被拉伸的向量{" "}
          <span className="demo-note-ts">00:46</span>
        </span>
      </div>
    </div>
  );
}
