import { createFileRoute } from "@tanstack/react-router";
import { JoinPage } from "../features/join/JoinPage";
import "../features/join/join.css";

// Public, outside `_app`: opened from an invitation (`/join#<code>`), usually on a phone and from
// a chat app, by someone who has no account yet. The code is the only credential; see features/join.
export const Route = createFileRoute("/join")({
  component: JoinPage,
});
