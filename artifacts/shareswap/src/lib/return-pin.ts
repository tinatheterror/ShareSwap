import { useQuery } from "@tanstack/react-query";

/** GET /api/requests/:id/return-pin. `pin` is only ever in the owner's answer, and only while the item is out. */
export interface ReturnPinState {
  usesReturnPin: boolean;
  entered: boolean;
  inPerson: boolean;
  /** A Return PIN return with an in-app deposit whose refund is still to come. */
  refundPending?: boolean;
  reportBy: string | null;
  reportByText: string | null;
  locked: boolean;
  lockedUntil: string | null;
  minutesRemaining: number;
  supportLocked: boolean;
  supportEmail: string;
  pin?: string;
}

export const RETURN_PIN_SUPPORT_EMAIL = "support@shareswap.app";
export const OWNER_RETURN_PIN_WARNING = "Check your item before sharing this PIN.";
export const OWNER_RETURN_PIN_WINDOW = "You'll have 48 hours to report damage.";
export const BORROWER_RETURN_PIN_TEXT = "Don't hand over the item until you get the PIN. You need it to get your deposit back.";

/** What the borrower sees while a Return PIN return waits for its deposit refund (in-app deposits only). It does not say when the money arrives. */
export const REFUND_PENDING_TEXT = "Item returned. Your deposit refund will be sent when the owner confirms, or automatically after 48 hours, unless they report a problem. Banks can take 5–10 business days.";
export const REFUND_PENDING_SHORT = "Item returned. Your deposit refund will be sent when the owner confirms, or automatically after 48 hours, unless they report a problem.";
export const REFUND_PENDING_BADGE = "Refund pending";

/** The words to show: the refund-pending wording only for a Return PIN return with an in-app deposit; otherwise the old wording. */
export function refundPendingOr(state: Pick<ReturnPinState, "refundPending"> | null | undefined, pending: string, old: string): string {
  return state?.refundPending ? pending : old;
}

/** "Can't get the PIN?": an email to support with the request number filled in. */
export function returnPinSupportMailto(requestId: number, email = RETURN_PIN_SUPPORT_EMAIL): string {
  const subject = `Return PIN help - request #${requestId}`;
  const body = `Hi, I can't get the Return PIN.\n\nRequest number: ${requestId}`;
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/**
 * The state of a request's Return PIN. Read straight from the network (never kept in the cache after the screen closes: gcTime 0), and
 * a failed read just means "no Return PIN", so the old screens keep working.
 */
export function useReturnPinState(requestId: number | null | undefined, enabled = true) {
  return useQuery<ReturnPinState | null>({
    queryKey: ["/api/requests", requestId, "return-pin"],
    enabled: enabled && !!requestId,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    queryFn: async () => {
      try {
        const response = await fetch(`/api/requests/${requestId}/return-pin`, { credentials: "include", cache: "no-store" });
        if (!response.ok) return null;
        return (await response.json()) as ReturnPinState;
      } catch {
        return null;
      }
    },
  });
}
