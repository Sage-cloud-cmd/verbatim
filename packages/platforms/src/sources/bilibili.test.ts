import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobFailure } from "@verbatim/core";
import { bilibiliCover, bilibiliParts, fetchBilibili, GuestCookie } from "./bilibili";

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

  const API = "https://api.bilibili.com";
  const tone = () => new Response(audio, { headers: { "content-type": "video/mp4" } });
  const playable = (address: string, extra: Record<string, unknown> = {}) =>
    Response.json({
      code: 0,
      result: {
        video_info: { ...extra, dash: { audio: [{ bandwidth: 64_000, baseUrl: address }] } },
      },
    });

  /** Runs `fetchBilibili` on a canonical link against scripted answers, in a fresh work folder. */
  function run(canonicalUrl: string, routes: Record<string, () => Response>) {
    const requested: string[] = [];
    const fetch = (async (input: string | URL) => {
      const url = String(input);
      requested.push(url);
      if (url === `${API}/x/frontend/finger/spi`) {
        return Response.json({ code: 0, data: { b_3: "guest3", b_4: "guest4" } });
      }
      return routes[url]?.() ?? new Response("missing", { status: 404 });
    }) as unknown as typeof globalThis.fetch;
    const work = join(dir, crypto.randomUUID());
    const media = Bun.write(join(work, ".keep"), "").then(() =>
      fetchBilibili(
        {
          fetch,
          userAgent: "Verbatim/test",
          tools: { ffmpeg: ffmpeg ?? "ffmpeg", ffprobe: ffprobe ?? "ffprobe" },
          maxDurationMs: 60_000,
          maxDownloadBytes: 10_000_000,
        },
        new GuestCookie(),
        { platform: "bilibili", canonicalUrl, sourceKey: "bilibili:test" },
        work,
        new AbortController().signal,
        () => {},
      ),
    );
    return { media, requested, work };
  }

  test("takes the requested part's cheapest audio, skipping a mirror that returns junk", async () => {
    const {
      media: fetched,
      requested,
      work,
    } = run("https://www.bilibili.com/video/BV1GJ411x7h7?p=2", {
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
      "https://good.example.com:4483/a.m4s": tone,
    });
    const media = await fetched;
    expect(media.title).toBe("第二集 #合集标题");
    // The parts are one series, keyed by the video and pointing at its first part.
    expect(media.series).toEqual({
      key: "bilibili:bv1gj411x7h7",
      title: "合集标题",
      index: 2,
      total: 2,
      url: "https://www.bilibili.com/video/BV1GJ411x7h7",
    });
    expect(Math.abs(media.durationMs - 2_000)).toBeLessThan(150);
    expect(media.subtitles).toBeNull();
    expect(media.coverUrl).toBe("https://i0.hdslb.com/bfs/archive/cover.jpg");
    expect(requested).toContain("https://junk.example.com/a.m4s");
    expect(requested).not.toContain("https://hifi.example.com/a.m4s");
    expect((await readdir(work)).filter((name) => name !== ".keep")).toEqual(["audio.mp3"]);
  });

  test("a video of one part keeps its own title, whatever its part is called", async () => {
    const { media } = run("https://www.bilibili.com/video/BV1GJ411x7h7", {
      "https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7": () =>
        Response.json({
          code: 0,
          data: {
            aid: 170001,
            title: "单集标题",
            duration: 2,
            pages: [{ cid: 11, part: "录屏1", duration: 2 }],
          },
        }),
      "https://api.bilibili.com/x/player/playurl?avid=170001&cid=11&fnval=16": () =>
        Response.json({
          code: 0,
          data: { dash: { audio: [{ bandwidth: 1, baseUrl: "https://good.example.com/a.m4s" }] } },
        }),
      "https://good.example.com/a.m4s": tone,
    });
    const single = await media;
    expect(single.title).toBe("单集标题");
    expect(single.series ?? null).toBeNull();
  });

  test("a bangumi episode, here a trailer among the extras, is fetched through its own request", async () => {
    const { media: fetched } = run("https://www.bilibili.com/bangumi/play/ep4292440", {
      [`${API}/pgc/view/web/season?ep_id=4292440`]: () =>
        Response.json({
          code: 0,
          result: {
            season_title: "凡人修仙传",
            episodes: [{ id: 733316, ep_id: 733316, aid: 1, cid: 2, show_title: "第1话 风起天南" }],
            section: [
              {
                title: "预告",
                episodes: [
                  {
                    id: 4292440,
                    ep_id: 4292440,
                    aid: 9001,
                    cid: 9002,
                    show_title: "慕兰之战第20集预告",
                    duration: 2_000,
                    cover: "http://i0.hdslb.com/bfs/archive/ep.jpg",
                  },
                ],
              },
            ],
          },
        }),
      [`${API}/pgc/player/web/v2/playurl?ep_id=4292440&fnval=16`]: () =>
        playable("https://good.example.com/ep.m4s", { is_preview: 0 }),
      "https://good.example.com/ep.m4s": tone,
    });
    const media = await fetched;
    expect(media.title).toBe("凡人修仙传 · 慕兰之战第20集预告");
    expect(media.coverUrl).toBe("https://i0.hdslb.com/bfs/archive/ep.jpg");
    expect(Math.abs(media.durationMs - 2_000)).toBeLessThan(150);
  });

  test("a members-only episode's preview is refused, never transcribed as the episode", async () => {
    const { media, requested } = run("https://www.bilibili.com/bangumi/play/ep785516", {
      [`${API}/pgc/view/web/season?ep_id=785516`]: () =>
        Response.json({
          code: 0,
          result: { episodes: [{ id: 785516, aid: 1, cid: 2, duration: 2_000 }] },
        }),
      [`${API}/pgc/player/web/v2/playurl?ep_id=785516&fnval=16`]: () =>
        playable("https://good.example.com/preview.m4s", { is_preview: 1 }),
      "https://good.example.com/preview.m4s": tone,
    });
    const failure = await media.catch((error) => error);
    expect(failure).toBeInstanceOf(JobFailure);
    expect(failure.code).toBe("source_unavailable");
    expect(requested).not.toContain("https://good.example.com/preview.m4s");
  });

  test("a link to a whole work is its only episode, and nothing when there are several", async () => {
    const film = { id: 199612, aid: 1, cid: 2, show_title: "正片", duration: 2_000 };
    const dub = { id: 328482, aid: 3, cid: 4, show_title: "四川话", duration: 2_000 };
    const work = (episodes: unknown[]) => () =>
      Response.json({ code: 0, result: { season_title: "让子弹飞", episodes } });
    const routes = {
      [`${API}/pgc/player/web/v2/playurl?ep_id=199612&fnval=16`]: () =>
        playable("https://good.example.com/film.m4s"),
      "https://good.example.com/film.m4s": tone,
    };
    const link = "https://www.bilibili.com/bangumi/play/ss12548";
    const season = `${API}/pgc/view/web/season?season_id=12548`;

    const one = await run(link, { ...routes, [season]: work([film]) }).media;
    expect(one.title).toBe("让子弹飞 · 正片");

    const several = run(link, { ...routes, [season]: work([film, dub]) });
    const failure = await several.media.catch((error) => error);
    expect(failure).toBeInstanceOf(JobFailure);
    expect(failure.code).toBe("source_unsupported");
    expect(several.requested.some((url) => url.includes("playurl"))).toBe(false);
  });
});

describe("bilibiliParts", () => {
  function list(canonicalUrl: string, view: () => Response) {
    const requested: string[] = [];
    const fetch = (async (input: string | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith("/x/frontend/finger/spi")) {
        return Response.json({ code: 0, data: { b_3: "guest3", b_4: "guest4" } });
      }
      if (url.includes("/x/web-interface/view?")) return view();
      return new Response("missing", { status: 404 });
    }) as unknown as typeof globalThis.fetch;
    const parts = bilibiliParts(
      { fetch, userAgent: "Verbatim/test" },
      new GuestCookie(),
      { platform: "bilibili", canonicalUrl, sourceKey: "bilibili:test" },
      new AbortController().signal,
    );
    return { parts, requested };
  }

  test("lists every part in order with its own name and length, whichever part the link names", async () => {
    const { parts, requested } = list("https://www.bilibili.com/video/BV1GJ411x7h7?p=3", () =>
      Response.json({
        code: 0,
        data: {
          aid: 170001,
          title: " 合集标题 ",
          duration: 300,
          pages: [
            { cid: 11, page: 1, part: " 第一集 ", duration: 100 },
            { cid: 22, page: 2, part: "", duration: 0 },
            { cid: 33, page: 3, part: "第三集", duration: 200.4 },
          ],
        },
      }),
    );
    expect(await parts).toEqual({
      title: "合集标题",
      parts: [
        { p: 1, name: "第一集", durationMs: 100_000 },
        { p: 2, name: "", durationMs: null },
        { p: 3, name: "第三集", durationMs: 200_400 },
      ],
    });
    expect(requested).toContain("https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7");
  });

  test("a video Bilibili hides or a bangumi link fails with the reason, the latter asking nothing", async () => {
    const hidden = await list("https://www.bilibili.com/video/BV1GJ411x7h7", () =>
      Response.json({ code: 62012 }),
    ).parts.catch((error) => error);
    expect(hidden).toBeInstanceOf(JobFailure);
    expect(hidden.code).toBe("source_unavailable");
    expect(hidden.detail).toBe("视频仅 UP 主自己可见");

    for (const link of [
      "https://www.bilibili.com/bangumi/play/ep4292440",
      "https://www.bilibili.com/bangumi/play/ss12548",
    ]) {
      const { parts, requested } = list(link, () => Response.json({ code: 0, data: { aid: 1 } }));
      const failure = await parts.catch((error) => error);
      expect(failure).toBeInstanceOf(JobFailure);
      expect(failure.code).toBe("source_unsupported");
      expect(requested).toEqual([]);
    }
  });
});
