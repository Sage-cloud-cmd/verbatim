import { z } from "zod";
import { Cursor, Id, IsoDateTime } from "./common";
import { NotesState, Platform, TranscriptState } from "./library";

/*
 * Tools served at `/mcp` (streamable HTTP, `Authorization: Bearer <mcp token>`).
 * Every tool returns `structuredContent` matching `output`, plus a Markdown `text` rendering
 * for models that ignore structured output. Timestamps in text are `[mm:ss](link)` when the
 * platform supports jumping to a time, plain `[mm:ss]` otherwise.
 * Field names are snake_case because models read them.
 */

const Seconds = z.number().nonnegative();

export const McpVideo = z.object({
  video_id: Id,
  title: z.string(),
  platform: Platform,
  source_url: z.string().nullable(),
  duration_seconds: Seconds.nullable(),
  created_at: IsoDateTime,
  transcript: TranscriptState,
  notes: NotesState,
});
export type McpVideo = z.infer<typeof McpVideo>;

const tool = <I extends z.ZodObject, O extends z.ZodObject>(t: {
  title: string;
  description: string;
  input: I;
  output: O;
}) => t;

export const mcpTools = {
  list_videos: tool({
    title: "List videos",
    description:
      "List the videos in the user's Verbatim library, newest first, with transcript and notes status.",
    input: z.object({
      limit: z.number().int().min(1).max(50).default(20),
      cursor: Cursor.optional(),
    }),
    output: z.object({ videos: z.array(McpVideo), next_cursor: Cursor.nullable() }),
  }),

  search_videos: tool({
    title: "Search videos",
    description:
      "Search titles and transcript text across the user's library. Each hit points at the moment in the video where the words are spoken.",
    input: z.object({
      query: z.string().min(1).max(200),
      limit: z.number().int().min(1).max(30).default(10),
    }),
    output: z.object({
      hits: z.array(
        z.object({
          video_id: Id,
          title: z.string(),
          start_seconds: Seconds.nullable(),
          link: z.string().nullable(),
          snippet: z.string(),
        }),
      ),
    }),
  }),

  transcribe_video: tool({
    title: "Transcribe video",
    description:
      "Add a Bilibili link or a public audio/video URL to the library and start transcribing it. If the video is already there, returns it instead. Transcription takes a few minutes: poll get_video_status. Douyin, Xiaoe and YouTube cannot be fetched by the server; ask the user to use the Verbatim browser extension on that page.",
    input: z.object({ url: z.string().min(1).max(2000) }),
    output: z.object({ video: McpVideo, reused: z.boolean() }),
  }),

  get_video_status: tool({
    title: "Get video status",
    description:
      "Transcript and notes progress of one video. Read the transcript once transcript.state is ready.",
    input: z.object({ video_id: Id }),
    output: z.object({ video: McpVideo }),
  }),

  get_video_notes: tool({
    title: "Get video notes",
    description:
      "The AI notes for one video, as Markdown with timestamp links. `stale` means the transcript changed after the notes were written.",
    input: z.object({ video_id: Id }),
    output: z.object({
      video_id: Id,
      title: z.string(),
      markdown: z.string(),
      edited: z.boolean(),
      stale: z.boolean(),
    }),
  }),

  get_transcript: tool({
    title: "Get transcript",
    description:
      "Read the timestamped transcript of one video, grouped into reading paragraphs of about 45 seconds. Pages stop near max_chars; call again with from_seconds = next_from_seconds to continue.",
    input: z.object({
      video_id: Id,
      from_seconds: Seconds.default(0),
      to_seconds: Seconds.optional(),
      max_chars: z.number().int().min(1000).max(20_000).default(8000),
    }),
    output: z.object({
      video_id: Id,
      title: z.string(),
      paragraphs: z.array(
        z.object({
          start_seconds: Seconds,
          end_seconds: Seconds,
          text: z.string(),
          link: z.string().nullable(),
        }),
      ),
      /** Null at the end of the transcript (or of `to_seconds`). Always ahead of `from_seconds`. */
      next_from_seconds: Seconds.nullable(),
    }),
  }),
} as const;

export type McpToolName = keyof typeof mcpTools;

/** Sent in the MCP `initialize` result. Tool text output is written in Chinese for the same readers. */
export const mcpServer = {
  name: "Verbatim",
  instructions:
    "Verbatim 是用户自己的视频转文字库。先用 search_videos 或 list_videos 找视频；新链接用 transcribe_video 提交，再用 get_video_status 轮询，转录就绪后读 get_video_notes 和 get_transcript。抖音、小鹅通、YouTube 服务器抓不到，请用户在那个页面用 Verbatim 浏览器扩展。引用内容时保留 [mm:ss](链接) 时间戳，方便用户跳回原视频。",
} as const;
