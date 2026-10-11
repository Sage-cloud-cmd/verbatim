// Small element builders for the in-page UI. Everything is created with `createElement` and text
// nodes: nothing from the server or the page is ever parsed as HTML.

type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { class?: string; text?: string; title?: string; attrs?: Record<string, string> } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.class) node.className = props.class;
  if (props.title) node.title = props.title;
  if (props.text !== undefined) node.textContent = props.text;
  for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value);
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

/**
 * A button that only answers the person: the host page can dispatch synthetic clicks at anything
 * it can reach, so untrusted events are ignored.
 */
export function button(
  label: string,
  onClick: (event: MouseEvent) => void,
  options: { class?: string; disabled?: boolean; title?: string } = {},
): HTMLButtonElement {
  const node = h("button", {
    class: options.class ?? "btn",
    text: label,
    ...(options.title ? { title: options.title } : {}),
  });
  node.type = "button";
  node.disabled = options.disabled ?? false;
  node.addEventListener("click", (event) => {
    if (!event.isTrusted || node.disabled) return;
    // A mouse click leaves focus on the page, so its own keys (space to pause) keep working.
    if (event.detail > 0) node.blur();
    onClick(event);
  });
  return node;
}

/** Calls `run` only for events the person caused. */
export function trusted<E extends Event>(run: (event: E) => void): (event: E) => void {
  return (event) => {
    if (event.isTrusted) run(event);
  };
}

const SVG = "http://www.w3.org/2000/svg";

/**
 * The Verbatim mark (时间环), the same drawing as the website's `Logo`: a glass ring, a stretch of
 * progress and the playhead on a tile. Colours come from `--logo-*` in styles.ts.
 */
export function logoMark(className: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", `logo ${className}`);
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("aria-hidden", "true");
  const shape = (tag: string, attrs: Record<string, string>) => {
    const node = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    svg.append(node);
  };
  shape("rect", { class: "logo-tile", width: "100", height: "100", rx: "22.9" });
  shape("circle", { class: "logo-ring", cx: "50", cy: "50", r: "26" });
  shape("circle", { class: "logo-edge", cx: "50", cy: "50", r: "32.5" });
  shape("circle", { class: "logo-edge", cx: "50", cy: "50", r: "19.5" });
  shape("path", { class: "logo-arc", d: "M50 24A26 26 0 0 1 74.46 41.19" });
  shape("circle", { class: "logo-head", cx: "74.46", cy: "41.19", r: "9.1" });
  shape("circle", { class: "logo-dot", cx: "74.46", cy: "41.19", r: "3.4" });
  return svg;
}
