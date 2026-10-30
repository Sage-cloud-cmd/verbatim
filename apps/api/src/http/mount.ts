import { type ApiErrorCode, apiErrorStatus, type Role, type RouteDef } from "@verbatim/contract";
import { DomainError } from "@verbatim/core";
import type { Context, Hono } from "hono";
import type { z } from "zod";

/**
 * `upload_link`: the owner of the link in the request, for that one link's routes only.
 * `invite`: whoever holds an invitation's code. They are nobody yet, so there is no `userId`: an
 * invitation never acts as the admin who made it.
 */
export type Caller =
  | { userId: string; role: Role | null; via: "session" | "token" }
  | { userId: string; role: null; via: "upload_link"; linkId: string }
  | { via: "invite"; inviteId: string };

/** A download: sent with `Content-Disposition: attachment`. */
export type FileReply = { body: string | Blob; contentType: string; filename: string };

type Output<S> = S extends z.ZodType ? z.output<S> : Record<string, never>;

export type RouteInput<R extends RouteDef> = {
  caller: R["access"] extends "public" ? null : Caller;
  params: R extends { params: infer P } ? Output<P> : Record<string, never>;
  query: R extends { query: infer Q } ? Output<Q> : Record<string, never>;
  body: R extends { body: "raw" }
    ? ReadableStream<Uint8Array> | null
    : R extends { body: infer B }
      ? Output<B>
      : undefined;
  request: Request;
  /** Headers to send along with a `json` or `empty` reply, e.g. the `Set-Cookie` of a sign-in. */
  responseHeaders: Headers;
};

export type RouteOutput<R extends RouteDef> = R["response"] extends "empty"
  ? undefined
  : R["response"] extends "file"
    ? FileReply
    : R["response"] extends "stream"
      ? Response
      : R["response"] extends z.ZodType
        ? z.input<R["response"]>
        : never;

export type Handler<R extends RouteDef> = (input: RouteInput<R>) => Promise<RouteOutput<R>>;

export type MountOptions = {
  /** Resolves who is calling per the route's `access`; throws `unauthorized` / `forbidden`. */
  authenticate: (route: RouteDef, request: Request) => Promise<Caller | null>;
  /** Check every JSON response against the contract (off in production). */
  checkResponses: boolean;
  /** Largest JSON request body accepted. */
  maxJsonBytes: number;
};

export function errorBody(code: ApiErrorCode, message: string) {
  return { error: { code, message } };
}

export function errorResponse(c: Context, error: DomainError) {
  return c.json(errorBody(error.code, error.message), apiErrorStatus[error.code]);
}

/** Lists which fields failed, never the values that were sent. */
function invalid(where: string, issues: readonly z.core.$ZodIssue[]): DomainError {
  const fields = [...new Set(issues.map((i) => [where, ...i.path.map(String)].join(".")))];
  return new DomainError("validation_failed", `请求参数不合法：${fields.slice(0, 5).join("、")}`);
}

function parse<S extends z.ZodType | undefined>(schema: S, where: string, value: unknown) {
  if (!schema) return {};
  const result = schema.safeParse(value);
  if (!result.success) throw invalid(where, result.error.issues);
  return result.data;
}

async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(request.headers.get("content-length"));
  if (declared > maxBytes) throw new DomainError("payload_too_large", "请求内容太大");
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new DomainError("payload_too_large", "请求内容太大");
      chunks.push(chunk);
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new DomainError("validation_failed", "请求内容不是合法的 JSON");
  }
}

function attachment(reply: FileReply): Response {
  const ascii = reply.filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(reply.body, {
    headers: {
      "Content-Type": reply.contentType,
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(reply.filename)}`,
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Returns `mount(route, handler)`: registers one contract route on the Hono app with
 * authentication by `access`, validation of params / query / body (failures are
 * `validation_failed` without echoing input), and a reply shaped by `response`.
 */
export function createMount(app: Hono, options: MountOptions) {
  const mounted = new Set<RouteDef>();

  function mount<R extends RouteDef>(route: R, handler: Handler<R>): void {
    mounted.add(route);
    app.on(route.method, route.path, async (c) => {
      const request = c.req.raw;
      const caller = await options.authenticate(route, request);
      const params = parse(route.params, "params", c.req.param());
      const query = parse(route.query, "query", c.req.query());
      const body =
        route.body === "raw"
          ? request.body
          : route.body
            ? parse(route.body, "body", await readJson(request, options.maxJsonBytes))
            : undefined;
      const responseHeaders = new Headers();
      const input = { caller, params, query, body, request, responseHeaders };
      const result = await handler(input as RouteInput<R>);
      if (route.response === "file") return attachment(result as FileReply);
      if (route.response === "stream") return result as Response;
      if (route.response !== "empty" && options.checkResponses) {
        const checked = route.response.safeParse(result);
        if (!checked.success) {
          console.error(
            `response of ${route.method} ${route.path} breaks the contract`,
            checked.error.issues,
          );
          throw new Error("response failed contract validation");
        }
      }
      const reply = route.response === "empty" ? c.body(null, 204) : c.json(result as object);
      // Put on the finished reply, not on the context: an error reply must not carry them.
      responseHeaders.forEach((value, name) => {
        reply.headers.append(name, value);
      });
      return reply;
    });
  }

  return Object.assign(mount, { mounted });
}

export type Mount = ReturnType<typeof createMount>;
