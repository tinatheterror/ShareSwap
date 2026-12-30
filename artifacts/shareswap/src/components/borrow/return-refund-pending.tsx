import { useReturnPinState, refundPendingOr } from "@/lib/return-pin";

/**
 * A piece of borrower wording that is different while a Return PIN return waits for its deposit refund. Only that case (an in-app deposit)
 * shows `pending`; every other return, including the old return flow and in-person deposits, keeps `old`.
 */
export function RefundPendingText({ requestId, pending, old }: { requestId: number; pending: string; old: string }) {
  const { data } = useReturnPinState(requestId);
  return <>{refundPendingOr(data, pending, old)}</>;
}
