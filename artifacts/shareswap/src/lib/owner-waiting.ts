import { OWNER_CODE_WAITING_FOR_HOLD } from "@/lib/deposit-copy";

export const OWNER_WAITING_FOR_RENTER = "Waiting for the renter to pay.";
export const OWNER_WAITING_FOR_BORROWER = "Waiting for the borrower to pay the deposit.";

/**
 * What the owner sees on an accepted request that has not been paid for yet, or null when there is nothing to wait for:
 * - a rental: waiting for the renter to pay;
 * - a borrow with an in-app deposit: waiting for the borrower to pay the deposit (or, for a deposit hold that has not opened yet, to place it).
 * An in-person borrow, a swap and a gift have no payment to wait for. Same wording as the mobile app.
 */
export function ownerWaitingText(request: { requestType: string; status: string; depositMethod?: string | null; depositOpensAt?: string | null }): string | null {
  if (request.status !== "ACCEPTED") return null;
  if (request.requestType === "RENT") return OWNER_WAITING_FOR_RENTER;
  if (request.requestType === "BORROW" && request.depositMethod === "in_app") {
    return request.depositOpensAt ? OWNER_CODE_WAITING_FOR_HOLD : OWNER_WAITING_FOR_BORROWER;
  }
  return null;
}
