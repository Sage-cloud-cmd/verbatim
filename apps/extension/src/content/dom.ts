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
