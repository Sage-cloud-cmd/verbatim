import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../../components/Icon";
import { thinkingTitle } from "../../lib/format";
import { useReveal } from "../../lib/useReveal";

/**
 * How much of the thinking is on the page while the model thinks. The panel shows five lines and
 * its text changes twenty times a second; laying all forty thousand characters out each time is
 * what the page would otherwise spend those seconds on.
 */
const RECENT_CHARS = 4_000;

/**
 * Where the recent part of `text` begins: `RECENT_CHARS` from the end, moved on to the start of a
 * line when one is near, so that most of the part is always left.
 */
function recentFrom(text: string): number {
  const cut = text.length - RECENT_CHARS;
  if (cut <= 0) return 0;
  const line = text.indexOf("\n", cut);
  if (line !== -1 && line - cut < RECENT_CHARS / 4) return line + 1;
  // No line starts near: at least not between the two halves of an emoji.
  const code = text.charCodeAt(cut);
  return code >= 0xdc00 && code <= 0xdfff ? cut + 1 : cut;
}

/**
 * The model's thinking while notes are generated, greyed out under the progress card. Open while
 * the model thinks, showing its latest lines; folded once the notes start, with how much it
 * thought. Either way the person can open or fold it; that choice lasts until the phase changes.
 * While it thinks only the recent part is on the page; all of it is there once it is done.
 */
export function Thinking({ text, done }: { text: string; done: boolean }) {
  const [choice, setChoice] = useState<{ done: boolean; open: boolean } | null>(null);
  const open = choice !== null && choice.done === done ? choice.open : !done;
  const revealed = useReveal(text) ?? "";
  const body = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  // Where the part on the page starts. It moves on only while the newest lines are followed, so
  // nothing shifts under a person who has scrolled up to read.
  const from = useRef(0);
  if (done) from.current = 0;
  else if (following.current || from.current > revealed.length) from.current = recentFrom(revealed);
  // Blank lines between paragraphs would take up most of the few lines on show.
  const shown = revealed
    .slice(from.current)
    .replace(/\n\s*\n/g, "\n")
    .replace(/^\s*\n/, "");
  const title = useMemo(() => thinkingTitle(text, done), [text, done]);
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
        <span>{title}</span>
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
