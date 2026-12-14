import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OwnerWaitingToPay } from "../owner-waiting-to-pay";

const OWNER = 1;
const rental = (extra: Record<string, unknown> = {}) => ({
  requestType: "RENT", status: "ACCEPTED", item: { ownerId: OWNER }, requester: { displayName: "Tina Lee", username: "tina_lee" }, ...extra,
});

afterEach(cleanup);

describe("the owner's banner on an accepted rental the renter has not paid for", () => {
  it("says Waiting for the renter's first name to pay.", () => {
    render(<OwnerWaitingToPay request={rental()} viewerId={OWNER} />);
    expect(screen.getByTestId("text-owner-waiting-to-pay").textContent).toBe("Waiting for Tina to pay.");
  });

  it("uses the username, tidied, when there is no display name", () => {
    render(<OwnerWaitingToPay request={rental({ requester: { displayName: null, username: "tina_lee" } })} viewerId={OWNER} />);
    expect(screen.getByTestId("text-owner-waiting-to-pay").textContent).toBe("Waiting for Tina to pay.");
  });

  it("says the renter when no name is known", () => {
    render(<OwnerWaitingToPay request={rental({ requester: null })} viewerId={OWNER} />);
    expect(screen.getByTestId("text-owner-waiting-to-pay").textContent).toBe("Waiting for the renter to pay.");
  });

  it("shows nothing to the renter, for a borrow, or once the rental is paid", () => {
    for (const [request, viewerId] of [
      [rental(), 2],
      [rental({ requestType: "BORROW" }), OWNER],
      [rental({ requestType: "SWAP" }), OWNER],
      [rental({ status: "DEPOSIT_CONFIRMED" }), OWNER],
      [rental({ status: "PENDING" }), OWNER],
    ] as const) {
      const { container, unmount } = render(<OwnerWaitingToPay request={request} viewerId={viewerId} />);
      expect(container.textContent).toBe("");
      unmount();
    }
  });
});
