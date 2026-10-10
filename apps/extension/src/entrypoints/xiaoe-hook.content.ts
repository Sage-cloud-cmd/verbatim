import { defineContentScript } from "wxt/utils/define-content-script";
import { publishCaptures, watchResponses } from "../capture/hook";
import { xiaoeSighting } from "../capture/media";
import { PLATFORM_MATCHES } from "../config";

/** Xiaoe's main world, before the lesson app starts: watch the lesson-detail response for its audio. */
export default defineContentScript({
  matches: PLATFORM_MATCHES.xiaoe,
  runAt: "document_start",
  world: "MAIN",
  main() {
    const publish = publishCaptures("xiaoe", xiaoeSighting);
    watchResponses(
      (url) =>
        url.origin === location.origin &&
        url.pathname.includes("/xe.course.business_go.video.detail_info.get/"),
      publish,
    );
  },
});
