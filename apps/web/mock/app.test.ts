// The mock returns 500 whenever a response fails its contract schema, so "status 200" below
// means "the seeded and simulated data still matches @verbatim/contract".
import { expect, test } from "bun:test";
import { vendorsFor } from "@verbatim/core";
import { createMockApp } from "./app";
import { seedUsers } from "./fixtures";

const base = "http://mock.test";

async function signedIn() {
  const app = createMockApp();
  const admin = seedUsers().find((u) => u.role === "admin");
  const res = await app.fetch(
    new Request(`${base}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: admin?.email, password: admin?.password }),
    }),
  );
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`${base}${path}`, {
        method,
        headers: { cookie, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  return { app, call };
}

test("every seeded video reads back through the contract", async () => {
  const { call } = await signedIn();
  for (const path of ["/api/me", "/api/limits", "/api/settings/providers", "/api/tokens"]) {
    expect({ path, status: (await call("GET", path)).status }).toEqual({ path, status: 200 });
  }
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const page = (await (
      await call("GET", `/api/videos?limit=10${cursor ? `&cursor=${cursor}` : ""}`)
    ).json()) as { items: { id: string }[]; nextCursor: string | null };
    ids.push(...page.items.map((v) => v.id));
    cursor = page.nextCursor;
  } while (cursor);
  expect(ids.length).toBeGreaterThan(10);
  for (const id of ids) {
    for (const path of [`/api/videos/${id}`, `/api/videos/${id}/transcript`]) {
      expect({ path, status: (await call("GET", path)).status }).toEqual({ path, status: 200 });
    }
    const notes = await call("GET", `/api/videos/${id}/notes`);
    expect([200, 404]).toContain(notes.status);
  }
  expect((await call("GET", "/api/search?q=%E7%89%B9%E5%BE%81")).status).toBe(200);
  expect((await call("GET", "/api/admin/users")).status).toBe(200);
});

test("every category pages through each of its videos once, in every order", async () => {
  const { call } = await signedIn();
  const counts = (await (await call("GET", "/api/library/categories")).json()) as {
    total: number;
    active: number;
    failed: number;
    untagged: number;
    tags: { tag: string; count: number }[];
  };
  const expected = new Map<string, number>([
    ["", counts.total],
    ["active", counts.active],
    ["failed", counts.failed],
    ["untagged", counts.untagged],
    ...counts.tags.map((t): [string, number] => [t.tag, t.count]),
  ]);
  expect(counts.tags.length).toBeGreaterThan(3);
  for (const sort of ["newest", "oldest", "longest"]) {
    for (const [category, count] of expected) {
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ limit: "10", sort });
        if (category) query.set("category", category);
        if (cursor) query.set("cursor", cursor);
        const res = await call("GET", `/api/videos?${query}`);
        expect({ category, sort, status: res.status }).toEqual({ category, sort, status: 200 });
        const page = (await res.json()) as {
          items: { id: string }[];
          nextCursor: string | null;
          total: number;
        };
        expect(page.total).toBe(count);
        ids.push(...page.items.map((v) => v.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect({ category, sort, seen: new Set(ids).size }).toEqual({ category, sort, seen: count });
      expect(ids.length).toBe(count);
    }
  }
});

test("the simulated worker moves a new video through every state within the contract", async () => {
  const { app, call } = await signedIn();
  const created = await call("POST", "/api/videos", {
    kind: "url",
    url: "https://media.example.com/new-talk.mp3",
  });
  expect(created.status).toBe(200);
  const { video } = (await created.json()) as { video: { id: string } };
  const seen = new Set<string>();
  for (let i = 0; i < 80; i += 1) {
    app.tick();
    const res = await call("GET", `/api/videos/${video.id}`);
    expect(res.status).toBe(200);
    const detail = (await res.json()) as {
      transcript: { state: string };
      notes: { state: string };
    };
    seen.add(`${detail.transcript.state}/${detail.notes.state}`);
    if (detail.notes.state === "ready") break;
  }
  expect(seen).toContain("transcribing/waiting");
  expect(seen).toContain("ready/generating");
  expect(seen).toContain("ready/ready");
});

test("the mock takes a Douyin link as the server does, and still sends 小鹅通 and YouTube to the extension", async () => {
  const { app, call } = await signedIn();
  const created = await call("POST", "/api/videos", {
    kind: "url",
    url: "https://www.douyin.com/user/MS4wLjAB?modal_id=7300000000000000077",
  });
  expect(created.status).toBe(200);
  const { video, reused } = (await created.json()) as {
    video: { id: string; platform: string };
    reused: boolean;
  };
  expect({ platform: video.platform, reused }).toEqual({ platform: "douyin", reused: false });
  // The same work by its own page is the same video.
  const again = await call("POST", "/api/videos", {
    kind: "url",
    url: "https://www.douyin.com/video/7300000000000000077",
  });
  expect(await again.json()).toMatchObject({ reused: true, video: { id: video.id } });

  type Detail = { transcript: { state: string }; transcribeAgain: boolean };
  const detail = async () =>
    (await (await call("GET", `/api/videos/${video.id}`)).json()) as Detail;
  for (let i = 0; i < 80 && (await detail()).transcript.state !== "ready"; i += 1) app.tick();
  expect(await detail()).toMatchObject({ transcript: { state: "ready" }, transcribeAgain: true });
  // Without its audio it can still be transcribed again: the server fetches it once more.
  expect((await call("DELETE", `/api/videos/${video.id}/media`)).status).toBe(200);
  expect((await detail()).transcribeAgain).toBe(true);

  for (const url of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://appabc123.h5.xiaoeknow.com/v1/course/video/v_abc123x",
  ]) {
    expect((await call("POST", "/api/videos", { kind: "url", url })).status).toBe(422);
  }
});

test("a finished transcript is transcribed again while the old text and notes stay readable", async () => {
  const { app, call } = await signedIn();
  const page = (await (await call("GET", "/api/videos?limit=100")).json()) as {
    items: { id: string; title: string }[];
  };
  const id = page.items.find((v) => v.title.startsWith("访谈"))?.id;
  type Detail = {
    transcript: { state: string };
    notes: { state: string };
    transcriptInfo: { revision: number } | null;
  };
  const detail = async () => (await (await call("GET", `/api/videos/${id}`)).json()) as Detail;
  const speakers = async () => {
    const body = (await (await call("GET", `/api/videos/${id}/transcript`)).json()) as {
      segments: { speaker?: number }[];
    };
    return new Set(body.segments.map((s) => s.speaker));
  };
  expect(await speakers()).toEqual(new Set([0, 1]));
  const before = await detail();

  expect((await call("POST", `/api/videos/${id}/retry`)).status).toBe(200);
  const running = await detail();
  expect(running.transcript.state).toBe("queued");
  expect(running.transcriptInfo).toEqual(before.transcriptInfo);
  expect(running.notes.state).toBe("ready");
  expect(await speakers()).toEqual(new Set([0, 1]));
  expect((await call("POST", `/api/videos/${id}/retry`)).status).toBe(409);

  for (let i = 0; i < 80 && (await detail()).transcript.state !== "ready"; i += 1) app.tick();
  const after = await detail();
  expect(after.transcript.state).toBe("ready");
  expect(after.transcriptInfo?.revision).toBe((before.transcriptInfo?.revision ?? 0) + 1);
  expect(await speakers()).toEqual(new Set([0, 1]));
});

test("speakers arrive after the text, as a new revision that is read by its number", async () => {
  const { app, call } = await signedIn();
  type Listed = { id: string; title: string; transcriptRevision: number | null };
  const page = (await (await call("GET", "/api/videos?limit=100")).json()) as { items: Listed[] };
  const listed = page.items.find((v) => v.title.startsWith("圆桌"));
  const id = listed?.id;
  type Detail = { transcriptInfo: { revision: number; speakersPending?: boolean } | null };
  const detail = async () => (await (await call("GET", `/api/videos/${id}`)).json()) as Detail;
  const read = (revision: number) =>
    call("GET", `/api/videos/${id}/transcript?limit=10000&expectedRevision=${revision}`);
  const speakersIn = async (res: Response) =>
    new Set(
      ((await res.json()) as { segments: { speaker?: number }[] }).segments.map((s) => s.speaker),
    );

  // The list says which revision there is; the video says its speakers are still to come.
  expect(listed?.transcriptRevision).toBe(1);
  expect((await detail()).transcriptInfo).toMatchObject({ revision: 1, speakersPending: true });
  const first = await read(1);
  expect(first.headers.get("Cache-Control")).toContain("immutable");
  expect(await speakersIn(first)).toEqual(new Set([undefined]));
  // Asked for without a revision, the answer may change, so it must not be kept.
  const any = await call("GET", `/api/videos/${id}/transcript?limit=10000`);
  expect(any.headers.get("Cache-Control")).toBeNull();
  expect(((await any.json()) as { revision: number }).revision).toBe(1);

  for (let i = 0; i < 20 && (await detail()).transcriptInfo?.speakersPending; i += 1) app.tick();
  expect((await detail()).transcriptInfo).toEqual(expect.objectContaining({ revision: 2 }));
  expect((await detail()).transcriptInfo?.speakersPending).toBeUndefined();
  // The old revision is gone for whoever still asks for it; the new one has the speakers.
  expect((await read(1)).status).toBe(409);
  expect(await speakersIn(await read(2))).toEqual(new Set([0, 1]));
});

test("a vendor's key is lent between slots by the server's rule: the named slot, the same vendor", async () => {
  const { call } = await signedIn();
  // The seeded admin has 百炼 in 语音识别 · 先用.
  const borrowing = {
    provider: "dashscope",
    baseUrl: null,
    model: "qwen-audio-3.1-asr-flash",
    keyFrom: "asr_primary",
  };
  const saved = await call("PUT", "/api/settings/providers/asr_backup", borrowing);
  const { slots } = (await saved.json()) as { slots: { slot: string; keyHint: string }[] };
  expect(slots.find((s) => s.slot === "asr_backup")?.keyHint).toBe("7Q2k");

  const other = await call("PUT", "/api/settings/providers/llm", {
    ...borrowing,
    provider: "siliconflow",
  });
  expect(other.status).toBe(400);
});

test("a video being transcribed can be read as it goes: the beginning of its transcript, growing, gone when the transcript is there", async () => {
  const { app, call } = await signedIn();
  const created = await call("POST", "/api/videos", {
    kind: "url",
    url: "https://media.example.com/long-lecture.mp3",
  });
  const { id } = ((await created.json()) as { video: { id: string } }).video;
  type Sentence = { index: number; startMs: number; text: string; speaker?: number };
  type SoFar = {
    segments: Sentence[];
    next: number;
    fromStart: boolean;
    coveredMs: number;
    durationMs: number | null;
  };
  const soFar = async (after: number) =>
    (await (
      await call("GET", `/api/videos/${id}/transcript/so-far?after=${after}`)
    ).json()) as SoFar;
  const state = async () =>
    ((await (await call("GET", `/api/videos/${id}`)).json()) as { transcript: { state: string } })
      .transcript.state;

  // Nothing while it waits its turn and while its audio is fetched.
  expect(await soFar(0)).toMatchObject({ segments: [], next: 0, fromStart: true, coveredMs: 0 });
  for (let i = 0; i < 200 && (await state()) !== "transcribing"; i += 1) app.tick();
  expect(await state()).toBe("transcribing");

  // Then a little more with every step, each answer continuing the one before.
  const held: Sentence[] = [];
  let next = 0;
  let steps = 0;
  for (let i = 0; i < 60 && (await state()) === "transcribing"; i += 1) {
    const answer = await soFar(next);
    if (answer.segments.length > 0) {
      expect(answer.fromStart).toBe(held.length === 0);
      expect(answer.segments[0]?.index).toBe(held.length);
      expect(answer.durationMs).toBe(36 * 60_000);
      held.push(...answer.segments);
      expect(answer.coveredMs).toBeGreaterThan(held.at(-1)?.startMs ?? 0);
      next = answer.next;
      steps += 1;
    }
    app.tick();
  }
  expect(steps).toBeGreaterThan(10);
  expect(held.every((s) => s.speaker === undefined)).toBe(true);

  // The transcript is there: the text so far is over, and was that transcript's beginning.
  expect(await state()).toBe("ready");
  expect(await soFar(next)).toMatchObject({ segments: [], next: 0, fromStart: true });
  const transcript = (await (
    await call("GET", `/api/videos/${id}/transcript?limit=10000`)
  ).json()) as { segments: Sentence[] };
  expect(held.length).toBeGreaterThan(transcript.segments.length * 0.8);
  const line = ({ index, startMs, text }: Sentence) => ({ index, startMs, text });
  expect(transcript.segments.slice(0, held.length).map(line)).toEqual(held.map(line));
});

const auth = (app: ReturnType<typeof createMockApp>, path: string, body: unknown, cookie = "") =>
  app.fetch(
    new Request(`${base}/api/auth${path}`, {
      method: "POST",
      headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
const codeOf = async (response: Response) => ((await response.json()) as { code?: string }).code;

test("the seeded weak password is refused at sign-in and replaced the way the server does it", async () => {
  const app = createMockApp();
  const weak = seedUsers().find((u) => u.id === "u_weak");
  const email = weak?.email ?? "";
  const password = weak?.password ?? "";
  const fresh = "kiwi-lamp-orbit-7";

  const refused = await auth(app, "/sign-in/email", { email, password });
  expect(refused.status).toBe(403);
  expect(refused.headers.get("set-cookie")).toBeNull();
  expect(await codeOf(refused)).toBe("PASSWORD_TOO_WEAK");

  const replace = (current: string, newPassword: string) =>
    auth(app, "/replace-weak-password", { email, password: current, newPassword });
  const stillWeak = await replace(password, "woaini1314520");
  expect(stillWeak.status).toBe(400);
  expect(await codeOf(stillWeak)).toBe("PASSWORD_TOO_WEAK");
  expect((await replace(password, "x7k9-m2pq")).status).toBe(400);
  expect((await replace("not-the-password", fresh)).status).toBe(401);

  const replaced = await replace(password, fresh);
  expect(await replaced.json()).toEqual({ ok: true });
  expect(replaced.headers.get("set-cookie")).toBeNull();

  expect((await auth(app, "/sign-in/email", { email, password })).status).toBe(401);
  const signedIn = await auth(app, "/sign-in/email", {
    email: ` ${email.toUpperCase()} `,
    password: fresh,
  });
  const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const me = await app.fetch(new Request(`${base}/api/me`, { headers: { cookie } }));
  expect(me.status).toBe(200);
});

test("the other seeded accounts sign in as before, and have nothing to replace", async () => {
  const app = createMockApp();
  for (const user of seedUsers()) {
    if (user.id === "u_weak") continue;
    const signIn = await auth(app, "/sign-in/email", {
      email: user.email,
      password: user.password,
    });
    expect({ id: user.id, status: signIn.status }).toEqual({
      id: user.id,
      status: user.disabled ? 403 : 200,
    });
    const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const replaced = await auth(
      app,
      "/replace-weak-password",
      { email: user.email, password: user.password, newPassword: "kiwi-lamp-orbit-7" },
      cookie,
    );
    expect({ id: user.id, code: await codeOf(replaced) }).toEqual({
      id: user.id,
      code: user.disabled ? "BANNED_USER" : "VALIDATION_ERROR",
    });
    if (user.disabled) continue;
    // Refused, it changed nothing: the session from before still answers.
    const me = await app.fetch(new Request(`${base}/api/me`, { headers: { cookie } }));
    expect({ id: user.id, status: me.status }).toEqual({ id: user.id, status: 200 });
  }
});

test("every speech vendor lists its own models, its starting model among them", async () => {
  const { call } = await signedIn();
  // Testing a vendor's starting model as it comes: the list it is checked against has it. (At
  // most 10 tests and model lists a minute, as the server allows.)
  const answers = await Promise.all(
    vendorsFor("asr").map(async (vendor) => {
      const tested = await call("POST", "/api/settings/providers/asr_primary/test", {
        provider: vendor.provider,
        baseUrl: vendor.baseUrl,
        model: vendor.model?.asr,
        apiKey: "mock-key-0123",
      });
      return { vendor: vendor.id, tested: await tested.json() };
    }),
  );
  for (const answer of answers) {
    expect(answer).toEqual({
      vendor: answer.vendor,
      tested: expect.objectContaining({ ok: true, modelMissing: false }),
    });
  }
  // Each its own: OpenAI's list is not Groq's.
  const models = async (baseUrl: string) =>
    (
      (await (
        await call("POST", "/api/settings/providers/asr_primary/models", {
          provider: "openai_compatible",
          baseUrl,
          apiKey: "mock-key-0123",
        })
      ).json()) as { models: string[] }
    ).models;
  expect(await models("https://api.openai.com/v1")).toContain("gpt-4o-transcribe");
  expect(await models("https://api.groq.com/openai/v1")).not.toContain("gpt-4o-transcribe");
});

test("the sample Bilibili series lists its parts and hands the missing and failed ones over", async () => {
  const { call } = await signedIn();
  const url = encodeURIComponent("https://www.bilibili.com/video/BV1mK4y1C7Pa?p=5");
  const listed = await call("GET", `/api/bilibili/parts?pageUrl=${url}`);
  expect(listed.status).toBe(200);
  const parts = ((await listed.json()) as { parts: { video: unknown }[] }).parts;
  expect([parts.length, parts.filter((p) => p.video).length]).toEqual([9, 2]);
  const done = await call("POST", "/api/bilibili/parts", {
    pageUrl: "https://www.bilibili.com/video/BV1mK4y1C7Pa",
  });
  expect(done.status).toBe(200);
  expect(await done.json()).toMatchObject({ queued: 8, existing: 1, limitReached: false });
  const other = encodeURIComponent("https://www.douyin.com/video/7300000000000000000");
  expect((await call("GET", `/api/bilibili/parts?pageUrl=${other}`)).status).toBe(422);
});

test("the library's list folds a series' parts into one item, except under 处理中 and 失败", async () => {
  const { call } = await signedIn();
  type Item = { kind: string; video?: { id: string }; series?: { id: string; parts: unknown } };
  const list = async (query: string) =>
    (
      (await (await call("GET", `/api/library/items?limit=100&${query}`)).json()) as {
        items: Item[];
      }
    ).items;
  const all = await list("sort=newest");
  const series = all.filter((item) => item.kind === "series");
  // The two seeded parts of the sample series: one card, counting both.
  expect(series).toHaveLength(1);
  expect(series[0]?.series?.parts).toEqual({ inLibrary: 2, ready: 1, active: 0, failed: 1 });
  const detail = (await (await call("GET", `/api/series/${series[0]?.series?.id}`)).json()) as {
    parts: { index: number; video: { id: string } }[];
  };
  expect(detail.parts.map((p) => p.index)).toEqual([2, 7]);
  const partIds = new Set(detail.parts.map((p) => p.video.id));
  expect(all.some((item) => item.video && partIds.has(item.video.id))).toBe(false);
  // 失败 lists the failed part itself.
  const failed = await list("sort=newest&category=failed");
  expect(failed.some((item) => item.kind === "video" && partIds.has(item.video?.id ?? ""))).toBe(
    true,
  );
  expect(failed.some((item) => item.kind === "series")).toBe(false);
  expect((await call("GET", "/api/series/s_nope")).status).toBe(404);
});
