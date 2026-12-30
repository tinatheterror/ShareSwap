import { KeyRound } from "lucide-react";
import { OWNER_RETURN_PIN_WARNING, OWNER_RETURN_PIN_WINDOW, useReturnPinState } from "@/lib/return-pin";

/**
 * The owner's Return PIN, while the item is out. Shown only when the server sends it (the owner's answer, IN_PROGRESS, not yet typed).
 * An in-person deposit has no 48 hours to report damage, so it gets only the first sentence.
 */
export function OwnerReturnPinCard({ requestId, status }: { requestId: number; status: string }) {
  const state = useReturnPinState(requestId, status === "IN_PROGRESS");
  const pin = state.data?.pin;
  if (status !== "IN_PROGRESS" || !pin) return null;
  return (
    <div data-testid="owner-return-pin-card" className="px-3 py-2 border-t border-indigo-100 bg-indigo-50 space-y-1 text-center">
      <p className="text-xs font-medium uppercase tracking-[0.2em] text-indigo-600">Return PIN</p>
      <p data-testid="owner-return-pin" className="text-3xl font-bold tracking-[0.4em] text-indigo-900">{pin}</p>
      <p className="text-xs text-indigo-800">
        {OWNER_RETURN_PIN_WARNING}
        {!state.data?.inPerson && ` ${OWNER_RETURN_PIN_WINDOW}`}
      </p>
    </div>
  );
}
