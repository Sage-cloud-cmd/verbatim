import { afterEach, expect, test } from "bun:test";
import { recordSelfTest } from "@verbatim/db";
import { testServer } from "./testing";

let server: ReturnType<typeof testServer> | undefined;
afterEach(() => server?.cleanup());

test("the health answer says how the worker's start-up self-test went, and nothing more", async () => {
  server = testServer();
  const health = async () => (await server?.request("/api/health"))?.json();
  expect(await health()).not.toHaveProperty("selfTest");

  const at = Date.UTC(2026, 9, 25, 8);
  recordSelfTest(server.paths, { ok: false, at, ms: 12, detail: "服务器缺少 ffmpeg" });
  expect(await health()).toMatchObject({
    selfTest: { ok: false, at: new Date(at).toISOString() },
  });
  // Why it failed is for the server's log: the health answer is public.
  expect(JSON.stringify(await health())).not.toContain("ffmpeg");
});
