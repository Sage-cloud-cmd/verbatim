import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bilibiliCover, fetchBilibili, GuestCookie } from "./bilibili";

test("a cover is kept only as https on Bilibili's image host", () => {
  const cover = "https://i0.hdslb.com/bfs/archive/a.jpg";
  for (const pic of [
    "http://i0.hdslb.com/bfs/archive/a.jpg",
    "//i0.hdslb.com/bfs/archive/a.jpg",
    cover,
  ]) {
    expect(bilibiliCover(pic)).toBe(cover);
  }
  for (const pic of [
    "https://evil.example.com/a.jpg",
    "https://hdslb.com.evil.example.com/a.jpg",
    "https://user:pw@i0.hdslb.com/a.jpg",
    "https://i0.hdslb.com:8443/a.jpg",
    "javascript:alert(1)",
    "",
    42,
  ]) {
    expect(bilibiliCover(pic)).toBeNull();
  }
});

const which = (name: string) =>
  Bun.which(name) ?? Bun.which(name, { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffmpeg = which("ffmpeg");
const ffprobe = which("ffprobe");

// The whole bilibili path against a scripted API: part choice, cheapest stream, junk mirrors.
describe.skipIf(!ffmpeg || !ffprobe)("fetchBilibili", () => {
  let dir = "";
  let audio = new Uint8Array();
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vb-bili-"));
    const file = join(dir, "tone.m4a");
    const made = Bun.spawnSync([
      ffmpeg ?? "ffmpeg",
      ...["-v", "error", "-f", "lavfi", "-i", "sine=f=440:d=2", "-c:a", "aac", file],
    ]);
    expect(made.exitCode).toBe(0);
    audio = await Bun.file(file).bytes();
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  test("takes the requested part's cheapest audio, skipping a mirror that returns junk", async () => {
    const requested: string[] = [];
    const routes: Record<string, () => Response> = {
      "https://api.bilibili.com/x/frontend/finger/spi": () =>
        Response.json({ code: 0, data: { b_3: "guest3", b_4: "guest4" } }),
      "https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7": () =>
        Response.json({
          code: 0,
          data: {
            aid: 170001,
            title: "合集标题",
            pic: "http://i0.hdslb.com/bfs/archive/cover.jpg",
            duration: 4,
            pages: [
              { cid: 11, part: "第一集", duration: 2 },
              { cid: 22, part: "第二集", duration: 2 },
            ],
          },
        }),
      "https://api.bilibili.com/x/player/playurl?avid=170001&cid=22&fnval=16": () =>
        Response.json({
          code: 0,
          data: {
            dash: {
              audio: [
                { bandwidth: 320_000, baseUrl: "https://hifi.example.com/a.m4s" },
                {
                  bandwidth: 64_000,
                  baseUrl: "https://junk.example.com/a.m4s",
                  backupUrl: ["https://good.example.com:4483/a.m4s"],
                },
              ],
            },
          },
        }),
      "https://junk.example.com/a.m4s": () =>
        new Response("<html>请求被拦截</html>", { headers: { "content-type": "video/mp4" } }),
      "https://good.example.com:4483/a.m4s": () =>
        new Response(audio, { headers: { "content-type": "video/mp4" } }),
    };
    const fetch = (async (input: string | URL) => {
      const url = String(input);
      requested.push(url);
      return routes[url]?.() ?? new Response("missing", { status: 404 });
    }) as unknown as typeof globalThis.fetch;
    const work = join(dir, "job");
    await Bun.write(join(work, ".keep"), "");
    const media = await fetchBilibili(
      {
        fetch,
        userAgent: "Verbatim/test",
        tools: { ffmpeg: ffmpeg ?? "ffmpeg", ffprobe: ffprobe ?? "ffprobe" },
        maxDurationMs: 60_000,
        maxDownloadBytes: 10_000_000,
      },
      new GuestCookie(),
      {
        platform: "bilibili",
        canonicalUrl: "https://www.bilibili.com/video/BV1GJ411x7h7?p=2",
        sourceKey: "bilibili:bv1gj411x7h7:p2",
      },
      work,
      new AbortController().signal,
      () => {},
    );
    expect(media.title).toBe("合集标题 · 第二集");
    expect(Math.abs(media.durationMs - 2_000)).toBeLessThan(150);
    expect(media.subtitles).toBeNull();
    expect(media.coverUrl).toBe("https://i0.hdslb.com/bfs/archive/cover.jpg");
    expect(requested).toContain("https://junk.example.com/a.m4s");
    expect(requested).not.toContain("https://hifi.example.com/a.m4s");
    expect((await readdir(work)).filter((name) => name !== ".keep")).toEqual(["audio.mp3"]);
  });
});
