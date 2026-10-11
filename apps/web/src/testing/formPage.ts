// On top of `openPage()`, what a form in a sheet has around it in the app: the router and the
// query client, an API whose answers the test hands out, a clipboard, and a person's hands
// (typing, where the focus is, what kind of pointer they hold). Time is the test's fake clock:
//
//   const page = await openFormPage((ms) => jest.advanceTimersByTime(ms));
//   beforeEach(() => void jest.useFakeTimers());
//   afterEach(async () => {
//     await page.finish();
//     jest.useRealTimers();
//   });
//   afterAll(page.close);
//   const { TokensSection } = await import(untyped("./Tokens.tsx"));
import { act, createElement, type ReactNode, useSyncExternalStore } from "react";
import { openPage, type Page, untyped } from "./page";

/** What a request is answered with: 200 and `json` unless `status` says otherwise. */
export type Reply = { status?: number; json?: unknown };

export type Shown = {
  container: HTMLElement;
  /** Shows something else in the same place. */
  render(node: ReactNode): Promise<void>;
  /** The path the app is at. */
  path(): string;
  /** Goes to the app's other page (/away), as a link or the back button would. */
  leave(): Promise<void>;
};

export type FormPage = Omit<Page, "elapse"> & {
  api: {
    /** Every request so far, oldest first; `route` is "POST /api/tokens". */
    calls: { route: string; body: unknown }[];
    /** What `route` answers from now on. */
    answer(route: string, reply: Reply | ((body: unknown) => Reply)): void;
    /** `route` keeps its requests waiting from now on; the returned function answers the oldest. */
    hold(route: string): (reply: Reply) => Promise<void>;
  };
  clipboard: {
    /** What has been copied, oldest first. */
    texts: string[];
    /** The Clipboard API: works, refuses, or is not there at all (an http page, an in-app browser). */
    api: "ok" | "refused" | "absent";
    /** Whether the old `document.execCommand("copy")` works. */
    command: boolean;
  };
  /** Shows `node` on the first page (/) of an app that has one other page (/away). */
  show(node: ReactNode): Promise<Shown>;
  /** Types `text` into a field, replacing what it held. */
  type(field: Element, text: string): Promise<void>;
  /** The element holding the focus, if any. */
  focused(): Element | null;
  /** A mouse (true, the default) or a finger: what `(hover: hover) and (pointer: fine)` answers. */
  setFinePointer(fine: boolean): void;
  /** The toasts on screen. */
  toasts(): string[];
  /** Lets `ms` of the fake clock pass. */
  wait(ms: number): Promise<void>;
  /**
   * For `afterEach`: lets every toast time out (one module holds them for every page), so none is
   * left for the next test or file, and puts the clipboard and the pointer back.
   */
  finish(): Promise<void>;
};

type Waiting = (reply: Reply) => void;

const pending = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** `tick` moves the test's fake clock (`jest.advanceTimersByTime`). */
export async function openFormPage(tick: (ms: number) => void): Promise<FormPage> {
  const page = await openPage();
  const { document } = page;
  const view = page.window as unknown as Record<string, { prototype: object }>;
  const scope = globalThis as unknown as Record<string, unknown>;
  const element = view.HTMLElement?.prototype as Record<string, unknown>;
  const restore: (() => void)[] = [];
  const setGlobal = (target: object, name: string, value: unknown) => {
    const before = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { configurable: true, writable: true, value });
    restore.push(() => {
      if (before) Object.defineProperty(target, name, before);
      else delete (target as Record<string, unknown>)[name];
    });
  };

  // linkedom answers null for the type of an <input> without the attribute; React then does not
  // take it for a text field and ignores what is typed.
  Object.defineProperty(view.HTMLInputElement?.prototype, "type", {
    configurable: true,
    get(this: Element) {
      return this.getAttribute("type") || "text";
    },
    set(this: Element, value: string) {
      this.setAttribute("type", value);
    },
  });

  // Focus and selection, which linkedom does not keep.
  let focused: Element | null = null;
  let selected: Element | null = null;
  element.focus = function (this: Element) {
    focused = this;
  };
  element.select = function (this: Element) {
    selected = this;
  };
  element.setSelectionRange = () => {};
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => focused });
  // Menus are popovers; closing one is all a menu item asks of it.
  element.hidePopover = () => {};

  setGlobal(scope, "location", new URL("http://localhost/"));

  let finePointer = true;
  const matchMedia = scope.matchMedia as (query: string) => { matches: boolean };
  scope.matchMedia = (query: string) =>
    query.includes("pointer: fine")
      ? { ...matchMedia(query), matches: finePointer }
      : matchMedia(query);

  const clipboard: FormPage["clipboard"] = { texts: [], api: "ok", command: true };
  Object.defineProperty(scope.navigator, "clipboard", {
    configurable: true,
    get: () =>
      clipboard.api === "absent"
        ? undefined
        : {
            async writeText(text: string) {
              if (clipboard.api === "refused") throw new DOMException("denied", "NotAllowedError");
              clipboard.texts.push(text);
            },
          },
  });
  restore.push(() => delete (scope.navigator as Record<string, unknown>).clipboard);
  (document as unknown as Record<string, unknown>).execCommand = (command: string) => {
    if (command !== "copy" || !clipboard.command || !selected) return false;
    clipboard.texts.push((selected as HTMLTextAreaElement).value);
    return true;
  };

  const calls: FormPage["api"]["calls"] = [];
  const answers = new Map<string, Reply | ((body: unknown) => Reply)>();
  const held = new Map<string, Waiting[]>();
  const respond = ({ status = 200, json }: Reply) =>
    json === undefined ? new Response(null, { status }) : Response.json(json, { status });
  setGlobal(scope, "fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input), "http://localhost");
    const method = (request?.method ?? init.method ?? "GET").toUpperCase();
    const text = request ? await request.text() : typeof init.body === "string" ? init.body : "";
    const route = `${method} ${url.pathname}`;
    const body: unknown = text ? JSON.parse(text) : undefined;
    calls.push({ route, body });
    const waiting = held.get(route);
    if (waiting) return respond(await new Promise<Reply>((resolve) => waiting.push(resolve)));
    const answer = answers.get(route);
    if (answer) return respond(typeof answer === "function" ? answer(body) : answer);
    return respond({
      status: 404,
      json: { error: { code: "not_found", message: `the test set no answer for ${route}` } },
    });
  });

  // The query client hands results on by timer, and an answer takes several turns to be read and
  // shown: settling here moves the clock a little between rounds of pending promises.
  const settle = (change?: () => void) =>
    act(async () => {
      change?.();
      for (let turn = 0; turn < 5; turn++) {
        await pending();
        tick(1);
      }
      await pending();
    });
  const fire: Page["fire"] = async (target, type, props) => {
    const event = await page.fire(target, type, props);
    await settle();
    return event;
  };

  const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
  const { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const toaster = (await import(untyped("../components/toast.tsx"))) as {
    Toaster: () => ReactNode;
  };

  /** One app at a time: showing another takes the last one down. */
  let shown: { unmount(): Promise<void> } | null = null;

  return {
    ...page,
    settle,
    fire,
    api: {
      calls,
      answer: (route, reply) => void answers.set(route, reply),
      hold(route) {
        const waiting: Waiting[] = [];
        held.set(route, waiting);
        return async (reply) => {
          const next = waiting.shift();
          if (!next) throw new Error(`no request for ${route} is waiting`);
          await settle(() => next(reply));
        };
      },
    },
    clipboard,
    async show(node) {
      let current = node;
      const listeners = new Set<() => void>();
      const subscribe = (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      };
      const Host = () =>
        createElement(
          "div",
          null,
          useSyncExternalStore(subscribe, () => current),
          createElement(toaster.Toaster),
        );
      const root = createRootRoute();
      const routeTree = root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/", component: Host }),
        createRoute({ getParentRoute: () => root, path: "/away", component: () => "别的页面" }),
      ]);
      const history = createMemoryHistory({ initialEntries: ["/"] });
      const router = createRouter({ routeTree, history });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      await shown?.unmount();
      const mounted = await page.mount(
        createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })),
      );
      shown = mounted;
      await settle();
      return {
        container: mounted.container,
        render: (next) =>
          settle(() => {
            current = next;
            for (const listener of listeners) listener();
          }),
        path: () => router.state.location.pathname,
        leave: () => settle(() => history.push("/away")),
      };
    },
    async type(field, text) {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
      if (!setter) throw new Error("this element takes no typing");
      setter.call(field, text);
      await fire(field, "input");
    },
    focused: () => focused,
    setFinePointer(fine) {
      finePointer = fine;
    },
    toasts: () => [...document.querySelectorAll(".toast-text")].map((el) => el.textContent ?? ""),
    wait: (ms) => settle(() => tick(ms)),
    async finish() {
      await settle(() => tick(20_000));
      answers.clear();
      held.clear();
      calls.length = 0;
      clipboard.texts.length = 0;
      clipboard.api = "ok";
      clipboard.command = true;
      finePointer = true;
      focused = null;
    },
    async close() {
      await page.close();
      for (const undo of restore.reverse()) undo();
    },
  };
}
