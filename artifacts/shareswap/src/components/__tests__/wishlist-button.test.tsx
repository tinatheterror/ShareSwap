import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WishlistButton } from "../wishlist-button";

afterEach(cleanup);

describe("WishlistButton", () => {
  it("offers Add to Wishlist, and tapping it adds", () => {
    const onAdd = vi.fn();
    render(<WishlistButton onWishlist={false} pending={false} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole("button", { name: /Add to Wishlist/ }));
    expect(onAdd).toHaveBeenCalledOnce();
  });

  it("is disabled while the add is in flight, so a second tap cannot go out", () => {
    const onAdd = vi.fn();
    render(<WishlistButton onWishlist={false} pending onAdd={onAdd} />);
    const button = screen.getByRole("button", { name: /Add to Wishlist/ });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("once it is on the wishlist it shows a disabled 'On your wishlist' and no Add button", () => {
    const onAdd = vi.fn();
    render(<WishlistButton onWishlist pending={false} onAdd={onAdd} />);
    const button = screen.getByRole("button", { name: /On your wishlist/ });
    expect(button).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Add to Wishlist/ })).toBeNull();
    fireEvent.click(button);
    expect(onAdd).not.toHaveBeenCalled();
  });
});
