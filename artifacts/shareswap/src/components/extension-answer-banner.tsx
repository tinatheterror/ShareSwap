import { extensionAcceptLabel, extensionMoney } from "@/lib/extension-price";

/**
 * The owner's pending extension request, with the answer on it: "Accept ($5.71)" / "Decline", and for a rental the line
 * "$5.71 charged to the renter when you accept" (accepting charges the renter's saved card). A borrow extension is free: plain "Accept".
 */
export function ExtensionAnswerBanner({ message, newReturnDate, amount, busy, onAccept, onDecline }: {
  /** "+1 day" */
  message: string | null;
  newReturnDate: string | null;
  amount: number;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
}) {
  return (
    <div className="mt-2 w-full rounded-lg border border-amber-200 bg-amber-50 p-3 text-center" data-testid="extension-answer-banner">
      <p className="text-xs font-semibold text-amber-800">Extension requested{message ? `: ${message}` : ""}</p>
      {newReturnDate && <p className="text-xs text-amber-700 mt-0.5">New return date: {newReturnDate}</p>}
      {amount > 0 && (
        <p className="text-xs text-amber-700 mt-0.5" data-testid="extension-charge-note">
          {extensionMoney(amount)} charged to the renter when you accept
        </p>
      )}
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
    </div>
  );
}
