import { expect, test } from "bun:test";
import type { Book, CatalogNode, Site } from "../capture/xuecheng";
import { createCourseSession } from "./course-session";

const mp4 = (n: number) =>
  `https://img.ixuecheng.cn/upload/videos/2025/03/${n.toString(16).padStart(32, "0")}.mp4`;

const lessonNode = (id: string): CatalogNode => ({
  id,
  title: `课 ${id}`,
  type: "3",
  videoDuration: "10:00",
  path: "",
});

const book: Book = {
  bookId: "77",
  bookName: "CET-4",
  videoCount: 4,
  owned: true,
  courses: [
    {
      courseId: "A",
      alias: "四级单词",
      courseName: "",
      videoCount: 2,
      videos: [lessonNode("a1"), lessonNode("a2")],
    },
    {
      courseId: "B",
      alias: "四级专项",
      courseName: "",
      videoCount: 2,
      videos: [lessonNode("b1"), lessonNode("b2")],
    },
  ],
};

const videos: Record<string, string> = { a1: mp4(1), a2: mp4(2), b1: mp4(3), b2: mp4(4) };

function harness() {
  const asked: string[] = [];
  const sent: string[] = [];
  const site = {
    book: async () => ({ ok: true, value: book }),
    children: async () => ({ ok: true, value: [] }),
    lessonVideo: async (where: { id: string }) => {
      asked.push(where.id);
      return { ok: true, value: videos[where.id] ?? null };
    },
  } as unknown as Site;
  const session = createCourseSession("77", {
    site,
    verbatim: {
      lookup: async () => ({ ok: true, value: null }),
      submit: async (request) => {
        sent.push(request.pageUrl);
        return { ok: true, value: null };
      },
    },
    changed: () => undefined,
  });
  const idle = async () => {
    for (let i = 0; i < 200 && session.busy(); i += 1) await new Promise((r) => setTimeout(r, 0));
  };
  return { session, asked, sent, idle };
}

test("sending gives way to nothing: a lookup under way stops, and is picked up after", async () => {
  const { session, asked, sent, idle } = harness();
  await session.loadBook();
  session.toggle("A");
  session.sendCourse("B");
  expect(session.sending()).toBe(true);
  await idle();
  // B is sent first; A's lessons are looked up after it, and nothing of A is sent.
  expect(sent).toEqual([mp4(3), mp4(4)]);
  expect(asked).toEqual(["b1", "b2", "a1", "a2"]);
  expect(session.state.memory.get("a1")?.state).toBe("new");
  expect(session.state.run).toMatchObject({ mode: "check", courseId: "A", end: { kind: "done" } });
});

test("one send at a time: a second one is refused while the first is under way", async () => {
  const { session, sent, idle } = harness();
  await session.loadBook();
  session.sendLesson("A", "a1");
  session.sendCourse("B");
  await idle();
  expect(sent).toEqual([mp4(1)]);
});

test("stop ends the job under way and drops what was waiting", async () => {
  const { session, asked, sent, idle } = harness();
  await session.loadBook();
  session.sendLesson("A", "a1");
  session.toggle("B");
  session.stop();
  await idle();
  expect(sent).toEqual([]);
  expect(asked).toEqual([]);
  expect(session.state.run).toMatchObject({
    mode: "send",
    courseId: "A",
    end: { kind: "stopped" },
  });
  // Once stopped, sending works again.
  session.sendCourse("B");
  await idle();
  expect(sent).toEqual([mp4(3), mp4(4)]);
});
