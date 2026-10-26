import { afterAll, expect, test } from "bun:test";
import type { CourseSite } from "./course";
import type { CourseLesson, CourseSource } from "./course-session";

// The course panel built on a real (linkedom) page: it must come up at all — the launcher shows
// and the panel draws the course — with the background answered by a fake. Building it once
// threw before anything was drawn (a function used before it existed), which no logic test saw.

// linkedom is not a dependency of this workspace: this is the copy wxt installs.
const wxt = Bun.resolveSync("wxt/package.json", import.meta.dir);
const { parseHTML } = (await import(Bun.resolveSync("linkedom", wxt))) as {
  parseHTML(html: string): { window: Window & typeof globalThis; document: Document };
};
const { window, document } = parseHTML(
  "<!doctype html><html><head><title>课程</title></head><body></body></html>",
);

const saved = new Map<string, unknown>();
function stand(name: string, value: unknown): void {
  saved.set(name, (globalThis as Record<string, unknown>)[name]);
  (globalThis as Record<string, unknown>)[name] = value;
}
stand("window", window);
stand("document", document);
stand(
  "location",
  new URL("https://appezrn4igg1968.pc.xiaoe-tech.com/p/t_pc/course_pc_detail/camp_pro/course_1"),
);
stand("innerWidth", 1280);
stand("innerHeight", 800);
afterAll(() => {
  for (const [name, value] of saved) (globalThis as Record<string, unknown>)[name] = value;
});

// The page's own shadow root is closed; the test keeps a handle on it to look inside.
const roots: ShadowRoot[] = [];
const attach = window.Element.prototype.attachShadow;
window.Element.prototype.attachShadow = function (this: Element, init: ShadowRootInit) {
  const root = attach.call(this, init);
  roots.push(root);
  return root;
};

const asked: string[] = [];
/** The background, as the panel reaches it. */
const link = {
  readPrefs: async () => ({ launcher: true, panelPosition: null }),
  call: (async (message: { type: string }) => {
    asked.push(message.type);
    if (message.type === "page_state") {
      return { serverOrigin: "https://v.example", paired: true, newVersion: null };
    }
    return { ok: true, value: null };
  }) as never,
};

const { createCourseUi } = await import("./course");

const lesson = (id: string, chapter: string): CourseLesson => ({ id, name: id, trail: [chapter] });
const site: CourseSite<CourseLesson> = {
  name: "小鹅通",
  identify: () => "course_1",
  source: (_key, ask): CourseSource<CourseLesson> => ({
    memory: new Map(),
    load: async () => {
      await ask({ type: "page_state" });
      return {
        ok: true,
        value: {
          title: "大模型应用开发实战",
          note: null,
          groups: [
            { id: "g0", name: "MCP", meta: "1 节", tag: null, lessons: [lesson("v_1", "MCP")] },
            { id: "g1", name: "RAG", meta: "1 节", tag: null, lessons: [lesson("v_2", "RAG")] },
          ],
        },
      };
    },
    list: async (group) => ({ ok: true, value: group.lessons ?? [] }),
    run: async (lessons, mode) => {
      const progress = {
        mode,
        total: lessons.length,
        done: 0,
        sent: 0,
        skipped: 0,
        unsupported: 0,
      };
      return { end: { kind: "done" as const }, progress };
    },
  }),
  groupAction: "转录这一章",
  wholeAction: "转录整门课",
};

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test("on a course page the launcher comes up, and opening the panel draws the course", async () => {
  const ui = createCourseUi(site, link);
  await settle();
  const root = roots.at(-1);
  const launcher = root?.querySelector("button.launcher") as HTMLButtonElement | null;
  expect(launcher?.hidden).toBe(false);
  expect(launcher?.textContent).toContain("转文字");

  expect(ui.open()).toEqual({ ok: true, value: null });
  await settle();
  const panel = root?.querySelector("section.panel") as HTMLElement | null;
  expect(panel?.hidden).toBe(false);
  const text = panel?.textContent ?? "";
  expect(text).toContain("大模型应用开发实战");
  expect(text).toContain("转录整门课");
  expect(text).toContain("MCP");
  expect(text).toContain("转录这一章");
  ui.destroy();
});
