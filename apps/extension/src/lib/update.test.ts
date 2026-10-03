import { expect, test } from "bun:test";
import { nextCheck, parseRelease, updateStatus } from "./update";

const SERVER = "https://verbatim.example.com";
const NOW = "2026-10-02T08:00:00.000Z";

function releaseBody(version: string): string {
  return JSON.stringify({
    version,
    file: `/downloads/verbatim-extension-${version}.zip`,
    size: 123_456,
    sha256: "a".repeat(64),
    releasedAt: "2026-10-01T08:00:00.000Z",
  });
}

/** One check of SERVER answering `body`, then where version `installed` stands. */
function afterCheck(body: string, installed: string, previous: unknown = undefined) {
  const stored = nextCheck(previous, SERVER, parseRelease(body), NOW);
  return { stored, status: updateStatus(stored, SERVER, installed) };
}

test("a missing release file (the website's HTML) never announces an update", () => {
  const { status } = afterCheck("<!doctype html><html><body></body></html>", "0.2.2");
  expect(status).toEqual({
    installed: "0.2.2",
    latest: null,
    available: false,
    checkedAt: NOW,
    failed: true,
  });
});

test("a newer release on the server is an update", () => {
  const { status } = afterCheck(releaseBody("0.2.10"), "0.2.9");
  expect(status.available).toBe(true);
  expect(status.latest).toBe("0.2.10");
  expect(status.failed).toBe(false);
});

test("the same or an older release is no update", () => {
  expect(afterCheck(releaseBody("0.2.2"), "0.2.2").status.available).toBe(false);
  expect(afterCheck(releaseBody("0.2.1"), "0.2.2").status.available).toBe(false);
});

test("a failed check keeps the update already known, but only for the same server", () => {
  const known = afterCheck(releaseBody("0.3.0"), "0.2.2").stored;
  const offline = nextCheck(known, SERVER, null, NOW);
  expect(updateStatus(offline, SERVER, "0.2.2")).toMatchObject({
    available: true,
    latest: "0.3.0",
    failed: true,
  });
  const elsewhere = nextCheck(known, "https://other.example.com", null, NOW);
  expect(updateStatus(elsewhere, "https://other.example.com", "0.2.2").available).toBe(false);
});

test("after switching servers, the previous server's release says nothing", () => {
  const { stored } = afterCheck(releaseBody("0.3.0"), "0.2.2");
  expect(updateStatus(stored, "https://other.example.com", "0.2.2")).toEqual({
    installed: "0.2.2",
    latest: null,
    available: false,
    checkedAt: null,
    failed: false,
  });
});
