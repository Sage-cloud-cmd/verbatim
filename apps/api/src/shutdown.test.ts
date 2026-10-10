import { afterEach, expect, test } from "bun:test";
import { shutDown } from "./shutdown";

let http: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => {
  await http?.stop(true);
});

/** A real listener on a free local port: `/upload` reads its whole body, `/hang` never answers. */
function serve() {
  const events: string[] = [];
  http = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/hang") await new Promise(() => {});
      let bytes = 0;
      for await (const chunk of request.body ?? []) bytes += chunk.byteLength;
      events.push("upload handled");
      return new Response(`received ${bytes}`);
    },
  });
  const server = http;
  const outcome = (response: Promise<Response>) =>
    response.then(
      async (r) => `${r.status} ${await r.text()}`,
      () => "cut off",
    );
  return {
    url: `http://127.0.0.1:${server.port}`,
    events,
    outcome,
    /** `downloadMs`: how long audio being downloaded in the background still needs. */
    stop: (graceMs: number, downloadMs: number | "never" = 0) =>
      shutDown({
        stopAccepting: () => server.stop(),
        background: {
          async idle() {
            if (downloadMs === 0) return;
            await (downloadMs === "never" ? new Promise(() => {}) : Bun.sleep(downloadMs));
            events.push("download finished");
          },
          stop: async () => void events.push("downloads stopped"),
        },
        closeConnections: () => server.stop(true),
        close: () => events.push("closed"),
        graceMs,
      }),
  };
}

/** A request body that takes `ms` to send. */
function slowBody(ms: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    async pull(controller) {
      if (sent === 5) return controller.close();
      sent += 1;
      await Bun.sleep(ms / 5);
      controller.enqueue(new Uint8Array(1_000));
    },
  });
}

test("stopping lets an upload in flight finish, takes nothing new, and closes last", async () => {
  const api = serve();
  const upload = api.outcome(fetch(`${api.url}/upload`, { method: "POST", body: slowBody(400) }));
  await Bun.sleep(100);
  const startedAt = performance.now();
  const stopped = api.stop(3_000);
  await Bun.sleep(50);
  expect(await api.outcome(fetch(`${api.url}/upload`))).toBe("cut off");

  expect(await upload).toBe("200 received 5000");
  expect(await stopped).toEqual({ answered: true });
  expect(api.events).toEqual(["upload handled", "downloads stopped", "closed"]);
  // It left when the upload was done, not when the grace period ran out.
  expect(performance.now() - startedAt).toBeLessThan(2_000);
});

test("a request that outlasts the grace period is cut, so stopping takes no longer than that", async () => {
  const api = serve();
  const hanging = api.outcome(fetch(`${api.url}/hang`));
  await Bun.sleep(100);
  const startedAt = performance.now();
  expect(await api.stop(300)).toEqual({ answered: false });
  const took = performance.now() - startedAt;
  expect(took).toBeGreaterThanOrEqual(290);
  expect(took).toBeLessThan(3_000);
  expect(await Promise.race([hanging, Bun.sleep(2_000).then(() => "still waiting")])).toBe(
    "cut off",
  );
  expect(api.events).toEqual(["downloads stopped", "closed"]);
});

test("audio still downloading gets the grace period too, then is called off before the database closes", async () => {
  const quick = serve();
  await quick.stop(2_000, 200);
  expect(quick.events).toEqual(["download finished", "downloads stopped", "closed"]);

  const slow = serve();
  const startedAt = performance.now();
  await slow.stop(300, "never");
  expect(slow.events).toEqual(["downloads stopped", "closed"]);
  expect(performance.now() - startedAt).toBeLessThan(2_000);
});
