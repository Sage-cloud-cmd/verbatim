import { expect, test } from "bun:test";
import { insertVideo, saveTranscript } from "@verbatim/db";
import { testServer } from "./testing";

test("the library page finds videos named after the term first; the library's own default is evidence first", async () => {
  const server = testServer();
  try {
    const { id: userId, cookie } = await server.signedIn();
    const video = (id: string, title: string, daysOld: number, lines: string[] = []) => {
      const at = new Date(Date.UTC(2026, 9, 10) - daysOld * 24 * 3_600_000);
      insertVideo(server.db, {
        id,
        userId,
        platform: "web",
        title,
        durationMs: 60_000,
        createdAt: at,
        updatedAt: at,
      });
      if (lines.length > 0)
        saveTranscript(server.db, id, {
          origin: "asr",
          engine: null,
          language: null,
          segments: lines.map((text, i) => ({ startMs: i * 1_000, endMs: i * 1_000 + 900, text })),
        });
    };
    // The newer video says the term twice; an older one is named after it.
    video("course", "梯度下降入门", 5);
    video("lecture", "第三讲", 1, ["梯度下降一", "梯度下降二"]);

    const response = await server.request(`/api/search?q=${encodeURIComponent("梯度下降")}`, {
      cookie,
    });
    expect(response.status).toBe(200);
    const page = (await response.json()) as { hits: { videoId: string; match: string }[] };
    expect(page.hits.map((hit) => `${hit.videoId}:${hit.match}`)).toEqual([
      "course:title",
      "lecture:transcript",
      "lecture:transcript",
    ]);

    // What MCP's search_videos calls: lines before names.
    const evidence = await server.library.search(userId, { q: "梯度下降", limit: 10 });
    expect(evidence.hits.map((hit) => `${hit.videoId}:${hit.match}`)).toEqual([
      "lecture:transcript",
      "lecture:transcript",
      "course:title",
    ]);
  } finally {
    server.cleanup();
  }
});
