import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JobErrorCode } from "@verbatim/contract";
import { JobFailure } from "@verbatim/core";
import type { HttpProblem } from "../failures";
import { createPlatforms } from "../index";
import {
  checkDouyinCoverUrl,
  checkDouyinMediaUrl,
  chromeMajor,
  douyinRefusal,
  douyinUserAgent,
  fetchDouyin,
} from "./douyin";
import { DouyinGate, type GateClock } from "./douyin-gate";

// Douyin is never contacted: every request is answered from a script, and the media is made with
// ffmpeg in a temporary directory.

test("a media address is trusted only on Douyin's CDNs, or on its own play path", () => {
  for (const address of [
    "https://v5-dy-ov-experiment.zjcdn.com/abc/video/tos/cn/?a=6383&x-expires=1&x-signature=s",
    "https://v9-v2-mps-cdn.douyinvod.com/abc/video.mp4?sig=1",
    "https://zjcdn.com/video.mp4",
    "https://douyinvod.com/video.mp4",
    "https://www.douyin.com/aweme/v1/play/?video_id=v0200fg10000&line=0",
    "https://aweme.snssdk.com/aweme/v1/play/?video_id=v0200fg10000",
  ]) {
    expect(checkDouyinMediaUrl(address)?.toString()).toBe(address);
    expect(checkDouyinMediaUrl(new URL(address))?.toString()).toBe(address);
  }
  for (const address of [
    // Hosts that only look the part.
    "https://zjcdn.com.evil.example/video.mp4",
    "https://douyinvod.com.evil.example/video.mp4",
    "https://evilzjcdn.com/video.mp4",
    "https://evil.example/v5.zjcdn.com/video.mp4",
    "https://p3-pc-sign.douyinpic.com/cover.jpeg",
    "https://127.0.0.1/aweme/v1/play/",
    // Trusted hosts, reached some other way.
    "http://v5.zjcdn.com/video.mp4",
    "https://v5.zjcdn.com:8443/video.mp4",
    "https://user@v5.zjcdn.com/video.mp4",
    "https://user:secret@v5.zjcdn.com/video.mp4",
    "https://:secret@v5.zjcdn.com/video.mp4",
    "ftp://v5.zjcdn.com/video.mp4",
    // Douyin's own hosts, off the play path.
    "https://www.douyin.com/video/7412345678901234567",
    "https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=7412345678901234567",
    "https://www.douyin.com/aweme/v1/play/../web/aweme/detail/",
    "https://www.douyin.com/aweme/v1/playback",
    "https://aweme.snssdk.com/aweme/v1/feed/",
    "https://m.douyin.com/aweme/v1/play/?video_id=v0200fg10000",
    "https://play.aweme.snssdk.com/aweme/v1/play/?video_id=v0200fg10000",
    "not an address",
    "",
  ]) {
    expect({ address, trusted: checkDouyinMediaUrl(address) }).toEqual({ address, trusted: null });
  }
});

test("a cover address is trusted only on Douyin's picture CDN", () => {
  for (const address of [
    "https://p3-pc-sign.douyinpic.com/tos-cn-i-dy/a~tplv-dy-resize:330.jpeg?x-signature=SIG",
    "https://p9.douyinpic.com/poster.webp",
    "https://douyinpic.com/cover.jpeg",
  ]) {
    expect(checkDouyinCoverUrl(address)?.toString()).toBe(address);
  }
  for (const address of [
    "https://douyinpic.com.evil.example/cover.jpeg",
    "https://evildouyinpic.com/cover.jpeg",
    "https://evil.example/p3.douyinpic.com/cover.jpeg",
    "https://127.0.0.1/cover.jpeg",
    "http://p3.douyinpic.com/cover.jpeg",
    "https://p3.douyinpic.com:8443/cover.jpeg",
    "https://user:secret@p3.douyinpic.com/cover.jpeg",
    // Where the video is, not its picture.
    "https://v5.zjcdn.com/video.mp4",
    "not an address",
  ]) {
    expect({ address, trusted: checkDouyinCoverUrl(address) }).toEqual({ address, trusted: null });
  }
});

const ID = "7412345678901234567";
const DETAIL = `https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=${ID}&aid=6383`;
const source = {
  platform: "douyin",
  canonicalUrl: `https://www.douyin.com/video/${ID}`,
  sourceKey: `douyin:${ID}`,
} as const;

/** A signed address like the ones Douyin lists: neither host nor signature may leave the call. */
const cdn = (host: string, name: string) =>
  `https://${host}/${name}/video/tos/cn/?a=6383&x-expires=1790000000&x-signature=SIG${name}`;
const PLAY = "https://www.douyin.com/aweme/v1/play/?video_id=v0200fg10000&line=0";
/** A signed cover address like the ones Douyin lists. */
const pic = (host: string, name: string) =>
  `https://${host}/tos-cn-i-dy/${name}~tplv-dy-resize:330.jpeg?x-expires=1790000000&x-signature=SIG${name}`;

type Sent = { url: string; headers: Record<string, string>; redirect: string | undefined };

/**
 * Answers scripted addresses (404 otherwise; a route may throw, as a dropped connection does) and
 * records every request with the headers it carried.
 */
function scripted(routes: Record<string, () => Response>) {
  const requests: Sent[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = Object.fromEntries(new Headers(init?.headers));
    requests.push({ url, headers, redirect: init?.redirect });
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return routes[url]?.() ?? new Response("missing", { status: 404 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requests, urls: () => requests.map((request) => request.url) };
}

/** Douyin's answer for a public video: `video` and `extra` replace parts of it. */
function answer(video: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return () =>
    Response.json({
      status_code: 0,
      aweme_detail: {
        aweme_id: ID,
        desc: "三分钟讲清楚复利\n#理财 #复利",
        duration: 2_000,
        aweme_type: 0,
        images: null,
        status: { is_delete: false, private_status: 0 },
        video: {
          duration: 2_000,
          play_addr: { url_list: [cdn("v5-hl-zenl-ov.zjcdn.com", "default")] },
          bit_rate: [],
          bit_rate_audio: null,
          ...video,
        },
        ...extra,
      },
    });
}

function fakeClock() {
  let now = Date.UTC(2026, 9, 6, 12);
  const sleeps: number[] = [];
  const clock: GateClock = {
    now: () => now,
    async sleep(ms) {
      sleeps.push(ms);
      now += ms;
    },
  };
  const pass = (ms: number) => {
    now += ms;
  };
  return { clock, sleeps, pass };
}

const which = (name: string) =>
  Bun.which(name) ?? Bun.which(name, { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffmpeg = which("ffmpeg");
const ffprobe = which("ffprobe");
const tools = { ffmpeg: ffmpeg ?? "ffmpeg", ffprobe: ffprobe ?? "ffprobe" };
const HOURS = 3_600_000;
const signal = new AbortController().signal;

/** Fetches of the one video against scripted answers, through one gate, with what the gate logged. */
function scene(
  routes: Record<string, () => Response>,
  limits: { maxDownloadBytes?: number; chromeAgent?: string } = {},
) {
  const script = scripted(routes);
  const time = fakeClock();
  const logged: string[] = [];
  const gate = new DouyinGate({ clock: time.clock, log: (line) => logged.push(line) });
  const progress: number[] = [];
  const fetchInto = (workDir: string) =>
    fetchDouyin(
      {
        fetch: script.fetch,
        tools,
        maxDurationMs: 3 * HOURS,
        maxDownloadBytes: limits.maxDownloadBytes ?? 10_000_000,
        chromeAgent: limits.chromeAgent ?? null,
      },
      gate,
      source,
      workDir,
      signal,
      (percent) => progress.push(percent),
    );
  return { ...script, ...time, logged, progress, fetchInto };
}

/** Never created: these fetches fail before anything is downloaded. */
const NOWHERE = join(tmpdir(), "vb-douyin-never-created");

async function failure(promise: Promise<unknown>): Promise<JobFailure> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof JobFailure) return error;
    throw error;
  }
  throw new Error("expected a failure");
}

function expectNoAddress(text: string) {
  for (const piece of ["://", "zjcdn", "douyinvod", "douyin.com", "SIG", "x-signature"]) {
    expect(text).not.toContain(piece);
  }
}

const REFUSED =
  "抖音暂时拒绝了服务器的请求，可以稍后重试，或在电脑上用浏览器扩展交给 Verbatim，或把视频保存下来后上传";
const UNREACHABLE =
  "连接抖音失败，请稍后重试，或在电脑上用浏览器扩展交给 Verbatim，或把视频保存下来后上传";

test("only Douyin saying no is a refusal: a 4xx or a redirect, never a request that did not get through", () => {
  const status = (code: number): HttpProblem => ({ kind: "status", status: code, code: null });
  const refusals: [HttpProblem, string][] = [
    [status(400), "HTTP 400"],
    [status(403), "HTTP 403"],
    [status(429), "HTTP 429"],
    [status(444), "HTTP 444"],
    [status(499), "HTTP 499"],
    [{ kind: "redirect" }, "redirect"],
  ];
  for (const [problem, kind] of refusals) {
    expect({ problem, refusal: douyinRefusal(problem) }).toEqual({ problem, refusal: kind });
  }
  const notRefusals: HttpProblem[] = [
    status(500),
    status(502),
    status(503),
    status(599),
    { kind: "network" },
    { kind: "timeout" },
    { kind: "deadline" },
    { kind: "too_large" },
    { kind: "invalid" },
    { kind: "stream_error", code: null },
  ];
  for (const problem of notRefusals) {
    expect({ problem, refusal: douyinRefusal(problem) }).toEqual({ problem, refusal: null });
  }
});

test("the detail request is the player's own: its headers and two parameters, no cookie, no signature", async () => {
  const { fetchInto, requests } = scene({ [DETAIL]: () => Response.json({ aweme_detail: null }) });
  await failure(fetchInto(NOWHERE));
  expect(requests).toHaveLength(1);
  const [sent] = requests;
  const url = new URL(sent?.url ?? "");
  expect(`${url.origin}${url.pathname}`).toBe("https://www.douyin.com/aweme/v1/web/aweme/detail/");
  expect([...url.searchParams]).toEqual([
    ["aweme_id", ID],
    ["aid", "6383"],
  ]);
  expect(sent?.headers).toEqual({
    "user-agent": douyinUserAgent(),
    accept: "application/json, text/plain, */*",
    origin: "https://open.douyin.com",
    referer: "https://open.douyin.com/",
    "sec-fetch-site": "same-site",
    "sec-fetch-mode": "cors",
    "sec-fetch-dest": "empty",
  });
  expect(douyinUserAgent()).toMatch(
    /^Mozilla\/5\.0 \([^)]+\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/,
  );
  // A redirect (to a verification page, say) is never followed.
  expect(sent?.redirect).toBe("manual");
});

test("the Chrome Douyin hears of is the version of the day: it moves on with the calendar, never ahead of what is out", () => {
  const DAY = 24 * HOURS;
  const noon = (date: string) => Date.parse(`${date}T12:00:00Z`);
  // Google's calendar: 153 on 2026-09-08, then a new version every two weeks.
  const released = (at: number) => 153 + Math.floor((at - noon("2026-09-08")) / (14 * DAY));
  // The day it was written (156 out for five days, still reaching people), and a year on.
  expect(chromeMajor(noon("2026-10-25"))).toBe(155);
  expect(chromeMajor(noon("2027-09-08"))).toBe(176);
  expect(douyinUserAgent(noon("2026-10-25"))).toContain(" Chrome/155.0.0.0 ");
  let before = chromeMajor(noon("2026-09-08"));
  for (let at = noon("2026-09-08"); at < noon("2029-09-08"); at += DAY) {
    const major = chromeMajor(at);
    // Never a version that is not out yet, and never more than a few behind in a year.
    expect(major).toBeLessThanOrEqual(released(at));
    expect(major).toBeGreaterThanOrEqual(
      released(at) - 1 - Math.ceil((at - noon("2026-09-08")) / (120 * DAY)),
    );
    expect(major).toBeGreaterThanOrEqual(before);
    before = major;
  }
});

test("an agent set for Douyin is what every Douyin request carries", async () => {
  const { fetchInto, requests } = scene(
    { [DETAIL]: () => Response.json({ aweme_detail: null }) },
    { chromeAgent: "Mozilla/5.0 (Macintosh) Chrome/999.0.0.0" },
  );
  await failure(fetchInto(NOWHERE));
  expect(requests.map((sent) => sent.headers["user-agent"])).toEqual([
    "Mozilla/5.0 (Macintosh) Chrome/999.0.0.0",
  ]);
});

describe("what Douyin answers about the video", () => {
  const tooLongFor = 3 * HOURS + 1;
  const cases: [string, () => Response, JobErrorCode, string][] = [
    [
      "a video that is not public",
      () =>
        Response.json({
          status_code: 0,
          aweme_detail: null,
          filter_detail: { aweme_id: ID, filter_reason: "status_self_see" },
        }),
      "source_unavailable",
      "这条抖音视频不公开或已被删除",
    ],
    [
      "a null detail, with no filter to say why",
      () => Response.json({ status_code: 0, aweme_detail: null }),
      "source_unavailable",
      "这条抖音视频不公开或已被删除",
    ],
    [
      "only a filter, without the detail field",
      () => Response.json({ status_code: 0, filter_detail: { filter_reason: "status_audit" } }),
      "source_unavailable",
      "这条抖音视频不公开或已被删除",
    ],
    [
      "a removed video",
      answer({}, { status: { is_delete: true, private_status: 0 } }),
      "source_unavailable",
      "这条抖音视频不公开或已被删除",
    ],
    [
      "a private video",
      answer({}, { status: { is_delete: false, private_status: 1 } }),
      "source_unavailable",
      "这条抖音视频不公开或已被删除",
    ],
    [
      "an image post",
      answer({}, { aweme_type: 68, images: [{ uri: "tos-cn-i-0813/abc" }] }),
      "source_unsupported",
      "这是抖音图文作品，没有可转录的视频",
    ],
    [
      "a video longer than the limit",
      answer({}, { duration: tooLongFor }),
      "media_too_long",
      "视频超过 3 小时的时长上限",
    ],
    [
      "a length given only with the video itself",
      answer({ duration: tooLongFor }, { duration: undefined }),
      "media_too_long",
      "视频超过 3 小时的时长上限",
    ],
    [
      "another video than the one asked for",
      answer({}, { aweme_id: "7499999999999999999" }),
      "download_failed",
      "抖音返回的不是这条视频",
    ],
    [
      "no address the server may download from",
      answer({
        play_addr: { url_list: ["https://evil.example/video.mp4", "http://v5.zjcdn.com/a.mp4"] },
        bit_rate: [{ bit_rate: 1, play_addr: { url_list: ["https://zjcdn.com.evil.example/a"] } }],
      }),
      "download_failed",
      "抖音没有返回可用的视频地址",
    ],
  ];

  test.each(cases)(
    "%s fails with its own reason, before anything is downloaded",
    async (_, response, code, detail) => {
      const { fetchInto, urls, logged } = scene({ [DETAIL]: response });
      const error = await failure(fetchInto(NOWHERE));
      expect({ code: error.code, detail: error.detail }).toEqual({ code, detail });
      expect(urls()).toEqual([DETAIL]);
      // Douyin answered: this is not a refusal, and nothing is paused.
      expect(logged).toEqual([]);
      await failure(fetchInto(NOWHERE));
      expect(urls()).toEqual([DETAIL, DETAIL]);
    },
  );
});

describe("when Douyin turns the server away", () => {
  const cases: [string, () => Response, string][] = [
    ["HTTP 403", () => new Response("Forbidden", { status: 403 }), "HTTP 403"],
    ["HTTP 429", () => new Response("", { status: 429 }), "HTTP 429"],
    ["HTTP 444", () => new Response(null, { status: 444 }), "HTTP 444"],
    [
      "a redirect",
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://www.douyin.com/verify?next=SIGcaptcha" },
        }),
      "redirect",
    ],
    ["200 with an empty body", () => new Response(""), "empty"],
    ["200 with a page instead of JSON", () => new Response("<html>SIGpage</html>"), "not_json"],
    ["200 with JSON that is not an object", () => Response.json(["SIGlist"]), "not_json"],
    ["200 without the detail", () => Response.json({ status_code: 0 }), "no_detail"],
    [
      "200 with the detail in another shape",
      () => Response.json({ status_code: 8, aweme_detail: "SIGtext" }),
      "no_detail",
    ],
  ];

  test.each(cases)(
    "%s is a refusal: said so, asked once, and then left alone",
    async (_, response, kind) => {
      const { fetchInto, urls, logged, sleeps } = scene({ [DETAIL]: response });
      const error = await failure(fetchInto(NOWHERE));
      expect({ code: error.code, detail: error.detail }).toEqual({
        code: "download_failed",
        detail: REFUSED,
      });
      expect(urls()).toEqual([DETAIL]);

      // The next video is not even asked for.
      const paused = await failure(fetchInto(NOWHERE));
      expect(paused.code).toBe("download_failed");
      expect(paused.detail).toBe(
        "抖音暂时拒绝了服务器的请求，约 30 分钟后可再试，或在电脑上用浏览器扩展交给 Verbatim，或把视频保存下来后上传",
      );
      expect(urls()).toEqual([DETAIL]);
      expect(sleeps).toEqual([]);

      // The log says what kind of refusal it was, and nothing of what was received.
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain(kind);
      for (const text of [...logged, error.message, paused.message]) expectNoAddress(text);
    },
  );
});

describe("when the request does not get through", () => {
  const cases: [string, () => Response][] = [
    [
      "a dropped connection",
      () => {
        throw new TypeError("fetch failed: https://www.douyin.com/?x-signature=SIGdropped");
      },
    ],
    ["HTTP 500", () => new Response("SIGerror", { status: 500 })],
    ["HTTP 503", () => new Response("", { status: 503 })],
    ["a body past the size limit", () => new Response(new Uint8Array(2 * 1024 * 1024 + 1))],
  ];

  test.each(cases)("%s fails this job only: asked once, nothing paused", async (_, response) => {
    const { fetchInto, urls, logged, sleeps } = scene({ [DETAIL]: response });
    const error = await failure(fetchInto(NOWHERE));
    expect({ code: error.code, detail: error.detail }).toEqual({
      code: "download_failed",
      detail: UNREACHABLE,
    });
    expect(urls()).toEqual([DETAIL]);
    expect(logged).toEqual([]);
    expectNoAddress(error.message);

    // The next video is asked for, the usual four seconds after this request ended.
    await failure(fetchInto(NOWHERE));
    expect(urls()).toEqual([DETAIL, DETAIL]);
    expect(sleeps).toEqual([4_000]);
  });

  test("it leaves the run of refusals as it was: neither one more, nor a fresh start", async () => {
    const forbidden = () => new Response("", { status: 403 });
    const answers = [forbidden, () => new Response("", { status: 503 }), forbidden];
    const { fetchInto, urls, pass } = scene({
      [DETAIL]: () => (answers.shift() ?? forbidden)(),
    });
    expect((await failure(fetchInto(NOWHERE))).detail).toBe(REFUSED);
    pass(30 * 60_000);
    expect((await failure(fetchInto(NOWHERE))).detail).toBe(UNREACHABLE);
    // Refused again: the second refusal in a row, so an hour, not half of one nor two.
    expect((await failure(fetchInto(NOWHERE))).detail).toBe(REFUSED);
    expect((await failure(fetchInto(NOWHERE))).detail).toBe(
      "抖音暂时拒绝了服务器的请求，约 1 小时后可再试，或在电脑上用浏览器扩展交给 Verbatim，或把视频保存下来后上传",
    );
    expect(urls()).toEqual([DETAIL, DETAIL, DETAIL]);
  });
});

test("the job's own abort is not a refusal", async () => {
  const controller = new AbortController();
  const script = scripted({
    [DETAIL]: () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    },
  });
  const logged: string[] = [];
  const gate = new DouyinGate({ clock: fakeClock().clock, log: (line) => logged.push(line) });
  const context = { fetch: script.fetch, tools, maxDurationMs: HOURS, maxDownloadBytes: 1 };
  const aborted = fetchDouyin(context, gate, source, NOWHERE, controller.signal, () => {});
  expect((await failure(aborted)).code).toBe("canceled");
  expect(logged).toEqual([]);
  // Not paused: the next job asks Douyin.
  await failure(fetchDouyin(context, gate, source, NOWHERE, signal, () => {}));
  expect(script.urls()).toEqual([DETAIL, DETAIL]);
});

test("a stored address that is not a Douyin video page is refused without a request", async () => {
  const script = scripted({});
  const gate = new DouyinGate({ clock: fakeClock().clock, log: () => {} });
  const context = { fetch: script.fetch, tools, maxDurationMs: HOURS, maxDownloadBytes: 1 };
  for (const canonicalUrl of ["https://www.douyin.com/user/MS4wLjAB", "not an address"]) {
    const error = await failure(
      fetchDouyin(context, gate, { ...source, canonicalUrl }, NOWHERE, signal, () => {}),
    );
    expect(error.code).toBe("source_unsupported");
  }
  expect(script.urls()).toEqual([]);
});

// The whole path against a scripted Douyin: which file is chosen, what is tried after a failure,
// and what comes out.
describe.skipIf(!ffmpeg || !ffprobe)("fetchDouyin", () => {
  let dir = "";
  let clip = new Uint8Array();
  let track = new Uint8Array();
  let picture = new Uint8Array();
  const image = () => new Response(picture, { headers: { "content-type": "image/png" } });
  const video = () =>
    new Response(clip, {
      headers: { "content-type": "video/mp4", "content-length": String(clip.byteLength) },
    });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vb-douyin-"));
    const make = (...args: string[]) => {
      const made = Bun.spawnSync([ffmpeg ?? "ffmpeg", "-v", "error", "-y", ...args]);
      expect(made.exitCode).toBe(0);
    };
    // 2 s of picture and sound, as Douyin's muxed renditions are; 3 s of sound alone, as its
    // separate audio track is. The length tells which one was transcribed.
    make(
      ...["-f", "lavfi", "-i", "testsrc=s=160x120:r=10:d=2"],
      ...["-f", "lavfi", "-i", "sine=f=440:d=2", "-shortest"],
      ...["-c:v", "mpeg4", "-pix_fmt", "yuv420p", "-c:a", "aac", join(dir, "clip.mp4")],
    );
    make("-f", "lavfi", "-i", "sine=f=440:d=3", "-c:a", "aac", join(dir, "track.m4a"));
    make("-f", "lavfi", "-i", "testsrc=s=64x48", "-frames:v", "1", join(dir, "picture.png"));
    clip = await Bun.file(join(dir, "clip.mp4")).bytes();
    track = await Bun.file(join(dir, "track.m4a")).bytes();
    picture = await Bun.file(join(dir, "picture.png")).bytes();
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const workDir = async (name: string) => {
    const work = join(dir, name);
    await Bun.write(join(work, ".keep"), "");
    return work;
  };
  const kept = async (work: string) =>
    (await readdir(work)).filter((name) => name !== ".keep").sort();

  test("takes the smallest rendition, going down its addresses past junk and a refusal", async () => {
    const junk = cdn("v5-dy-ov-experiment.zjcdn.com", "small-a");
    const forbidden = cdn("v9-v2-mps-cdn.douyinvod.com", "small-b");
    const small = [junk, forbidden, PLAY];
    const big = cdn("v5-hl-zenl-ov.zjcdn.com", "big");
    const unsized = cdn("v5-hl-zenl-ov.zjcdn.com", "unsized");
    const { fetchInto, requests, urls, progress } = scene({
      [DETAIL]: answer({
        bit_rate: [
          {
            gear_name: "adapt_1080",
            bit_rate: 2_000_000,
            play_addr: { url_list: [big], data_size: 13_100_000 },
          },
          {
            gear_name: "adapt_lowest",
            bit_rate: 400_000,
            play_addr: { url_list: small, data_size: 3_650_000 },
          },
          {
            gear_name: "adapt_540",
            bit_rate: 300_000,
            play_addr: { url_list: [unsized], data_size: null },
          },
        ],
      }),
      [junk]: () =>
        new Response("<html>请求被拦截</html>", { headers: { "content-type": "video/mp4" } }),
      [forbidden]: () => new Response("", { status: 403 }),
      [PLAY]: video,
    });
    const work = await workDir("smallest");
    const media = await fetchInto(work);

    expect(urls()).toEqual([DETAIL, ...small]);
    // The caption on one line; picture and sound from the download, which is not kept.
    expect(media.title).toBe("三分钟讲清楚复利 #理财 #复利");
    expect(Math.abs(media.durationMs - 2_000)).toBeLessThan(150);
    expect(media.audioPath).toBe(join(work, "audio.mp3"));
    expect(media.coverPath).toBe(join(work, "cover.jpg"));
    expect(media.coverUrl).toBeNull();
    expect(media.subtitles).toBeNull();
    expect(await kept(work)).toEqual(["audio.mp3", "cover.jpg"]);
    // Downloading is the first 80 percent.
    expect(progress.at(-1)).toBe(100);
    expect(Math.max(...progress.slice(0, -1))).toBe(80);
    // Every download goes out as the web page's player would ask, without a cookie.
    for (const sent of requests.slice(1)) {
      expect(sent.headers).toEqual({
        "user-agent": douyinUserAgent(),
        referer: "https://www.douyin.com/",
        "accept-encoding": "identity",
      });
    }
  });

  test("renditions without a size come after the sized ones, lowest bitrate first", async () => {
    const high = cdn("v5.zjcdn.com", "high");
    const low = cdn("v5.zjcdn.com", "low");
    const sized = cdn("v5.zjcdn.com", "sized");
    const { fetchInto, urls } = scene({
      [DETAIL]: answer(
        {
          bit_rate: [
            { bit_rate: 900_000, play_addr: { url_list: [high], data_size: null } },
            { bit_rate: 300_000, play_addr: { url_list: [low] } },
            { bit_rate: 2_000_000, play_addr: { url_list: [sized], data_size: 5_000_000 } },
          ],
        },
        { desc: " \n " },
      ),
      [sized]: () => new Response("", { status: 403 }),
      [low]: video,
    });
    const media = await fetchInto(await workDir("unsized"));
    expect(urls()).toEqual([DETAIL, sized, low]);
    expect(Math.abs(media.durationMs - 2_000)).toBeLessThan(150);
    // A video without a caption still gets a name.
    expect(media.title).toBe("抖音视频");
  });

  test("a file over the download limit is refused as too large, and no other address is tried", async () => {
    const first = cdn("v5.zjcdn.com", "first");
    const second = cdn("v5.zjcdn.com", "second");
    const { fetchInto, urls } = scene(
      {
        [DETAIL]: answer({ play_addr: { url_list: [first, second] } }),
        [first]: video,
        [second]: video,
      },
      { maxDownloadBytes: 1_000 },
    );
    const work = await workDir("too-large");
    const error = await failure(fetchInto(work));
    expect(error.code).toBe("media_too_large");
    expectNoAddress(error.message);
    expect(urls()).toEqual([DETAIL, first]);
    expect(await kept(work)).toEqual([]);
  });

  test("a separate audio track is taken instead of any rendition", async () => {
    const audio = {
      main_url: cdn("v26-web.douyinvod.com", "media-audio-und-mp4a"),
      backup_url: cdn("v3-web.douyinvod.com", "media-audio-backup"),
      fallback_url: cdn("v5.zjcdn.com", "media-audio-fallback"),
    };
    const rendition = cdn("v5.zjcdn.com", "rendition");
    const { fetchInto, urls } = scene({
      [DETAIL]: answer({
        bit_rate: [{ bit_rate: 400_000, play_addr: { url_list: [rendition], data_size: 1_000 } }],
        bit_rate_audio: [{ audio_meta: { url_list: audio, bitrate: 64_000 }, audio_quality: 1 }],
      }),
      [audio.main_url]: () => new Response("", { status: 403 }),
      [audio.backup_url]: () => new Response(track, { headers: { "content-type": "video/mp4" } }),
      [rendition]: video,
    });
    const work = await workDir("audio-track");
    const media = await fetchInto(work);
    expect(urls()).toEqual([DETAIL, audio.main_url, audio.backup_url]);
    expect(Math.abs(media.durationMs - 3_000)).toBeLessThan(150);
    // Sound alone has no picture to take a cover from, and this answer names no cover.
    expect(media.coverPath).toBeNull();
    expect(await kept(work)).toEqual(["audio.mp3"]);
  });

  /** An answer whose sound is a separate track, as most of Douyin's are. */
  const soundOnly = (covers: Record<string, unknown>) => {
    const sound = cdn("v26-web.douyinvod.com", "media-audio-und-mp4a");
    return {
      sound,
      routes: {
        [DETAIL]: answer({
          bit_rate_audio: [{ audio_meta: { url_list: [sound] }, audio_quality: 1 }],
          ...covers,
        }),
        [sound]: () => new Response(track, { headers: { "content-type": "video/mp4" } }),
      },
    };
  };

  test("sound that came without a picture gets Douyin's own cover, from its mirror if need be", async () => {
    const chosen = [
      pic("p3-pc-sign.douyinpic.com", "chosen"),
      pic("p9-pc-sign.douyinpic.com", "chosen"),
    ];
    const frame = pic("p3-pc-sign.douyinpic.com", "frame");
    const { sound, routes } = soundOnly({
      cover: { url_list: chosen },
      origin_cover: { url_list: [frame] },
    });
    const { fetchInto, urls } = scene({
      ...routes,
      [chosen[0] as string]: () => new Response("", { status: 403 }),
      [chosen[1] as string]: image,
      [frame]: image,
    });
    const work = await workDir("audio-cover");
    const media = await fetchInto(work);
    expect(urls()).toEqual([DETAIL, sound, ...chosen]);
    expect(media.coverPath).toBe(join(work, "cover.jpg"));
    // Signed, so never handed on as an address to keep.
    expect(media.coverUrl).toBeNull();
    expect(await kept(work)).toEqual(["audio.mp3", "cover.jpg"]);
    const made = Bun.spawnSync([ffprobe ?? "ffprobe", "-v", "error", join(work, "cover.jpg")]);
    expect(made.exitCode).toBe(0);
  });

  test("a cover that cannot be had leaves the video without one, and the job goes on", async () => {
    const offCdn = "https://evil.example/cover.jpeg?x-signature=SIGoff";
    const moved = pic("p3-pc-sign.douyinpic.com", "moved");
    const page = pic("p9-pc-sign.douyinpic.com", "page");
    const third = pic("p3-pc-sign.douyinpic.com", "third");
    const { sound, routes } = soundOnly({
      // Addresses off Douyin's picture CDN are passed over; two that fail are enough.
      cover: { url_list: [offCdn, "http://p3.douyinpic.com/plain.jpeg", moved, page] },
      origin_cover: { url_list: [third] },
    });
    const { fetchInto, urls } = scene({
      ...routes,
      [offCdn]: image,
      [moved]: () => new Response("", { status: 302, headers: { location: offCdn } }),
      [page]: () => new Response("<html>", { headers: { "content-type": "text/html" } }),
      [third]: image,
    });
    const work = await workDir("audio-no-cover");
    const media = await fetchInto(work);
    expect(urls()).toEqual([DETAIL, sound, moved, page]);
    expect(Math.abs(media.durationMs - 3_000)).toBeLessThan(150);
    expect(media.coverPath).toBeNull();
    expect(await kept(work)).toEqual(["audio.mp3"]);
  });

  test("a video with a picture takes its cover from a frame: Douyin's cover is not asked for", async () => {
    const cover = pic("p3-pc-sign.douyinpic.com", "unused");
    const muxed = cdn("v5-hl-zenl-ov.zjcdn.com", "default");
    const { fetchInto, urls } = scene({
      [DETAIL]: answer({ cover: { url_list: [cover] } }),
      [muxed]: video,
      [cover]: image,
    });
    const work = await workDir("frame-cover");
    const media = await fetchInto(work);
    expect(urls()).toEqual([DETAIL, muxed]);
    expect(media.coverPath).toBe(join(work, "cover.jpg"));
  });

  test("without renditions, the default address; a redirect is followed only onto Douyin's CDN", async () => {
    const onCdn = cdn("v5-dy-ov-experiment.zjcdn.com", "redirected");
    const elsewhere = "https://evil.example/video.mp4?x-signature=SIGelsewhere";
    const viaSnssdk = "https://aweme.snssdk.com/aweme/v1/play/?video_id=v0200fg10000";
    const redirect = (location: string) => () =>
      new Response(null, { status: 302, headers: { location } });
    const { fetchInto, urls } = scene({
      [DETAIL]: answer({ play_addr: { url_list: [viaSnssdk, PLAY] } }),
      [viaSnssdk]: redirect(elsewhere),
      [elsewhere]: video,
      [PLAY]: redirect(onCdn),
      [onCdn]: video,
    });
    const media = await fetchInto(await workDir("redirects"));
    expect(urls()).toEqual([DETAIL, viaSnssdk, PLAY, onCdn]);
    expect(Math.abs(media.durationMs - 2_000)).toBeLessThan(150);
  });

  test("a redirect off Douyin's CDN fails the download, without the address", async () => {
    const elsewhere = "https://evil.example/video.mp4?x-signature=SIGelsewhere";
    const { fetchInto, urls } = scene({
      [DETAIL]: answer({ play_addr: { url_list: [PLAY] } }),
      [PLAY]: () => new Response(null, { status: 302, headers: { location: elsewhere } }),
      [elsewhere]: video,
    });
    const work = await workDir("redirected-away");
    const error = await failure(fetchInto(work));
    expect({ code: error.code, detail: error.detail }).toEqual({
      code: "download_failed",
      detail: "抖音视频跳转到了不允许的地址",
    });
    expect(urls()).toEqual([DETAIL, PLAY]);
    expect(await kept(work)).toEqual([]);
  });

  test("addresses that are not trusted are passed over, and six that fail are enough", async () => {
    const tiers = ["a", "b", "c"].map((tier) =>
      [1, 2, 3].map((n) => cdn("v5.zjcdn.com", `${tier}${n}`)),
    );
    const { fetchInto, urls } = scene({
      [DETAIL]: answer({
        bit_rate: tiers.map((url_list, index) => ({
          bit_rate: 1_000 * (index + 1),
          play_addr: {
            url_list: ["https://evil.example/video.mp4", ...url_list],
            data_size: 1_000 * (index + 1),
          },
        })),
      }),
      "https://evil.example/video.mp4": video,
    });
    const work = await workDir("all-fail");
    const error = await failure(fetchInto(work));
    expect({ code: error.code, detail: error.detail }).toEqual({
      code: "download_failed",
      detail: "抖音视频下载失败（HTTP 404）",
    });
    expectNoAddress(error.message);
    expect(urls()).toEqual([DETAIL, ...tiers.flat().slice(0, 6)]);
    expect(await kept(work)).toEqual([]);
  });

  test("createPlatforms fetches a Douyin source itself; 小鹅通 and YouTube still need the extension", async () => {
    const { fetch } = scripted({
      [DETAIL]: answer(),
      [cdn("v5-hl-zenl-ov.zjcdn.com", "default")]: video,
    });
    const platforms = createPlatforms({
      fetch,
      ffmpegPath: tools.ffmpeg,
      ffprobePath: tools.ffprobe,
    });
    const work = await workDir("platforms");
    const media = await platforms.fetchMedia({ kind: "source", source }, work, signal, () => {});
    expect(media.title).toBe("三分钟讲清楚复利 #理财 #复利");
    expect(await kept(work)).toEqual(["audio.mp3", "cover.jpg"]);
    // The agent set in the configuration reaches Douyin; without one it is the Chrome of the day.
    const set = scripted({
      [DETAIL]: answer(),
      [cdn("v5-hl-zenl-ov.zjcdn.com", "default")]: video,
    });
    const told = createPlatforms({
      fetch: set.fetch,
      ffmpegPath: tools.ffmpeg,
      ffprobePath: tools.ffprobe,
      douyinUserAgent: " Mozilla/5.0 (X11) Chrome/1.0.0.0 ",
    });
    await told.fetchMedia({ kind: "source", source }, await workDir("told"), signal, () => {});
    expect(new Set(set.requests.map((sent) => sent.headers["user-agent"]))).toEqual(
      new Set(["Mozilla/5.0 (X11) Chrome/1.0.0.0"]),
    );
    for (const other of [
      {
        platform: "xiaoe",
        canonicalUrl: "https://a.h5.xet.pomoho.com/p/course/video/v_1234567",
        sourceKey: "xiaoe:1",
      },
      {
        platform: "youtube",
        canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        sourceKey: "youtube:1",
      },
    ] as const) {
      const error = await failure(
        platforms.fetchMedia({ kind: "source", source: other }, work, signal, () => {}),
      );
      expect({ code: error.code, detail: error.detail }).toEqual({
        code: "source_unsupported",
        detail: "该平台的内容需要通过浏览器扩展导入",
      });
    }
  });
});
