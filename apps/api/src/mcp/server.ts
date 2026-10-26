import { type CallToolResult, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { type McpToolName, mcpServer, mcpTools } from "@verbatim/contract";
import { DomainError } from "@verbatim/core";
import { z } from "zod";
import { ToolFailure, toolErrorText } from "./errors";
import { type ToolCall, type ToolContext, type ToolInput, toolHandlers } from "./tools";
import { PROGRESS_TOTAL, WaitAborted } from "./wait";

export const SERVER_VERSION = "0.6.0";

/** Tools that only read; the others add to the library, queue work or open an upload link. */
const readOnly: Record<McpToolName, boolean> = {
  list_videos: true,
  search_videos: true,
  transcribe_video: false,
  get_video_status: true,
  get_video_notes: true,
  get_transcript: true,
  get_video_context: true,
  get_series: true,
  retry_transcription: false,
  generate_video_notes: false,
  create_upload_link: false,
  get_upload_link: true,
};

/**
 * What every tool lists as its output: an object, and nothing about what is in it.
 *
 * A client reads a tool's output schema once, when it connects, and checks every later answer
 * against that copy: the Python SDK raises "Invalid structured content" on a mismatch, and
 * DeepTutor keeps one connection per person for days. Listing the exact schema therefore turns any
 * release that adds a field into "tool call failed" for everyone already connected. It did, on
 * 2026-10-11: after a release that added fields, transcribe_video, get_video_context and
 * get_transcript failed in DeepTutor until its connections were made again.
 *
 * The exact shape of each answer is still the contract's (`mcpTools[name].output`). It is checked
 * here on the way out (`inContract`), where a mismatch is this server's own bug and not a reason
 * to refuse somebody an answer.
 */
const ANY_OBJECT = z.looseObject({});

/**
 * Whether a tool's answer is what the contract says. Outside it: a failure where answers are
 * checked (tests, development), and one logged line naming the fields, never their contents, in
 * production, where the person still gets the answer.
 */
function inContract(name: McpToolName, structured: unknown, strict: boolean): void {
  const checked = mcpTools[name].output.safeParse(structured);
  if (checked.success) return;
  const where = checked.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
  if (strict) throw new Error(`${name} answered outside its contract: ${where}`);
  console.error(`[mcp] ${name} answered outside its contract: ${where}`);
}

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
  if (ctx.refusal !== undefined) {
    return { content: [{ type: "text", text: ctx.refusal }], isError: true };
  }
  try {
    const handler = toolHandlers[name] as (
      c: ToolContext,
      i: ToolInput<N>,
      call: ToolCall,
    ) => Promise<{ text: string; structured: Record<string, unknown> }>;
    const result = await handler(ctx, input, call);
    inContract(name, result.structured, ctx.checkOutputs ?? true);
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
        outputSchema: ANY_OBJECT,
        annotations: { readOnlyHint: readOnly[name], openWorldHint: false },
      },
      (input: ToolInput<typeof name>, request: ServerContext) =>
        runTool(name, ctx, input, toolCall(request.mcpReq)),
    );
  }
  return server;
}
