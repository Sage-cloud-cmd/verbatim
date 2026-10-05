// What the upload-link page (`/u`) calls. The link's code is its only credential: it goes in
// `UPLOAD_LINK_HEADER` on the upload-link routes and nowhere else — not on other routes, not in a
// URL, and without the session cookie, so a signed-in visitor acts only as the link.
import { type RouteDef, type RouteName, routes, UPLOAD_LINK_HEADER } from "@verbatim/contract";
import { ApiError, type CallArgs, createApiClient, type Output } from "./client";
import { putFile } from "./upload";

/** The JSON routes an upload link calls; its PUT goes through `putWithLink`. */
export type UploadLinkRoute = "uploadLinkInfo" | "uploadLinkCreateUpload" | "uploadLinkCreateVideo";

export type UploadLinkClient = <N extends UploadLinkRoute>(
  name: N,
  ...rest: CallArgs<N>
) => Promise<Output<N>>;

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export function createUploadLinkClient(
  code: string,
  fetchImpl: Fetch = (input, init) => globalThis.fetch(input, init),
): UploadLinkClient {
  const call = createApiClient({
    fetch: (input, init) =>
      fetchImpl(input, {
        ...init,
        credentials: "omit",
        headers: { ...(init.headers as Record<string, string>), [UPLOAD_LINK_HEADER]: code },
      }),
  });
  return function linkCall<N extends UploadLinkRoute>(
    name: N,
    ...rest: CallArgs<N>
  ): Promise<Output<N>> {
    // The type already says so; this keeps a cast or a renamed route from carrying the code.
    const def: RouteDef = routes[name as RouteName];
    if (def.access !== "upload_link" || def.body === "raw") {
      return Promise.reject(new Error(`${name} is not an upload-link route`));
    }
    return call(name, ...rest);
  };
}

const putPattern = new RegExp(`^${routes.uploadLinkPutUpload.path.replace(":id", "[^/?#]+")}$`);

/** Only the link's own PUT route (`/api/uploads/by-link/<id>`) gets the code. */
export function isLinkPutPath(path: string): boolean {
  return putPattern.test(path);
}

export function putWithLink(
  code: string,
  putPath: string,
  file: File,
  onProgress: (loaded: number, total: number) => void,
  signal: AbortSignal,
): Promise<void> {
  if (!isLinkPutPath(putPath)) {
    return Promise.reject(new ApiError("invalid_response", "上传地址不对", null));
  }
  return putFile(putPath, file, onProgress, signal, { [UPLOAD_LINK_HEADER]: code });
}
