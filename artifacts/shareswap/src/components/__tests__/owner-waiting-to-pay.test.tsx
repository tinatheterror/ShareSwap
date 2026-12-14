import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OwnerWaitingToPay } from "../owner-waiting-to-pay";
import { ownerWaitingText } from "@/lib/owner-waiting";
import { OWNER_CODE_WAITING_FOR_HOLD } from "@/lib/deposit-copy";

const OWNER = 1;
const accepted = (requestType: string, extra: Record<string, unknown> = {}) => ({
  requestType, status: "ACCEPTED", depositMethod: "in_app", item: { ownerId: OWNER }, ...extra,
});

afterEach(cleanup);

describe("the owner's banner on an accepted request the other person has not paid for", () => {
  it("a rental says Waiting for the renter to pay., with no name", () => {
    render(<OwnerWaitingToPay request={accepted("RENT")} viewerId={OWNER} />);
    expect(screen.getByTestId("text-owner-waiting-to-pay").textContent).toBe("Waiting for the renter to pay.");
  });

  it("an in-app borrow says Waiting for the borrower to pay the deposit.", () => {
    render(<OwnerWaitingToPay request={accepted("BORROW")} viewerId={OWNER} />);
    expect(screen.getByTestId("text-owner-waiting-to-pay").textContent).toBe("Waiting for the borrower to pay the deposit.");
  });

  it("a borrow deposit hold that has not opened yet keeps its own wording", () => {
    render(<OwnerWaitingToPay request={accepted("BORROW", { depositOpensAt: "2026-12-20T08:00:00.000Z" })} viewerId={OWNER} />);
    expect(screen.getByTestId("text-owner-waiting-to-pay").textContent).toBe(OWNER_CODE_WAITING_FOR_HOLD);
  });

  it("shows nothing to the renter or borrower, for an in-person borrow, a swap, a gift, or once the request is paid", () => {
    for (const [request, viewerId] of [
      [accepted("RENT"), 2],
      [accepted("BORROW"), 2],
      [accepted("BORROW", { depositMethod: "in_person" }), OWNER],
      [accepted("SWAP"), OWNER],
      [accepted("GIFT"), OWNER],
      [accepted("RENT", { status: "DEPOSIT_CONFIRMED" }), OWNER],
      [accepted("BORROW", { status: "PENDING" }), OWNER],
    ] as const) {
      const { container, unmount } = render(<OwnerWaitingToPay request={request} viewerId={viewerId} />);
      expect(container.textContent).toBe("");
      unmount();
    }
  });

  it("uses the same wording as the mobile app", () => {
    expect(ownerWaitingText(accepted("RENT"))).toBe("Waiting for the renter to pay.");
    expect(ownerWaitingText(accepted("BORROW"))).toBe("Waiting for the borrower to pay the deposit.");
  });
});
