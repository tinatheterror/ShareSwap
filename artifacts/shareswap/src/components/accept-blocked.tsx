// The owner's Accept button is disabled for a pending request while another request on the same item is accepted (or its claim is open).
// The server decides (`acceptBlocked` on the request, and a 409 ITEM_HAS_ACCEPTED_REQUEST if an accept is tried anyway).

export const ACCEPT_BLOCKED_MESSAGE = "You already have an accepted request for this item.";
export const ITEM_HAS_ACCEPTED_REQUEST_CODE = "ITEM_HAS_ACCEPTED_REQUEST";

export function isAcceptBlocked(request: { acceptBlocked?: boolean; status: string }): boolean {
  return !!request.acceptBlocked && request.status === "PENDING";
}

export function AcceptBlockedNote({ requestId }: { requestId: number }) {
  return (
    <p className="text-[10px] text-amber-700 w-full" data-testid={`accept-blocked-${requestId}`}>
      {ACCEPT_BLOCKED_MESSAGE}
    </p>
  );
}
