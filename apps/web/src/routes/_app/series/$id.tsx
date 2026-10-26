import { createFileRoute } from "@tanstack/react-router";
import { seriesQuery } from "../../../api/queries";
import { SeriesPage } from "../../../features/series/SeriesPage";

export const Route = createFileRoute("/_app/series/$id")({
  // Asked for as soon as the route is known (a pointer resting on a series' card), not on first draw.
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(seriesQuery(params.id));
  },
  component: SeriesRoute,
});

function SeriesRoute() {
  const { id } = Route.useParams();
  // Another series is another page: nothing of the last one's place carries over.
  return <SeriesPage key={id} id={id} />;
}
