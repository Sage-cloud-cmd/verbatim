import type { Library, TokenAuth } from "@verbatim/core";

export type McpDeps = {
  library: Library;
  tokens: TokenAuth;
  /** e.g. `https://verbatim.example.com`; tool text links to `${publicOrigin}/videos/:id`. */
  publicOrigin: string;
};

/**
 * Serves every request to `/mcp`. The server lane mounts it (`app.all("/mcp", …)`);
 * the MCP lane owns this folder and replaces the body.
 */
export function mcpEndpoint(_deps: McpDeps): (request: Request) => Promise<Response> {
  return async () => new Response("MCP not implemented yet", { status: 501 });
}
