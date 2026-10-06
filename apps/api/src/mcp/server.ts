import { type CallToolResult, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { type McpToolName, mcpServer, mcpTools } from "@verbatim/contract";
import { DomainError } from "@verbatim/core";
import { ToolFailure, toolErrorText } from "./errors";
import { type ToolCall, type ToolContext, type ToolInput, toolHandlers } from "./tools";
import { PROGRESS_TOTAL, WaitAborted } from "./wait";

export const SERVER_VERSION = "0.5.0";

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

/**
 * What the request itself brings to a tool: its cancellation, and a way to report progress when
 * (and only when) the client sent a progress token. A notification that can no longer be
 * delivered, because the client has gone, is dropped: the tool's work does not depend on it.
 */
function toolCall(request: ServerContext["mcpReq"]): ToolCall {
  const progressToken = request._meta?.progressToken;
  if (progressToken === undefined) return { signal: request.signal };
  return {
    signal: request.signal,
    progress: ({ progress, message }) =>
      request
        .notify({
          method: "notifications/progress",
          params: { progressToken, progress, total: PROGRESS_TOTAL, message },
        })
        .catch(() => {}),
  };
}

async function runTool<N extends McpToolName>(
  name: N,
  ctx: ToolContext,
  input: ToolInput<N>,
  call: ToolCall,
): Promise<CallToolResult> {
  try {
    const handler = toolHandlers[name] as (
      c: ToolContext,
      i: ToolInput<N>,
      call: ToolCall,
    ) => Promise<{ text: string; structured: Record<string, unknown> }>;
    const result = await handler(ctx, input, call);
    return { content: [{ type: "text", text: result.text }], structuredContent: result.structured };
  } catch (error) {
    // A cancelled call has nobody left to answer; the protocol layer drops whatever is returned.
    if (error instanceof WaitAborted) {
      return { content: [{ type: "text", text: "请求已取消。" }], isError: true };
    }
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
      (input: ToolInput<typeof name>, request: ServerContext) =>
        runTool(name, ctx, input, toolCall(request.mcpReq)),
    );
  }
  return server;
}
