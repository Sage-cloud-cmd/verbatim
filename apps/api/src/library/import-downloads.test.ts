import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CreateVideoResponse,
  type ImportRequest,
  type JobError,
  type TranscriptState,
} from "@verbatim/contract";
import { DomainError, JobFailure, type Library } from "@verbatim/core";
import { claimNextJob, findJob, jobs, requeueExpiredLeases, storedAudio, user } from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { testServer } from "../testing";
import {
  createImportDownloads,
  type ImportDownloads,
  type ImportDownloadsDeps,
} from "./import-downloads";
import { createLibrary } from "./library";

/** One call of the adapter's download: what it was given, and the test deciding how it ends. */
type Download = {
  mediaUrls: readonly string[];
  signal: AbortSignal;
  finish: (failure?: Error) => void;
};

let server: ReturnType<typeof testServer>;
let downloading: Download[];
let logged: string[];
let made: ImportDownloads[];

/** Downloads that end when the test says so, or when they are called off. */
const platforms = fakePlatforms({
  downloadEphemeral(_source, mediaUrls, destDir, signal) {
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new JobFailure("canceled")), { once: true });
      const finish = (failure?: Error) => {
        if (failure) return reject(failure);
        mkdirSync(destDir, { recursive: true });
        const path = join(destDir, "page-audio.m4a");
        writeFileSync(path, "the audio");
        resolve({ path, bytes: 9 });
      };
      downloading.push({ mediaUrls, signal, finish });
    });
  },
});

beforeEach(() => {
  downloading = [];
  logged = [];
  made = [];
  server = testServer({ platforms, limits: { maxActiveJobsPerUser: 2 } });
  for (const id of ["alice", "bob"]) {
    server.db
      .insert(user)
      .values({ id, name: id, email: `${id}@example.test` })
      .run();
  }
});
afterEach(async () => {
  for (const downloads of made) await downloads.stop();
  server.cleanup();
});

/** A library over the test database whose downloads the test can time and listen to. */
function setup(options: Partial<ImportDownloadsDeps> = {}) {
  const downloads = createImportDownloads({
    db: server.db,
    platforms,
    paths: server.paths,
    log: (line) => logged.push(line),
    ...options,
  });
  made.push(downloads);
  const library: Library = createLibrary({
    db: server.db,
    platforms,
    paths: server.paths,
    limits: server.config.limits,
    downloads,
  });
  return { downloads, library };
}

const SIGNED = "https://encrypt-k-vod.xet.tech/9764/audio.mp3?sign=SIGNED-SECRET-123&t=66f0";
const BACKUP = "https://ttv-tos.xet.tech/lookback/index.m3u8?sign=SIGNED-SECRET-456&t=66f0";

function lesson(
  n: number,
  mediaUrl = SIGNED,
  backupMediaUrls?: string[],
): Extract<ImportRequest, { kind: "media" }> {
  return {
    kind: "media",
    pageUrl: `https://appabc.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e${n}`,
    title: `第 ${n} 课`,
    mediaUrl,
    ...(backupMediaUrls ? { backupMediaUrls } : {}),
  };
}

async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "accepted";
}

const transcriptOf = async (library: Library, id: string) =>
  (await library.getVideo("alice", id)).transcript;
/** The audio a worker would read for the video (`mediaInput` asks the same). */
const audioOf = (id: string) => storedAudio(server.db, server.paths, id, null);

test("handing a page's audio over is answered at once, and the video is there, fetching, meanwhile", async () => {
  const token = server.tokens.create("alice", { name: "ext", kind: "extension" }).token;
  const response = await server.request("/api/imports", {
    method: "POST",
    bearer: token,
    json: lesson(1),
  });
  // Answered, while the download it started has not ended.
  expect({ status: response.status, downloads: downloading.length }).toEqual({
    status: 200,
    downloads: 1,
  });
  const { video, reused } = CreateVideoResponse.parse(await response.json());
  expect({ reused, title: video.title, transcript: video.transcript }).toEqual({
    reused: false,
    title: "第 1 课",
    transcript: { state: "fetching" },
  });
  // The download is the server's own to stop: what a shutdown reaches through `downloads`.
  await server.downloads.stop();
  expect((await transcriptOf(server.library, video.id)).state).toBe("failed");
});

test("once downloaded, the audio is where the worker reads it and the job waits in the queue, its attempt unused", async () => {
  const { library, downloads } = setup();
  const { video } = await library.importFromExtension("alice", lesson(1));
  downloading[0]?.finish();
  await downloads.idle();

  const audio = audioOf(video.id);
  expect(audio && readFileSync(audio.path, "utf8")).toBe("the audio");
  expect(readdirSync(server.paths.incoming)).toEqual([]);
  expect(await transcriptOf(library, video.id)).toEqual({ state: "queued", position: 1 });
  expect(claimNextJob(server.db, "worker", 60_000)).toMatchObject({
    videoId: video.id,
    kind: "transcribe",
    attempt: 1,
  });
});

test("a download that fails shows on the video, in words that are never the adapter's", async () => {
  const { library, downloads } = setup();
  const cases: [Error, JobError][] = [
    [
      new JobFailure("source_unavailable", `expired: ${SIGNED}`),
      { code: "source_unavailable", detail: "音频地址已失效，请刷新视频页面后再试" },
    ],
    [
      new JobFailure("media_too_large", "512 MiB at most"),
      { code: "media_too_large", detail: "音频超过了大小或时长上限" },
    ],
    [
      new JobFailure("source_unsupported", `not trusted: ${SIGNED}`),
      { code: "source_unsupported", detail: "这个音频地址不受支持" },
    ],
    [new Error(`connect failed: ${SIGNED}`), { code: "download_failed", detail: null }],
  ];
  for (const [n, [thrown, error]] of cases.entries()) {
    const { video } = await library.importFromExtension("alice", lesson(n));
    downloading[n]?.finish(thrown);
    await downloads.idle();
    expect({ n, transcript: await transcriptOf(library, video.id) }).toEqual({
      n,
      transcript: { state: "failed", error },
    });
  }
});

test("the signed address stays in the download: not in the database, the log, or what the video says", async () => {
  const { library, downloads } = setup();
  const consoles = (["log", "warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation(() => {}),
  );
  try {
    // A replay's other lines go to the adapter after the first, kept no more than it is.
    const kept = await library.importFromExtension("alice", lesson(1, SIGNED, [BACKUP]));
    downloading[0]?.finish();
    const failed = await library.importFromExtension("alice", lesson(2));
    downloading[1]?.finish(new JobFailure("source_unavailable", `gone: ${SIGNED}`));
    await downloads.idle();
    const broken = await library.importFromExtension("alice", lesson(3));
    downloading[2]?.finish(new Error(`connect failed: ${SIGNED}`));
    await downloads.idle();

    const shown = await Promise.all(
      [kept, failed, broken].map(({ video }) => library.getVideo("alice", video.id)),
    );
    const said = consoles.flatMap((spy) => spy.mock.calls.map((call) => call.join(" ")));
    const everywhere = [
      Buffer.from(server.db.$client.serialize()).toString("latin1"),
      JSON.stringify(shown),
      ...logged,
      ...said,
    ].join("\n");
    // The address did reach the adapter, and failures were logged: there was something to leak.
    expect({ given: downloading.map((d) => d.mediaUrls), logged: logged.length > 0 }).toEqual({
      given: [[SIGNED, BACKUP], [SIGNED], [SIGNED]],
      logged: true,
    });
    expect(everywhere).not.toContain("SIGNED-SECRET");
  } finally {
    for (const spy of consoles) spy.mockRestore();
  }
});

test("asking again while the audio downloads gives the same video and downloads nothing more; a failed one is fetched again", async () => {
  const { library, downloads } = setup();
  const first = await library.importFromExtension("alice", lesson(1));
  const again = await library.importFromExtension("alice", lesson(1));
  expect({ again, downloads: downloading.length }).toEqual({
    again: { reused: true, video: first.video },
    downloads: 1,
  });

  downloading[0]?.finish(new JobFailure("source_unavailable"));
  await downloads.idle();
  const fresh = `${SIGNED}&again=1`;
  const retried = await library.importFromExtension("alice", lesson(1, fresh));
  expect({
    reused: retried.reused,
    same: retried.video.id === first.video.id,
    transcript: retried.video.transcript,
    given: downloading.map((d) => d.mediaUrls),
  }).toEqual({
    reused: true,
    same: true,
    transcript: { state: "fetching" },
    given: [[SIGNED], [fresh]],
  });
  // Whatever original an earlier try left is replaced by what was just downloaded.
  const originals = join(server.paths.sources, first.video.id);
  mkdirSync(originals, { recursive: true });
  writeFileSync(join(originals, "an-earlier-try.mp3"), "stale");
  downloading[1]?.finish();
  await downloads.idle();
  expect(readdirSync(originals)).toEqual(["page-audio.m4a"]);
});

test("the per-person limit counts audio still downloading, and refuses before anything is fetched", async () => {
  const { library } = setup();
  await library.importFromExtension("alice", lesson(1));
  await library.importFromExtension("alice", lesson(2));
  expect({
    third: await refusal(() => library.importFromExtension("alice", lesson(3))),
    downloads: downloading.length,
    made: await library.lookup("alice", lesson(3).pageUrl),
  }).toEqual({ third: "limit_reached", downloads: 2, made: null });
  expect(await refusal(() => library.importFromExtension("bob", lesson(3)))).toBe("accepted");
});

test("the API renews its hold on the job for as long as the download runs", async () => {
  const { library } = setup({ leaseMs: 2_000, renewEveryMs: 20 });
  await library.importFromExtension("alice", lesson(1));
  await Bun.sleep(300);
  // 1.8 s from now the first lease (2 s from the import) is over; a renewed one is not.
  expect(requeueExpiredLeases(server.db, Date.now() + 1_800)).toEqual({ requeued: 0, failed: 0 });
});

test("if the API dies mid-download the queue takes the job back; audio that arrives late changes nothing", async () => {
  const { library, downloads } = setup({ leaseMs: 1_000 });
  const { video } = await library.importFromExtension("alice", lesson(1));
  expect(requeueExpiredLeases(server.db, Date.now() + 900)).toEqual({ requeued: 0, failed: 0 });
  // Nobody renews (the API is gone): a lease later the worker's sweep takes the job back.
  expect(requeueExpiredLeases(server.db, Date.now() + 1_100)).toEqual({ requeued: 1, failed: 0 });
  const taken = claimNextJob(server.db, "worker", 60_000);
  // The worker has it, and no audio to read: it fails the job saying so (`noAudioReason`).
  expect({ video: taken?.videoId, attempt: taken?.attempt, audio: audioOf(video.id) }).toEqual({
    video: video.id,
    attempt: 2,
    audio: null,
  });

  downloading[0]?.finish();
  await downloads.idle();
  expect({ audio: audioOf(video.id), job: findJob(server.db, taken?.id ?? "") }).toMatchObject({
    audio: null,
    job: { state: "running", leaseOwner: "worker" },
  });
});

test("a video deleted while its audio downloads stops the download and leaves nothing behind", async () => {
  const { library, downloads } = setup({ renewEveryMs: 20 });
  const { video } = await library.importFromExtension("alice", lesson(1));
  await library.remove("alice", video.id);
  await downloads.idle();
  expect({
    calledOff: downloading[0]?.signal.aborted,
    files: existsSync(join(server.paths.sources, video.id)),
    incoming: readdirSync(server.paths.incoming),
    jobs: server.db.select().from(jobs).all(),
    logged,
  }).toEqual({ calledOff: true, files: false, incoming: [], jobs: [], logged: [] });
});

test("a download that takes too long is given up, and the video says so", async () => {
  const { library, downloads } = setup({ timeoutMs: 30 });
  const { video } = await library.importFromExtension("alice", lesson(1));
  await downloads.idle();
  expect(await transcriptOf(library, video.id)).toEqual({
    state: "failed",
    error: { code: "timed_out", detail: "下载音频用的时间太长，已停止" },
  });
});

test("stopping the API fails the downloads under way with the reason, and starts no more", async () => {
  const { library, downloads } = setup();
  const { video } = await library.importFromExtension("alice", lesson(1));
  await downloads.stop();
  const interrupted: TranscriptState = {
    state: "failed",
    error: { code: "download_failed", detail: "服务器正好在重启，音频没有下载完，请重新导入" },
  };
  expect({
    calledOff: downloading[0]?.signal.aborted,
    transcript: await transcriptOf(library, video.id),
  }).toEqual({ calledOff: true, transcript: interrupted });

  // A request still being handled when the API stops gets the same answer on its video.
  const late = await library.importFromExtension("alice", lesson(2));
  expect({ transcript: late.video.transcript, downloads: downloading.length }).toEqual({
    transcript: interrupted,
    downloads: 1,
  });
});
