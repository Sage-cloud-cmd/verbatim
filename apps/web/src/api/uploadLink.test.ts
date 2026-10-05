import { expect, test } from "bun:test";
import { type RouteName, routes, UPLOAD_LINK_HEADER } from "@verbatim/contract";
import { createMockApp, MOCK_UPLOAD_LINKS } from "../../mock/app";
import { ApiError } from "./client";
import { createUploadLinkClient, isLinkPutPath } from "./uploadLink";

type Seen = { url: string; header: string | null; credentials: RequestCredentials | undefined };

/** A link client talking to the mock API, recording what it sent. */
function linkClient(code: string) {
  const app = createMockApp();
  const seen: Seen[] = [];
  const client = createUploadLinkClient(code, (url, init) => {
    seen.push({
      url,
      header: new Headers(init.headers).get(UPLOAD_LINK_HEADER),
      credentials: init.credentials,
    });
    return app.fetch(new Request(`http://mock.test${url}`, init));
  });
  return { client, seen };
}

test("the code travels in the header only: not in the URL, and without the session cookie", async () => {
  const code = MOCK_UPLOAD_LINKS.open;
  const { client, seen } = linkClient(code);
  const info = await client("uploadLinkInfo");
  expect(info.state).toBe("open");
  const created = await client("uploadLinkCreateUpload", {
    body: { filename: "录屏.m4a", sizeBytes: 3, contentType: "audio/mp4" },
  });
  expect(isLinkPutPath(created.putPath)).toBe(true);
  expect(seen.map((s) => s.url)).toEqual(["/api/upload-link", "/api/upload-link/uploads"]);
  for (const sent of seen) {
    expect(sent.header).toBe(code);
    expect(sent.credentials).toBe("omit");
    expect(sent.url).not.toContain(code);
  }
});

test("no other route can be called with the code", async () => {
  const { client, seen } = linkClient(MOCK_UPLOAD_LINKS.open);
  const anyRoute = client as unknown as (name: RouteName, args?: unknown) => Promise<unknown>;
  const others = (Object.keys(routes) as RouteName[]).filter(
    (name) =>
      !(
        ["uploadLinkInfo", "uploadLinkCreateUpload", "uploadLinkCreateVideo"] as RouteName[]
      ).includes(name),
  );
  expect(others).toContain("uploadLinkPutUpload"); // raw bytes: only through putWithLink
  for (const name of others) {
    await expect(anyRoute(name, { params: { id: "x" }, body: {} })).rejects.toThrow(
      "not an upload-link route",
    );
  }
  expect(seen).toEqual([]);
});

test("a code the server does not know is unauthorized; used and expired links still answer", async () => {
  const unknown = linkClient("x".repeat(43)).client("uploadLinkInfo");
  await expect(unknown).rejects.toMatchObject({ code: "unauthorized" });
  await expect(unknown).rejects.toBeInstanceOf(ApiError);

  const used = await linkClient(MOCK_UPLOAD_LINKS.used).client("uploadLinkInfo");
  expect(used.state).toBe("used");
  expect(used.video?.title).toBeTruthy();
  const expired = await linkClient(MOCK_UPLOAD_LINKS.expired).client("uploadLinkInfo");
  expect(expired.state).toBe("expired");
});

test("the code only follows a PUT path on the link's own upload route", () => {
  expect(isLinkPutPath("/api/uploads/by-link/up_123")).toBe(true);
  // The signed-in upload route, another API path, another host, a path that climbs out.
  expect(isLinkPutPath("/api/uploads/up_123")).toBe(false);
  expect(isLinkPutPath("/api/videos/by-link/up_123")).toBe(false);
  expect(isLinkPutPath("//evil.example/api/uploads/by-link/up_123")).toBe(false);
  expect(isLinkPutPath("https://evil.example/api/uploads/by-link/up_123")).toBe(false);
  expect(isLinkPutPath("/api/uploads/by-link/../../me")).toBe(false);
  expect(isLinkPutPath("/api/uploads/by-link/up_123?next=1")).toBe(false);
});
