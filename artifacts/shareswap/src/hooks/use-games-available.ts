import { useQuery } from "@tanstack/react-query";
import { gamesEnabled } from "@/lib/games-flags";

/**
 * Whether any sponsored game is active right now (the server lists only the active ones at /api/games, the same list the Games page
 * reads). The Games entry points are hidden while there are none, and appear by themselves as soon as one is.
 *
 * Always "none" while the launch switch is off (lib/games-flags.ts): nothing is fetched and no entry point shows.
 *
 * While the list is loading, and if it cannot be read, it counts as "none": an entry that may lead nowhere is never shown.
 */
export function useGamesAvailable(enabled = true): { available: boolean } {
  const { data, isLoading, isError } = useQuery<unknown[]>({
    queryKey: ["/api/games"],
    enabled: enabled && gamesEnabled(),
    staleTime: 60_000,
  });
  if (!gamesEnabled() || isLoading || isError) return { available: false };
  return { available: Array.isArray(data) && data.length > 0 };
}
