import { defineContentScript } from "wxt/utils/define-content-script";
import { publishCaptures, watchResponses } from "../capture/hook";
import { douyinSighting } from "../capture/media";
import { PLATFORM_MATCHES } from "../config";

/** Douyin's main world, before its own scripts: watch the video-detail response for the audio track. */
export default defineContentScript({
  matches: PLATFORM_MATCHES.douyin,
  runAt: "document_start",
  world: "MAIN",
  main() {
    const publish = publishCaptures("douyin", douyinSighting);
    watchResponses((url) => {
      const host = url.hostname.toLowerCase();
      return (
        (host === "douyin.com" || host.endsWith(".douyin.com")) &&
        url.pathname.includes("/aweme/v1/web/aweme/detail/")
      );
    }, publish);
  },
});
