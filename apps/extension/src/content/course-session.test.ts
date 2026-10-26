import { expect, test } from "bun:test";
import type { XiaoeTransport } from "../capture/xiaoe";
import type { SiteTransport } from "../capture/xuecheng";
import { createCourseSession } from "./course-session";
import { chapterGroups, skippedNote, xiaoeSource, xuechengSource } from "./course-sources";

const noWait = { now: () => 0, sleep: async () => undefined };

const mp4 = (n: number) =>
  `https://img.ixuecheng.cn/upload/videos/2025/03/${n.toString(16).padStart(32, "0")}.mp4`;

const lessonNode = (id: string) => ({
  id,
  title: `课 ${id}`,
  type: "3",
  videoDuration: "10:00",
  path: "",
});

const book = {
  bookId: "77",
  bookName: "CET-4",
  videoCount: 4,
  isOwn: "1",
  courses: [
    {
      courseId: "A",
      alias: "四级单词",
      videoCount: 2,
      videos: [lessonNode("a1"), lessonNode("a2")],
    },
    {
      courseId: "B",
      alias: "四级专项",
      videoCount: 2,
      videos: [lessonNode("b1"), lessonNode("b2")],
    },
  ],
};

const videos: Record<string, string> = { a1: mp4(1), a2: mp4(2), b1: mp4(3), b2: mp4(4) };

/** A 学丞 course page: the site answered by a fake, Verbatim by another, no waiting. */
function xuecheng() {
  const asked: string[] = [];
  const sent: string[] = [];
  const transport: SiteTransport = async ({ path, params }) => {
    if (path === "/book/detail") return { errorCode: 100, data: book };
    if (path === "/course/toResource") {
      asked.push(params.resourceId ?? "");
      return { errorCode: 100, data: { videoUrl: videos[params.resourceId ?? ""] ?? null } };
    }
    return { errorCode: 100, data: [] };
  };
  const source = xuechengSource(
    "77",
    {
      lookup: async () => ({ ok: true, value: null }),
      submit: async (request) => {
        sent.push(request.pageUrl);
        return { ok: true, value: null };
      },
    },
    transport,
    noWait,
  );
  const session = createCourseSession({ source, changed: () => undefined });
  const idle = async () => {
    for (let i = 0; i < 200 && session.busy(); i += 1) await new Promise((r) => setTimeout(r, 0));
  };
  return { session, asked, sent, idle };
}

test("sending gives way to nothing: a lookup under way stops, and is picked up after", async () => {
  const { session, asked, sent, idle } = xuecheng();
  await session.load();
  session.toggle("A");
  session.sendGroup("B");
  expect(session.sending()).toBe(true);
  await idle();
  // B is sent first; A's lessons are looked up after it, and nothing of A is sent.
  expect(sent).toEqual([mp4(3), mp4(4)]);
  expect(asked).toEqual(["b1", "b2", "a1", "a2"]);
  expect(session.state.memory.get("a1")?.state).toBe("new");
  expect(session.state.run).toMatchObject({ mode: "check", groupId: "A", end: { kind: "done" } });
});

test("one send at a time: a second one is refused while the first is under way", async () => {
  const { session, sent, idle } = xuecheng();
  await session.load();
  session.sendLesson("A", "a1");
  session.sendGroup("B");
  await idle();
  expect(sent).toEqual([mp4(1)]);
});

test("stop ends the job under way and drops what was waiting", async () => {
  const { session, asked, sent, idle } = xuecheng();
  await session.load();
  session.sendLesson("A", "a1");
  session.toggle("B");
  session.stop();
  await idle();
  expect(sent).toEqual([]);
  expect(asked).toEqual([]);
  expect(session.state.run).toMatchObject({
    mode: "send",
    groupId: "A",
    end: { kind: "stopped" },
  });
  // Once stopped, sending works again.
  session.sendGroup("B");
  await idle();
  expect(sent).toEqual([mp4(3), mp4(4)]);
});

// ---------------------------------------------------------------- 小鹅通

const APP = "appezrn4igg1968";
const COURSE = "course_39WEKNdE47BQgPKkkDBtAoIejU5";
const audio = (id: string) =>
  `https://encrypt-k-vod.xet.tech/x/${id}/v.f1010.mp3?sign=s&t=6adf7bae`;

/** A 课程 of two chapters, a lesson before them, and an 图文 entry that is not a video. */
const catalog: Record<string, unknown[]> = {
  "0": [
    {
      chapter_type: 2,
      resource_id: "v_intro0000001",
      resource_title: "课程介绍",
      resource_type: 3,
      video_length: 898,
    },
    {
      chapter_type: 2,
      resource_id: "i_doc000000001",
      resource_title: "文档开通",
      resource_type: 1,
    },
    { chapter_type: 1, chapter_id: "chap_mcp", chapter_title: "MCP" },
    { chapter_type: 1, chapter_id: "chap_rag", chapter_title: "RAG" },
  ],
  chap_mcp: [
    {
      chapter_type: 2,
      resource_id: "v_mcp00000001",
      resource_title: "什么是MCP",
      resource_type: 3,
      video_length: 648,
    },
  ],
  chap_rag: [
    {
      chapter_type: 2,
      resource_id: "v_rag00000001",
      resource_title: "什么是RAG",
      resource_type: 3,
      video_length: 600,
    },
    {
      chapter_type: 2,
      resource_id: "v_rag00000002",
      resource_title: "切分",
      resource_type: 3,
      video_length: 300,
    },
  ],
};

function xiaoe() {
  const detail: string[] = [];
  const sent: { pageUrl: string; mediaUrl: string; title: string }[] = [];
  const transport: XiaoeTransport = async (path, form) => {
    if (path.includes("resource_catalog_list")) {
      const list = catalog[form.p_id ?? ""] ?? [];
      return { code: 0, data: { list: form.page === "1" ? list : [], total: list.length } };
    }
    if (path.includes("detail_info")) {
      detail.push(form.resource_id ?? "");
      const id = form.resource_id ?? "";
      return {
        code: 0,
        data: { video_info: { app_id: APP, is_drm: 1, video_audio_url: audio(id) } },
      };
    }
    return { code: 1, msg: "unexpected" };
  };
  const source = xiaoeSource(
    {
      kind: "course",
      courseId: COURSE,
      appId: APP,
      title: "【实战课程】大模型应用开发实战，Agent+MCP",
    },
    {
      lookup: async () => ({ ok: true, value: null }),
      submit: async (request) => {
        sent.push({ pageUrl: request.pageUrl, mediaUrl: request.mediaUrl, title: request.title });
        return { ok: true, value: null };
      },
    },
    transport,
    noWait,
  );
  const session = createCourseSession({ source, changed: () => undefined });
  const idle = async () => {
    for (let i = 0; i < 200 && session.busy(); i += 1) await new Promise((r) => setTimeout(r, 0));
  };
  return { session, detail, sent, idle };
}

test("a 小鹅通 course opens as its chapters, with what is not a video said once", async () => {
  const { session, detail } = xiaoe();
  await session.load();
  const groups = [...session.state.slots.values()];
  expect(groups.map((g) => [g.name, g.lessons?.length])).toEqual([
    ["未分章节", 1],
    ["MCP", 1],
    ["RAG", 2],
  ]);
  expect(groups[2]?.meta).toBe("2 节 · 15 分");
  expect(session.state.overview?.note).toBe("另有图文 1 节，不是视频，不转。");
  // Listing asks the shop for the catalogue only, never a lesson's audio.
  expect(detail).toEqual([]);
});

test("「转录整门课」 sends every chapter's lessons in catalogue order, each by its stable address", async () => {
  const { session, detail, sent, idle } = xiaoe();
  await session.load();
  session.toggle("g1");
  session.sendAll();
  await idle();
  expect(detail).toEqual(["v_intro0000001", "v_mcp00000001", "v_rag00000001", "v_rag00000002"]);
  expect(sent.map((s) => s.pageUrl)).toEqual([
    `https://${APP}.h5.xet.pomoho.com/p/course/video/v_intro0000001`,
    `https://${APP}.h5.xet.pomoho.com/p/course/video/v_mcp00000001`,
    `https://${APP}.h5.xet.pomoho.com/p/course/video/v_rag00000001`,
    `https://${APP}.h5.xet.pomoho.com/p/course/video/v_rag00000002`,
  ]);
  expect(sent[1]).toMatchObject({
    mediaUrl: audio("v_mcp00000001"),
    title: "MCP · 什么是MCP #大模型应用开发实战",
  });
  // The chapter opened before was covered by the whole course: not looked up a second time.
  expect(session.state.run).toMatchObject({ mode: "send", groupId: null, end: { kind: "done" } });
});

test("a 专栏 is one group; nothing left out says nothing", () => {
  const lesson = (n: number) => ({
    id: `v_${n}`,
    videoId: `v_${n}`,
    name: `${n}`,
    trail: [],
    title: `${n}`,
    pageUrl: "",
    productId: "p_1",
    durationMs: 60_000 * 61,
  });
  const groups = chapterGroups([lesson(1), lesson(2)], "卡咔英语-无忧班6合1", true);
  expect(groups.map((g) => [g.name, g.meta, g.tag])).toEqual([
    ["全部课节", "2 节 · 2 小时 2 分", "卡咔英语-无忧班6合1"],
  ]);
  expect(skippedNote({})).toBeNull();
});
