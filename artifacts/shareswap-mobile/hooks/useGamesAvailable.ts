import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api";

/**
 * Whether any sponsored game is active right now (the server lists only the active ones at /api/games, the same list the Games screen
 * reads, under the same query key). The Games entry points are hidden while there are none, and appear by themselves as soon as one is.
 *
 * While the list is still loading it counts as "none yet", so an entry that leads nowhere is never shown; if the list cannot be read,
 * the entry shows and the Games screen explains itself.
 */
export function useGamesAvailable(enabled = true): { available: boolean } {
  const { data, isLoading, isError } = useQuery<unknown[]>({
    queryKey: ["/api/games"],
    queryFn: () => apiGet<unknown[]>("/api/games"),
    enabled,
    staleTime: 60_000,
  });
  if (isLoading) return { available: false };
  if (isError) return { available: true };
  return { available: Array.isArray(data) && data.length > 0 };
}
