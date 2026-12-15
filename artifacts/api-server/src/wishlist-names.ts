/** One name for "the same wishlist item": trimmed, lower case, runs of spaces collapsed. Matches wishlistNameSql below. */
export function normalizeWishlistName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}
