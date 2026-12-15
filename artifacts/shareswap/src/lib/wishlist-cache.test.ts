import { describe, expect, it } from "vitest";
import { invalidateWishlists, isOnWishlist } from "./wishlist-cache";

describe("invalidateWishlists", () => {
  it("refreshes my wishlist, the wishlist list and the community list", async () => {
    const calls: unknown[] = [];
    const client = { invalidateQueries: (arg: unknown) => { calls.push(arg); return Promise.resolve(); } };
    await invalidateWishlists(client as never);
    expect(calls).toEqual([{ queryKey: ["/api/my-wishlists"] }, { queryKey: ["/api/wishlists"] }, { queryKey: ["/api/all-wishlists"] }]);
  });
});

describe("isOnWishlist", () => {
  const list = [{ itemName: "Cordless  Drill" }, { itemName: "Tent" }];
  it("matches the item name however it is capitalised or spaced", () => {
    expect(isOnWishlist(list, "cordless drill")).toBe(true);
    expect(isOnWishlist(list, "  TENT ")).toBe(true);
  });
  it("is false for another item, an empty list, or no list yet", () => {
    expect(isOnWishlist(list, "Ladder")).toBe(false);
    expect(isOnWishlist([], "Tent")).toBe(false);
    expect(isOnWishlist(undefined, "Tent")).toBe(false);
    expect(isOnWishlist(list, undefined)).toBe(false);
  });
});
