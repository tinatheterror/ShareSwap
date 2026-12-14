import { ownerWaitingText } from "@/lib/owner-waiting";

/**
 * The owner's banner on an accepted request the other person has not paid for yet: "Waiting for the renter to pay." for a rental,
 * "Waiting for the borrower to pay the deposit." for an in-app borrow. Nothing for the other person, or for any other request or status.
 */
export function OwnerWaitingToPay({ request, viewerId }: {
  request: { requestType: string; status: string; depositMethod?: string | null; depositOpensAt?: string | null; item: { ownerId?: number | null } };
  viewerId: number | undefined;
}) {
  const text = request.item.ownerId === viewerId ? ownerWaitingText(request) : null;
  if (!text) return null;
  return (
    <div className="px-3 py-2 border-t border-gray-200 bg-gray-50">
      <p className="text-xs text-center text-gray-600" data-testid="text-owner-waiting-to-pay">{text}</p>
    </div>
  );
}
