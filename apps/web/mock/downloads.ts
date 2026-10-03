// The extension download, which the real site serves as static files next to the web build
// (deploy/pack-extension.ts). `MOCK_EXTENSION_LATEST=0.2.3 bun run mock` offers another version;
// `none` answers like nginx without a release: the app's HTML, with 200.
import { EXTENSION_RELEASE_PATH, ExtensionRelease } from "@verbatim/contract";

/** A valid, empty zip: only the end-of-central-directory record. */
const EMPTY_ZIP = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...Array<number>(18).fill(0)]);

export function serveDownloads(latest: string | null) {
  const release = latest
    ? ExtensionRelease.parse({
        version: latest,
        file: `/downloads/verbatim-extension-${latest}.zip`,
        size: EMPTY_ZIP.byteLength,
        sha256: new Bun.CryptoHasher("sha256").update(EMPTY_ZIP).digest("hex"),
        releasedAt: new Date().toISOString(),
      })
    : null;
  return (pathname: string): Response | null => {
    if (!pathname.startsWith("/downloads/")) return null;
    if (release && pathname === EXTENSION_RELEASE_PATH) return Response.json(release);
    if (release && pathname === release.file) {
      return new Response(EMPTY_ZIP, { headers: { "Content-Type": "application/zip" } });
    }
    return new Response("<!doctype html><title>Verbatim</title>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  };
}
