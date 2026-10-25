import { createHash } from "node:crypto";
import { fakeLibrary, fakePipeline, fakeTokens, noUploadLinks } from "./fake-library";
import { mcpEndpoint } from "./index";

// What a client keeps of Verbatim's MCP server from the moment it connects: the server's
// instructions and the tool list, exactly as `initialize` and `tools/list` give them to a
// 2025-era client (DeepTutor). DeepTutor keeps one connection per person for days and never
// reads either again, so a release that changes them is to make it connect again, and only such a
// release. `deploy/remote.sh` runs this file with the new release's code and compares what it
// prints with what DeepTutor was last given (kept in a file), or else with what the old release's
// code prints.
//
// Run as `bun apps/api/src/mcp/listing.ts` from a release: it prints the SHA-256 of the listing.
// Nothing is read but the code: no database, no configuration, no network.

const TOKEN = "listing";

/** The instructions and the tools as one canonical text. */
export async function toolListing(): Promise<string> {
  const handle = mcpEndpoint({
    library: fakeLibrary([]),
    tokens: fakeTokens({ [TOKEN]: "listing" }),
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(),
    publicOrigin: "https://listing.invalid",
    defaultWaitSeconds: 0,
  });
  const ask = async (method: string, params?: Record<string, unknown>) => {
    const response = await handle(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
      }),
    );
    const body = (await response.json()) as { result?: Record<string, unknown> };
    if (!response.ok || !body.result) throw new Error(`${method} answered ${response.status}`);
    return body.result;
  };
  const started = await ask("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "verbatim-listing", version: "1" },
  });
  const { tools } = await ask("tools/list");
  return JSON.stringify({ instructions: started.instructions ?? null, tools });
}

/** What `deploy/remote.sh` compares between two releases. */
export async function toolListingHash(): Promise<string> {
  return createHash("sha256")
    .update(await toolListing())
    .digest("hex");
}

if (import.meta.main) console.log(await toolListingHash());
