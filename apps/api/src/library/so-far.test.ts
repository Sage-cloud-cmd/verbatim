import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  CreateTokenResponse,
  SearchResult,
  TextSoFar,
  TranscriptPage,
  VideoDetail,
} from "@verbatim/contract";
import {
  appendTextSoFar,
  beginTextSoFar,
  claimNextJob,
  enqueueJob,
  finishJob,
  recordTranscript,
  reportProgress,
  videos,
} from "@verbatim/db";
import { testServer } from "../testing";

let server: ReturnType<typeof testServer>;
type Person = Awaited<ReturnType<typeof server.signedIn>>;
let alice: Person;
let bob: Person;
/** Alice's video `v`, 36 minutes long, whose transcribe job worker `w` is running. */
let jobId: string;
let run: number;

const SO_FAR = "/api/videos/v/transcript/so-far";
const said = [
  { startMs: 0, endMs: 4_000, text: "今天我们讲傅里叶变换。" },
  { startMs: 4_000, endMs: 9_000, text: "先从正弦波说起。" },
  { startMs: 9_000, endMs: 15_000, text: "任何周期信号都能拆成正弦波的和。" },
  { startMs: 15_000, endMs: 21_000, text: "频谱就是各个频率的份量。" },
  { startMs: 21_000, endMs: 26_000, text: "下面看一个方波的例子。" },
];

beforeEach(async () => {
  server = testServer();
  alice = await server.signedIn();
  bob = await server.signedIn();
  const at = new Date();
  server.db
    .insert(videos)
    .values({
      id: "v",
      userId: alice.id,
      platform: "web",
      title: "一堂课",
      durationMs: 36 * 60_000,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  jobId = enqueueJob(server.db, { videoId: "v", userId: alice.id, kind: "transcribe" });
  claimNextJob(server.db, "w", 60_000);
  reportProgress(server.db, jobId, "w", "transcribing", 40);
  run = beginTextSoFar(server.db, jobId, "w") as number;
  appendTextSoFar(server.db, { jobId, workerId: "w", run, from: 0 }, said.slice(0, 3));
});
afterEach(() => server.cleanup());

async function soFar(who: { cookie?: string; bearer?: string }, query = "") {
  const response = await server.request(`${SO_FAR}${query}`, who);
  expect(response.status).toBe(200);
  return TextSoFar.parse(await response.json());
}

async function extensionToken(person: Person) {
  const created = await server.request("/api/tokens", {
    method: "POST",
    cookie: person.cookie,
    json: { name: "ext", kind: "extension" },
  });
  return CreateTokenResponse.parse(await created.json()).token;
}

test("the owner reads what is recognised so far, and then only what is new", async () => {
  const first = await soFar(alice);
  expect(first).toMatchObject({
    segments: said.slice(0, 3).map((s, index) => ({ index, ...s })),
    fromStart: true,
    coveredMs: 15_000,
    durationMs: 36 * 60_000,
    transcriptRevision: null,
  });
  // Nothing new yet.
  expect(await soFar(alice, `?after=${first.next}`)).toEqual({
    segments: [],
    next: first.next,
    fromStart: false,
    coveredMs: 15_000,
    durationMs: 36 * 60_000,
    transcriptRevision: null,
  });
  appendTextSoFar(server.db, { jobId, workerId: "w", run, from: 3 }, said.slice(3));
  const more = await soFar(alice, `?after=${first.next}`);
  expect(more).toMatchObject({ fromStart: false, coveredMs: 26_000 });
  expect(more.segments.map((s) => s.text)).toEqual(said.slice(3).map((s) => s.text));
  // The in-page panel of the extension reads it as its owner does.
  expect((await soFar({ bearer: await extensionToken(alice) })).segments).toHaveLength(5);

  for (const after of ["-1", "1.5", "abc", "1e400"]) {
    const response = await server.request(`${SO_FAR}?after=${after}`, { cookie: alice.cookie });
    expect({ after, status: response.status }).toEqual({ after, status: 400 });
  }
});

test("to anyone else the video's text so far is a video that does not exist", async () => {
  const answer = async (path: string, who: { cookie?: string; bearer?: string }) => {
    const response = await server.request(path, who);
    return { status: response.status, body: await response.json() };
  };
  const missing = await answer("/api/videos/no-such-video/transcript/so-far", bob);
  expect(missing.status).toBe(404);
  expect(await answer(SO_FAR, bob)).toEqual(missing);
  expect(await answer(`${SO_FAR}?after=1`, bob)).toEqual(missing);
  expect(await answer(SO_FAR, { bearer: await extensionToken(bob) })).toEqual(missing);
  expect((await server.request(SO_FAR)).status).toBe(401);
});

test("it is not a transcript: the video is still being transcribed, and nothing else can see the text", async () => {
  const ask = async (path: string) => server.request(path, { cookie: alice.cookie });
  const video = VideoDetail.parse(await (await ask("/api/videos/v")).json());
  expect(video.transcript).toEqual({ state: "transcribing", progress: 40 });
  expect(video.transcriptInfo).toBeNull();
  expect(video.transcriptRevision ?? null).toBeNull();
  expect(video.notes.state).toBe("waiting");
  const transcript = TranscriptPage.parse(await (await ask("/api/videos/v/transcript")).json());
  expect(transcript).toMatchObject({ segments: [], totalSegments: 0, revision: null });
  for (const q of ["傅里叶变换", "正弦波"]) {
    const found = await ask(`/api/search?q=${encodeURIComponent(q)}`);
    expect(SearchResult.parse(await found.json()).hits).toEqual([]);
  }
  expect((await ask("/api/videos/v/export?format=txt")).status).toBe(409);
  expect((await ask("/api/videos/v/notes")).status).toBe(404);
});

test("when the transcript is stored it is there to read and the text so far is not, in one step", async () => {
  const held = (await soFar(alice)).next;
  expect(held).toBeGreaterThan(0);
  server.db.transaction(
    (tx) => {
      finishJob(tx, jobId, "w", { state: "succeeded" });
      recordTranscript(
        tx,
        { id: "v", userId: alice.id },
        { origin: "asr", engine: "e", language: "zh", segments: said },
      );
    },
    { behavior: "immediate" },
  );
  // The answer that has no more text says what to read instead.
  expect(await soFar(alice, `?after=${held}`)).toEqual({
    segments: [],
    next: 0,
    fromStart: true,
    coveredMs: 0,
    durationMs: 36 * 60_000,
    transcriptRevision: 1,
  });
  const transcript = await server.request("/api/videos/v/transcript", { cookie: alice.cookie });
  expect(TranscriptPage.parse(await transcript.json()).segments).toHaveLength(5);
});
