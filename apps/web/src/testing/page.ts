// A browser page for component tests under `bun test`: linkedom's DOM as the globals React needs,
// and React's `act` to render and settle. A test file opens the page before it imports anything
// that renders and closes it when it is done, so the stand-in globals never reach another file:
//
//   const page = await openPage();
//   afterAll(page.close);
//   const { Sheet } = await import(untyped("./Sheet.tsx"));
//
// tsconfig.node.json, which checks the tests, has no `jsx`, so a test cannot import a .tsx file
// (or a module that imports one) by name; `untyped()` keeps the path out of the type checker's
// sight and the test states the shape of what it gets.
import { act, createElement, Profiler, type ReactNode } from "react";

// This file is also checked by the app's tsconfig, which knows nothing of Bun.
declare const Bun: {
  resolveSync(specifier: string, from: string): string;
  fileURLToPath(url: URL): string;
};

type Linkedom = {
  parseHTML(html: string): { window: Window; document: Document; Event: typeof Event };
};

/**
 * linkedom is not a dependency of this workspace: this is the copy the extension's wxt installs.
 * Once apps/web lists it, a plain `import { parseHTML } from "linkedom"` replaces this.
 */
async function loadLinkedom(): Promise<Linkedom> {
  const extension = Bun.fileURLToPath(new URL("../../../extension/", import.meta.url));
  const wxt = Bun.resolveSync("wxt/package.json", extension);
  return (await import(Bun.resolveSync("linkedom", wxt))) as Linkedom;
}

/** A module path the type checker is not to follow, for `await import()` in a test. */
export const untyped = (path: string): string => path;

export type Mounted = {
  container: HTMLElement;
  render(node: ReactNode): Promise<void>;
  unmount(): Promise<void>;
};

export type Page = {
  window: Window;
  document: Document;
  /**
   * Renders into a fresh element. `onCommit` runs each time React has changed that element,
   * before effects: what a person could be shown in between, which a look after `act` would miss.
   */
  mount(node: ReactNode, onCommit?: (container: HTMLElement) => void): Promise<Mounted>;
  /** Dispatches a bubbling, cancelable event carrying `props`, and lets React settle. */
  fire(target: EventTarget, type: string, props?: Record<string, unknown>): Promise<Event>;
  /** Runs `change` (if any), then lets pending promises and the renders they cause finish. */
  settle(change?: () => void): Promise<void>;
  /**
   * Lets `ms` of fake time pass a frame at a time, settling after each; `tick` moves the test's
   * fake clock (`jest.advanceTimersByTime`).
   */
  elapse(ms: number, tick: (ms: number) => void): Promise<void>;
  /** `prefers-reduced-motion`, as `matchMedia` reports it from now on. */
  setReducedMotion(reduced: boolean): void;
  /** Unmounts everything and takes the stand-in globals away again. */
  close(): Promise<void>;
};

const FRAME_MS = 16;
let linkedom: Linkedom | null = null;

const pending = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

export async function openPage(): Promise<Page> {
  linkedom ??= await loadLinkedom();
  const dom = linkedom.parseHTML("<!doctype html><html><head></head><body></body></html>");
  const { window, document } = dom;
  const view = window as unknown as { HTMLElement: typeof HTMLElement } & Record<string, unknown>;

  // React decides at load whether the browser has `input` events by looking for this.
  (document as unknown as Record<string, unknown>).oninput = null;
  // linkedom has no <dialog>: enough of one for showModal(), close() and `open`.
  Object.defineProperties(view.HTMLElement.prototype, {
    open: {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute("open");
      },
    },
    showModal: {
      configurable: true,
      value(this: HTMLElement) {
        this.setAttribute("open", "");
      },
    },
    close: {
      configurable: true,
      value(this: HTMLElement) {
        if (!this.hasAttribute("open")) return;
        this.removeAttribute("open");
        this.dispatchEvent(new dom.Event("close"));
      },
    },
  });

  // The globals a browser would have. linkedom's `window` passes anything it lacks on to
  // `globalThis`, so what is set here is on `window` too. What they replace is kept for close().
  let reduced = false;
  let frames = 0;
  const frameTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const globals: Record<string, unknown> = {
    window,
    document,
    HTMLElement: view.HTMLElement,
    HTMLIFrameElement: view.HTMLIFrameElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    scrollTo() {},
    matchMedia: (query: string) => ({
      matches: query.includes("prefers-reduced-motion") ? reduced : false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }),
    // Frames ride on timers, so a test's fake clock moves them too.
    requestAnimationFrame: (callback: (now: number) => void) => {
      const id = ++frames;
      const timer = setTimeout(() => {
        frameTimers.delete(id);
        callback(performance.now());
      }, FRAME_MS);
      frameTimers.set(id, timer);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      clearTimeout(frameTimers.get(id));
      frameTimers.delete(id);
    },
  };
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries(globals)) {
    before.set(name, Object.getOwnPropertyDescriptor(scope, name));
    Object.defineProperty(scope, name, { configurable: true, writable: true, value });
  }

  // After the globals: react-dom looks for a DOM when it loads.
  const { createRoot } = await import("react-dom/client");
  const roots = new Set<Mounted>();

  return {
    window,
    document,
    async mount(node, onCommit) {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      const wrap = (child: ReactNode) =>
        createElement(Profiler, { id: "page", onRender: () => onCommit?.(container) }, child);
      const mounted: Mounted = {
        container,
        render: (next) => act(async () => root.render(wrap(next))),
        async unmount() {
          await act(async () => root.unmount());
          container.remove();
          roots.delete(mounted);
        },
      };
      roots.add(mounted);
      await mounted.render(node);
      return mounted;
    },
    async fire(target, type, props = {}) {
      const event = Object.assign(new dom.Event(type, { bubbles: true, cancelable: true }), props);
      await act(async () => {
        target.dispatchEvent(event);
      });
      return event;
    },
    settle: (change) =>
      act(async () => {
        change?.();
        await pending();
      }),
    async elapse(ms, tick) {
      for (let left = ms; left > 0; left -= FRAME_MS) {
        await act(async () => {
          tick(Math.min(FRAME_MS, left));
          await pending();
        });
      }
    },
    setReducedMotion(value) {
      reduced = value;
    },
    async close() {
      for (const mounted of [...roots]) await mounted.unmount();
      for (const [name, descriptor] of before) {
        if (descriptor) Object.defineProperty(scope, name, descriptor);
        else delete scope[name];
      }
    },
  };
}
