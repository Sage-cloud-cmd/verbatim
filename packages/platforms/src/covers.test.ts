import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobFailure } from "@verbatim/core";
import { createPlatforms } from "./index";
import { coverFromMedia } from "./media/cover";

const which = (name: string) =>
  Bun.which(name) ?? Bun.which(name, { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffmpeg = which("ffmpeg");
const ffprobe = which("ffprobe");
const tools = { ffmpegPath: ffmpeg ?? "ffmpeg", ffprobePath: ffprobe ?? "ffprobe" };
const signal = new AbortController().signal;

/** A signed address like Douyin's: neither the host nor the signature may reach an error. */
const SIGNED =
  "https://p3-sign.douyinpic.com/obj/cover.jpeg?x-expires=1790000000&x-signature=SIG123";

/**
 * Answers scripted routes (404 otherwise) and records every request with its Cookie header. Like
 * the real fetch, an aborted signal throws.
 */
function scripted(routes: Record<string, () => Response>) {
  const requests: { url: string; cookie: string | null }[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, cookie: new Headers(init?.headers).get("cookie") });
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return routes[url]?.() ?? new Response("missing", { status: 404 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requests, urls: () => requests.map((r) => r.url) };
}

async function failure(promise: Promise<unknown>): Promise<JobFailure> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof JobFailure) return error;
    throw error;
  }
  throw new Error("expected a failure");
}

function expectNoAddress(error: JobFailure) {
  const text = `${error.message} ${error.detail ?? ""}`;
  for (const piece of ["douyinpic", "SIG123", "example.com", "://"]) {
    expect(text).not.toContain(piece);
  }
}

function run(cmd: string[]): string {
  const result = Bun.spawnSync(cmd);
  expect(result.exitCode).toBe(0);
  return result.stdout.toString().trim();
}

/** "codec,width,height" of a picture's first stream. */
function probe(path: string): string {
  return run([
    tools.ffprobePath,
    ...["-v", "error", "-show_entries", "stream=codec_name,width,height", "-of", "csv=p=0", path],
  ]);
}

/** The picture's mean luma, 0 (black) to 255 (white). */
function brightness(path: string): number {
  const out = Bun.spawnSync([
    tools.ffmpegPath,
    ...["-v", "error", "-i", path, "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "pipe:1"],
  ]);
  return out.stdout[0] ?? -1;
}

describe("findCover", () => {
  const SPI = "https://api.bilibili.com/x/frontend/finger/spi";
  const VIEW = "https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7";
  const spi = () => Response.json({ code: 0, data: { b_3: "guest3", b_4: "guest4" } });
  const bilibili = {
    platform: "bilibili",
    sourceUrl: "https://www.bilibili.com/video/BV1GJ411x7h7?p=2",
  } as const;

  test("asks Bilibili's video info, with the guest cookie, for the cover", async () => {
    const { fetch, requests } = scripted({
      [SPI]: spi,
      [VIEW]: () =>
        Response.json({
          code: 0,
          data: { aid: 170001, cid: 11, pic: "//i0.hdslb.com/bfs/archive/cover.jpg" },
        }),
    });
    const cover = await createPlatforms({ fetch }).findCover(bilibili, signal);
    expect(cover).toBe("https://i0.hdslb.com/bfs/archive/cover.jpg");
    expect(requests.find((r) => r.url === VIEW)?.cookie).toContain("buvid3=guest3");
  });

  test("a Bilibili video that is gone has no cover; a refusal is an error to retry", async () => {
    const gone = scripted({ [SPI]: spi, [VIEW]: () => Response.json({ code: -404 }) });
    expect(await createPlatforms({ fetch: gone.fetch }).findCover(bilibili, signal)).toBeNull();
    const deleted = scripted({ [SPI]: spi });
    expect(await createPlatforms({ fetch: deleted.fetch }).findCover(bilibili, signal)).toBeNull();
    const refused = scripted({ [SPI]: spi, [VIEW]: () => new Response("", { status: 412 }) });
    const error = await failure(
      createPlatforms({ fetch: refused.fetch }).findCover(bilibili, signal),
    );
    expect(error.code).toBe("download_failed");
  });

  test("an abort propagates instead of reading as no cover", async () => {
    const { fetch } = scripted({ [SPI]: spi });
    const controller = new AbortController();
    controller.abort();
    const error = await failure(createPlatforms({ fetch }).findCover(bilibili, controller.signal));
    expect(error.code).toBe("canceled");
  });

  test("YouTube's thumbnail comes from the link; others have none; nothing is fetched", async () => {
    const { fetch, requests } = scripted({});
    const platforms = createPlatforms({ fetch });
    const youtube = {
      platform: "youtube",
      sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    } as const;
    expect(await platforms.findCover(youtube, signal)).toBe(
      "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    );
    for (const video of [
      { platform: "bilibili", sourceUrl: "https://www.bilibili.com/read/cv123" },
      { platform: "bilibili", sourceUrl: null },
      { platform: "web", sourceUrl: "https://media.example.com/talk.mp4" },
      { platform: "douyin", sourceUrl: "https://www.douyin.com/video/7300000000000000000" },
      { platform: "upload", sourceUrl: null },
    ] as const) {
      expect(await platforms.findCover(video, signal)).toBeNull();
    }
    expect(requests).toEqual([]);
  });
});

test("an abort while taking a cover is not swallowed with the extraction's failures", async () => {
  const controller = new AbortController();
  controller.abort();
  const media = { ffmpeg: tools.ffmpegPath, ffprobe: tools.ffprobePath };
  const dir = join(tmpdir(), "vb-cover-never-created");
  const taking = coverFromMedia(media, join(dir, "in.mp4"), dir, 10_000, controller.signal);
  expect((await failure(taking)).code).toBe("canceled");
});

describe("fetchCover refusals", () => {
  test("never fetches a private address, directly or through a redirect", async () => {
    const { fetch, urls } = scripted({
      "https://cdn.example.com/c.jpg": () =>
        new Response(null, { status: 302, headers: { location: "http://192.168.1.1/c.jpg" } }),
    });
    const platforms = createPlatforms({ fetch, ...tools });
    for (const url of [
      "http://127.0.0.1/c.jpg",
      "http://[::1]/c.jpg",
      "http://169.254.169.254/latest/meta-data",
      "http://0x7f000001/c.jpg",
      "http://localhost/c.jpg",
    ]) {
      const dest = await mkdtemp(join(tmpdir(), "vb-cover-"));
      expect((await failure(platforms.fetchCover(url, dest, signal))).code).toBe("download_failed");
      await rm(dest, { recursive: true, force: true });
    }
    expect(urls()).toEqual([]);
    const dest = await mkdtemp(join(tmpdir(), "vb-cover-"));
    const error = await failure(
      platforms.fetchCover("https://cdn.example.com/c.jpg", dest, signal),
    );
    expect(error.code).toBe("download_failed");
    expectNoAddress(error);
    expect(urls()).toEqual(["https://cdn.example.com/c.jpg"]);
    expect(await readdir(dest)).toEqual([]);
    await rm(dest, { recursive: true, force: true });
  });

  test("refuses a body over 8 MB, without the address", async () => {
    const body = new Uint8Array(8 * 1024 * 1024 + 1);
    const { fetch } = scripted({
      [SIGNED]: () => new Response(body, { headers: { "content-type": "image/png" } }),
    });
    const dest = await mkdtemp(join(tmpdir(), "vb-cover-"));
    const error = await failure(
      createPlatforms({ fetch, ...tools }).fetchCover(SIGNED, dest, signal),
    );
    expect(error.code).toBe("media_too_large");
    expectNoAddress(error);
    expect(await readdir(dest)).toEqual([]);
    await rm(dest, { recursive: true, force: true });
  });
});

// Real ffmpeg on generated media: a slip in the frame choice or the re-encoding goes unnoticed.
describe.skipIf(!ffmpeg || !ffprobe)("covers with ffmpeg", () => {
  let dir = "";
  const file = (name: string) => join(dir, name);
  const bytes = (name: string) => Bun.file(file(name)).bytes();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vb-covers-"));
    const make = (...args: string[]) => run([tools.ffmpegPath, "-v", "error", "-y", ...args]);
    // 5 s at 1280×720 that fades in from black, with a tone: the opening frame is black.
    make(
      ...["-f", "lavfi", "-i", "color=c=white:s=1280x720:r=10:d=5,fade=in:st=0:d=0.6"],
      ...["-f", "lavfi", "-i", "sine=f=440:d=5", "-shortest", "-c:v", "mpeg4", "-g", "10"],
      ...["-pix_fmt", "yuv420p", "-c:a", "aac", file("intro.mp4")],
    );
    const picture = (graph: string, name: string) =>
      make("-f", "lavfi", "-i", graph, "-frames:v", "1", file(name));
    picture("color=c=red:s=1000x500,format=rgba", "art.png");
    picture("color=c=blue:s=320x240", "small.jpg");
    // 52 megapixels in about 70 KB.
    picture("color=c=gray:s=7200x7200,format=gray", "huge.png");
    make(
      ...["-f", "lavfi", "-i", "sine=f=440:d=3", "-i", file("art.png")],
      ...["-map", "0:a", "-map", "1:v", "-c:a", "libmp3lame", "-c:v", "mjpeg"],
      ...["-disposition:v", "attached_pic", file("artwork.mp3")],
    );
    make("-f", "lavfi", "-i", "sine=f=440:d=3", "-c:a", "libmp3lame", file("plain.mp3"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const fromFile = async (name: string) => {
    const work = file(`job-${name}`);
    const media = await createPlatforms(tools).fetchMedia(
      { kind: "file", path: file(name), filename: name },
      work,
      signal,
      () => {},
    );
    return { media, work };
  };

  test("a video's cover is a frame from past its opening, at most 640 wide", async () => {
    const { media, work } = await fromFile("intro.mp4");
    expect(media.coverPath).toBe(join(work, "cover.jpg"));
    expect(probe(media.coverPath ?? "")).toBe("mjpeg,640,360");
    expect(brightness(media.coverPath ?? "")).toBeGreaterThan(200);
  });

  test("an audio file's embedded artwork becomes its cover", async () => {
    const { media } = await fromFile("artwork.mp3");
    expect(probe(media.coverPath ?? "")).toBe("mjpeg,640,320");
  });

  test("audio without artwork has no cover and is still transcribable", async () => {
    const { media, work } = await fromFile("plain.mp3");
    expect(media.coverPath).toBeNull();
    expect(await readdir(work)).toEqual(["audio.mp3"]);
  });

  test("a public media link's cover comes from the download, which is not kept", async () => {
    const video = await bytes("intro.mp4");
    const { fetch } = scripted({
      "https://media.example.com/talk.mp4": () =>
        new Response(video, { headers: { "content-type": "video/mp4" } }),
    });
    const work = file("job-web");
    const media = await createPlatforms({ fetch, ...tools }).fetchMedia(
      {
        kind: "source",
        source: {
          platform: "web",
          canonicalUrl: "https://media.example.com/talk.mp4",
          sourceKey: "web:talk",
        },
      },
      work,
      signal,
      () => {},
    );
    expect(media.coverPath).toBe(join(work, "cover.jpg"));
    expect((await readdir(work)).sort()).toEqual(["audio.mp3", "cover.jpg"]);
  });

  test("fetchCover re-encodes an image behind a public redirect, keeping only the JPEG", async () => {
    const png = await bytes("art.png");
    const { fetch } = scripted({
      [SIGNED]: () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://p3.douyinpic.com/a.png" },
        }),
      "https://p3.douyinpic.com/a.png": () =>
        new Response(png, { headers: { "content-type": "image/png" } }),
    });
    const dest = file("cover-png");
    const path = await createPlatforms({ fetch, ...tools }).fetchCover(SIGNED, dest, signal);
    expect(path).toBe(join(dest, "cover.jpg"));
    expect(probe(path)).toBe("mjpeg,640,320");
    expect(await readdir(dest)).toEqual(["cover.jpg"]);
  });

  test("fetchCover takes an image without a content type and never enlarges it", async () => {
    const jpeg = await bytes("small.jpg");
    const { fetch } = scripted({ [SIGNED]: () => new Response(jpeg) });
    const path = await createPlatforms({ fetch, ...tools }).fetchCover(
      SIGNED,
      file("cover-small"),
      signal,
    );
    expect(probe(path)).toBe("mjpeg,320,240");
  });

  test("fetchCover refuses what is not an image, by type or content, without the address", async () => {
    const png = await bytes("art.png");
    const video = await bytes("intro.mp4");
    const huge = await bytes("huge.png");
    for (const response of [
      // A real picture is still refused when the server says it is a page.
      () => new Response(png, { headers: { "content-type": "text/html" } }),
      () => new Response("GIF89a not really", { headers: { "content-type": "image/gif" } }),
      // Only image formats are opened: never a container (or a playlist) passed off as one.
      () => new Response(video, { headers: { "content-type": "image/jpeg" } }),
      // Too many pixels to decode safely, however small the file.
      () => new Response(huge, { headers: { "content-type": "image/png" } }),
    ]) {
      const { fetch } = scripted({ [SIGNED]: response });
      const dest = await mkdtemp(join(dir, "refused-"));
      const error = await failure(
        createPlatforms({ fetch, ...tools }).fetchCover(SIGNED, dest, signal),
      );
      expect(error.code).toBe("download_failed");
      expectNoAddress(error);
      expect(await readdir(dest)).toEqual([]);
    }
  });
});
