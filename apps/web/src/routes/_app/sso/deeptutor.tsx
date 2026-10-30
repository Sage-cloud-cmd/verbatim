import { createFileRoute } from "@tanstack/react-router";
import { OpenDeepTutorRequest } from "@verbatim/contract";
import { DeepTutorSso } from "../../../features/deeptutor/Sso";
import "../../../features/deeptutor/deeptutor.css";

// Under `_app`, so someone who is not signed in signs in first and comes back here. The link is
// asked for by the page once it shows, never by the route: routes are preloaded on hover.
export const Route = createFileRoute("/_app/sso/deeptutor")({
  // `next`: the page inside DeepTutor to land on. DeepTutor's sign-in page passes it on (empty
  // when there was none); anything that is not a path inside it is dropped, not refused.
  validateSearch: (search: Record<string, unknown>): { next?: string } => {
    const next = OpenDeepTutorRequest.shape.next.safeParse(search.next);
    return next.success && next.data !== undefined ? { next: next.data } : {};
  },
  component: SsoPage,
});

function SsoPage() {
  const { next } = Route.useSearch();
  return <DeepTutorSso next={next} />;
}
