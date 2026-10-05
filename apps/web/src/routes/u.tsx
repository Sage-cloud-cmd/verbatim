import { createFileRoute } from "@tanstack/react-router";
import { UploadLinkPage } from "../features/uploadLink/UploadLinkPage";
import "../features/uploadLink/uploadLink.css";

// Public, outside `_app`: opened from a link DeepTutor hands out (`/u#<code>`), usually on a phone
// that is not signed in to Verbatim. The code is the only credential; see features/uploadLink.
export const Route = createFileRoute("/u")({
  component: UploadLinkPage,
});
