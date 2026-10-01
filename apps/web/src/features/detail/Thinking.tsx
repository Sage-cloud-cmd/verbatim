import { useId, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../../components/Icon";
import { thinkingTitle } from "../../lib/format";
import { useReveal } from "../../lib/useReveal";

/**
 * The model's thinking while notes are generated, greyed out under the progress card. Open while
 * the model thinks, showing its latest lines; folded once the notes start, with how much it
 * thought. Either way the person can open or fold it; that choice lasts until the phase changes.
 */
export function Thinking({ text, done }: { text: string; done: boolean }) {
  const [choice, setChoice] = useState<{ done: boolean; open: boolean } | null>(null);
  const open = choice !== null && choice.done === done ? choice.open : !done;
  // Blank lines between paragraphs would take up most of the few lines on show.
  const shown = (useReveal(text) ?? "").replace(/\n\s*\n/g, "\n");
  const body = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const id = useId();

  // Keep the newest lines in view, unless the person has scrolled up to read.
  useLayoutEffect(() => {
    const el = body.current;
    if (open && shown !== "" && el && following.current) el.scrollTop = el.scrollHeight;
  }, [shown, open]);

  return (
    <div className="notes-thinking" data-done={done ? "" : undefined}>
      <button
        type="button"
        className="notes-thinking-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          following.current = true;
          setChoice({ done, open: !open });
        }}
      >
        <Icon name="expand_more" />
        <span>{thinkingTitle(text, done)}</span>
      </button>
      {open ? (
        <div
          ref={body}
          id={id}
          className="notes-thinking-body"
          onScroll={(e) => {
            const el = e.currentTarget;
            following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
          }}
        >
          {shown}
        </div>
      ) : null}
    </div>
  );
}
