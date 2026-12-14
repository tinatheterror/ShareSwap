import { ownerWaitingForRenterToPay, renterFirstName } from "@/lib/owner-waiting";

/**
 * The owner's banner on an accepted rental the renter has not paid for yet: "Waiting for Tina to pay." Nothing for any other request
 * or status, and nothing for the renter.
 */
export function OwnerWaitingToPay({ request, viewerId }: {
  request: { requestType: string; status: string; item: { ownerId?: number | null }; requester?: { displayName?: string | null; username?: string | null } | null };
  viewerId: number | undefined;
}) {
  if (request.requestType !== "RENT" || request.status !== "ACCEPTED" || request.item.ownerId !== viewerId) return null;
  return (
    <div className="px-3 py-2 border-t border-gray-200 bg-gray-50">
      <p className="text-xs text-center text-gray-600" data-testid="text-owner-waiting-to-pay">
        {ownerWaitingForRenterToPay(renterFirstName(request.requester?.displayName, request.requester?.username))}
      </p>
    </div>
  );
}
