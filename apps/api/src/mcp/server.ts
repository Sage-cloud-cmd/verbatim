import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { type McpToolName, mcpServer, mcpTools } from "@verbatim/contract";
import { DomainError } from "@verbatim/core";
import { ToolFailure, toolErrorText } from "./errors";
import { type ToolContext, type ToolInput, toolHandlers } from "./tools";

export const SERVER_VERSION = "0.3.0";

/** Tools that only read; the others add to the library, queue work or open an upload link. */
const readOnly: Record<McpToolName, boolean> = {
  list_videos: true,
  search_videos: true,
  transcribe_video: false,
  get_video_status: true,
  get_video_notes: true,
  get_transcript: true,
  get_video_context: true,
  retry_transcription: false,
  generate_video_notes: false,
  create_upload_link: false,
  get_upload_link: true,
};

async function runTool<N extends McpToolName>(
  name: N,
  ctx: ToolContext,
  input: ToolInput<N>,
): Promise<CallToolResult> {
  try {
    const handler = toolHandlers[name] as (
      c: ToolContext,
      i: ToolInput<N>,
    ) => Promise<{ text: string; structured: Record<string, unknown> }>;
    const result = await handler(ctx, input);
    return { content: [{ type: "text", text: result.text }], structuredContent: result.structured };
  } catch (error) {
    if (!(error instanceof ToolFailure) && !(error instanceof DomainError)) {
      console.error(`[mcp] ${name} failed`, error);
    }
    return { content: [{ type: "text", text: toolErrorText(error) }], isError: true };
  }
}

/**
 * One server instance per HTTP request (stateless serving), bound to the person the bearer
 * token belongs to. Every tool reads and writes only that person's library.
 */
export function buildMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer(
    { name: mcpServer.name, version: SERVER_VERSION },
    { instructions: mcpServer.instructions },
  );
  for (const name of Object.keys(mcpTools) as McpToolName[]) {
    const def = mcpTools[name];
    server.registerTool(
      name,
      {
        title: def.title,
        description: def.description,
        inputSchema: def.input,
        outputSchema: def.output,
        annotations: { readOnlyHint: readOnly[name], openWorldHint: false },
      },
      (input: ToolInput<typeof name>) => runTool(name, ctx, input),
    );
  }
  return server;
}
