import type { QueryClient } from "@tanstack/react-query";

/** The cached wishlist lists a new wishlist item shows up in. Refreshed after "Add to Wishlist" so My Wishlist has it straight away. */
export const WISHLIST_QUERY_KEYS = [["/api/my-wishlists"], ["/api/wishlists"], ["/api/all-wishlists"]] as const;

export function invalidateWishlists(queryClient: Pick<QueryClient, "invalidateQueries">) {
  return Promise.all(WISHLIST_QUERY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey: [...queryKey] })));
}
