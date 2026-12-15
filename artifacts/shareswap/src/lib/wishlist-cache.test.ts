import { describe, expect, it } from "vitest";
import { invalidateWishlists } from "./wishlist-cache";

describe("invalidateWishlists", () => {
  it("refreshes my wishlist, the wishlist list and the community list", async () => {
    const calls: unknown[] = [];
    const client = { invalidateQueries: (arg: unknown) => { calls.push(arg); return Promise.resolve(); } };
    await invalidateWishlists(client as never);
    expect(calls).toEqual([{ queryKey: ["/api/my-wishlists"] }, { queryKey: ["/api/wishlists"] }, { queryKey: ["/api/all-wishlists"] }]);
  });
});
