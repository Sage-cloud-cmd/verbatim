import type { FetchedMedia, Progress, RecognizedSource } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { classifyUrl } from "../recognize";
import { downloadMedia, type PublicMediaContext } from "./public-media";

/**
 * One 学丞 lesson: the plain MP4 on `img.ixuecheng.cn` that the course page hands its buyer. The
 * address is stable and unsigned and the CDN serves it to anonymous requests, so the server
 * downloads it like any public media. It never touches the site's API, anyone's login, or the
 * encrypted HLS stream and its key.
 *
 * The address is checked again against the recognizer's shape before anything is requested, and
 * redirects are refused outright: the CDN answers this address itself (206 on Range, 200 whole),
 * so a redirect means something else is going on, and following it would leave the one host this
 * source is allowed to talk to. The CDN labels some files `application/x-www-form-urlencoded`,
 * so no content type is refused; ffprobe decides whether the file is media.
 */
export async function fetchXuecheng(
  ctx: PublicMediaContext,
  source: RecognizedSource,
  workDir: string,
  signal: AbortSignal,
  onProgress: Progress,
): Promise<FetchedMedia> {
  const classified = await classifyUrl(source.canonicalUrl);
  if (
    classified?.kind !== "source" ||
    classified.source.platform !== "xuecheng" ||
    classified.source.canonicalUrl !== source.canonicalUrl
  ) {
    throw new JobFailure("source_unsupported", "不是学丞课程视频的地址");
  }
  return downloadMedia(
    ctx,
    {
      url: new URL(source.canonicalUrl),
      extension: ".mp4",
      acceptContentType: () => true,
      onStatus: (status) =>
        [401, 403, 404, 410].includes(status)
          ? new JobFailure(
              "source_unavailable",
              "学丞课程视频地址已失效，请在课程页面重新提交这节课",
            )
          : new JobFailure("download_failed", `学丞课程视频下载失败（HTTP ${status}）`),
      label: "学丞课程视频",
      // The file name is a hash: the title comes from the page the extension read it from.
      title: null,
      accept: "*/*",
    },
    workDir,
    signal,
    onProgress,
  );
}
