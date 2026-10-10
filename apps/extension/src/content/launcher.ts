import type { Tone } from "../lib/labels";
import { h, logoMark } from "./dom";

/**
 * The small glass button docked at the right edge of a video page while the panel is closed. Its
 * label says where the video stands ("转文字", "转录 45%", "笔记"…); a click opens the panel and,
 * on a page that is not in Verbatim yet, hands it over (`Session.launch`).
 */
export function createLauncher(onOpen: () => void) {
  const label = h("span", { class: "label" });
  const dot = h("span", { class: "dot", attrs: { "aria-hidden": "true" } });
  const node = h(
    "button",
    { class: "launcher", attrs: { "aria-label": "打开 Verbatim" } },
    logoMark("mark"),
    label,
    dot,
  );
  node.type = "button";
  node.hidden = true;
  node.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    if (event.detail > 0) node.blur();
    onOpen();
  });

  return {
    node,
    /** Shows `text`, or hides the launcher with null. */
    show(state: { text: string; tone: Tone } | null): void {
      node.hidden = state === null;
      if (!state) return;
      label.textContent = state.text;
      node.dataset.tone = state.tone;
      node.title = `Verbatim：${state.text}`;
      dot.hidden = state.tone !== "accent";
    },
  };
}
