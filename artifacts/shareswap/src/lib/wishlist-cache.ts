import type { QueryClient } from "@tanstack/react-query";

/** The cached wishlist lists a new wishlist item shows up in. Refreshed after "Add to Wishlist" so My Wishlist has it straight away. */
export const WISHLIST_QUERY_KEYS = [["/api/my-wishlists"], ["/api/wishlists"], ["/api/all-wishlists"]] as const;

export function invalidateWishlists(queryClient: Pick<QueryClient, "invalidateQueries">) {
  return Promise.all(WISHLIST_QUERY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey: [...queryKey] })));
}

const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/** True when one of the person's wishlist entries is this item's name (same rule the server uses to refuse a duplicate). */
export function isOnWishlist(wishlist: { itemName: string }[] | null | undefined, itemName: string | null | undefined): boolean {
  if (!itemName || !wishlist) return false;
  const key = nameKey(itemName);
  return wishlist.some((w) => nameKey(w.itemName ?? "") === key);
}
