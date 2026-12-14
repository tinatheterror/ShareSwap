import { OWNER_WAITING_FOR_BORROWER, OWNER_WAITING_FOR_RENTER, ownerWaitingText } from "../ownerWaiting";
import { OWNER_CODE_WAITING_FOR_HOLD } from "../depositCopy";

describe("what the owner waits for on an accepted request that has not been paid for", () => {
  it("a rental says Waiting for the renter to pay., with no name", () => {
    expect(ownerWaitingText({ requestType: "RENT", status: "ACCEPTED", depositMethod: "in_app" })).toBe("Waiting for the renter to pay.");
    expect(OWNER_WAITING_FOR_RENTER).toBe("Waiting for the renter to pay.");
  });

  it("an in-app borrow says Waiting for the borrower to pay the deposit.", () => {
    expect(ownerWaitingText({ requestType: "BORROW", status: "ACCEPTED", depositMethod: "in_app" })).toBe("Waiting for the borrower to pay the deposit.");
    expect(OWNER_WAITING_FOR_BORROWER).toBe("Waiting for the borrower to pay the deposit.");
  });

  it("a borrow deposit hold that has not opened yet keeps its own wording", () => {
    expect(ownerWaitingText({ requestType: "BORROW", status: "ACCEPTED", depositMethod: "in_app", depositOpensAt: "2026-12-20T08:00:00.000Z" })).toBe(OWNER_CODE_WAITING_FOR_HOLD);
  });

  it("there is nothing to wait for on an in-person borrow, a swap, a gift, or once the request is past ACCEPTED", () => {
    expect(ownerWaitingText({ requestType: "BORROW", status: "ACCEPTED", depositMethod: "in_person" })).toBeNull();
    expect(ownerWaitingText({ requestType: "SWAP", status: "ACCEPTED", depositMethod: "in_app" })).toBeNull();
    expect(ownerWaitingText({ requestType: "GIFT", status: "ACCEPTED", depositMethod: "in_app" })).toBeNull();
    for (const status of ["PENDING", "DEPOSIT_CONFIRMED", "IN_PROGRESS", "DECLINED"]) {
      expect(ownerWaitingText({ requestType: "RENT", status, depositMethod: "in_app" })).toBeNull();
      expect(ownerWaitingText({ requestType: "BORROW", status, depositMethod: "in_app" })).toBeNull();
    }
  });
});
