import { useQuery } from "@tanstack/react-query";
import { healthQuery } from "../api/queries";

/**
 * Whether the server reports that its worker is not running. Asked only while `watching`: while
 * the page shows something queued or under way. Not knowing (not asked, no answer yet, the
 * question failed) counts as running.
 */
export function useWorkerDown(watching: boolean): boolean {
  const health = useQuery({ ...healthQuery, enabled: watching });
  return watching && health.data?.worker.alive === false;
}
