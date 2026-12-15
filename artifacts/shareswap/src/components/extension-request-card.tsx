import { extensionAcceptLabel, extensionMoney } from "@/lib/extension-price";

/**
 * The "extension requested" card in the chat. For the owner, while it is the pending request, it carries the answer: Accept ($20) and
 * Decline (a rental extension shows its price; accepting charges the renter's saved card). Everyone else sees the history entry.
 */
export function ExtensionRequestCard({ actorLabel, days, newReturnDate, amount, processingFee, iRequested, canAnswer, answered, busy, onAccept, onDecline }: {
  actorLabel: string;
  days: number | undefined;
  newReturnDate: string | null;
  amount: number;
  processingFee: number;
  iRequested: boolean;
  canAnswer: boolean;
  /** The owner's view of a request that is no longer pending. */
  answered: boolean;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
}) {
  return (
    <div className="w-full max-w-xs mx-auto rounded-lg border border-amber-200 bg-amber-50 p-3 text-center" data-testid="extension-request-card">
      <p className="text-xs font-semibold text-amber-800">
        ⏳ {actorLabel} +{days} day{days !== 1 ? "s" : ""}
      </p>
      {newReturnDate && <p className="text-xs text-amber-700 mt-0.5">New return date: {newReturnDate}</p>}
      {amount > 0 && (
        <p className="text-xs text-amber-700 mt-0.5" data-testid="extension-card-price">
          {iRequested
            ? `${extensionMoney(amount)} + $${processingFee.toFixed(2)} fee, charged only if the owner accepts`
            : `${extensionMoney(amount)} for the extra days, charged to the renter when you accept`}
        </p>
      )}
      {canAnswer && (
        <div className="flex gap-2 mt-2 justify-center">
          <button
            data-testid="button-accept-extension"
            className="px-3 py-1 text-xs rounded bg-green-600 text-white font-medium hover:bg-green-700 disabled:opacity-50"
            disabled={busy}
            onClick={onAccept}
          >
            {extensionAcceptLabel(amount)}
          </button>
          <button
            data-testid="button-decline-extension"
            className="px-3 py-1 text-xs rounded border border-gray-300 text-gray-700 font-medium hover:bg-gray-50 disabled:opacity-50"
            disabled={busy}
            onClick={onDecline}
          >
            Decline
          </button>
        </div>
      )}
      {answered && <p className="text-xs text-muted-foreground mt-1">Already responded</p>}
    </div>
  );
}
