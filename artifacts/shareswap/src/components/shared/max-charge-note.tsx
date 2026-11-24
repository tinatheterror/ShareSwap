import { formatMoney } from "@/lib/money";

export const ESTIMATING_LABEL = "Estimating replacement value…";

export const LOW_CONFIDENCE_NOTE =
  "Low-confidence estimate. This is the most you can recover. Add brand, model, details or clearer photos to improve the estimate.";

/**
 * "Maximum charge if not returned: $X" for the Borrow and Rental cards on the list-an-item form. The number is the server's
 * replacement value (the AI's value, or the fallback) and the owner cannot change it. While it is the fallback a low-confidence note
 * says why, and "Updating estimate…" shows while an automatic re-estimate runs.
 */
export function MaxChargeNote({
  maxCharge,
  valuationSource,
  updating,
  unavailable,
  blockedMessage,
}: {
  maxCharge: number | null | undefined;
  valuationSource: "ai" | "fallback" | null | undefined;
  updating?: boolean;
  unavailable?: boolean;
  blockedMessage?: string | null;
}) {
  return (
    <div className="mt-2 pt-2 border-t border-gray-200 space-y-1" data-testid="max-charge-note">
      {maxCharge && maxCharge > 0 ? (
        <p className="text-xs font-medium text-gray-700">
          Maximum charge if not returned:{" "}
          <span className="font-semibold text-gray-900" data-testid="max-charge-value">{formatMoney(maxCharge)}</span>
        </p>
      ) : unavailable ? (
        <p className="text-xs text-gray-600" data-testid="max-charge-unavailable">
          We can't estimate the value right now. You can still list this item; borrowing and renting turn on once it has been valued, and we'll let you know.
        </p>
      ) : (
        <p className="text-xs text-gray-500">Maximum charge if not returned: —</p>
      )}
      {updating && !(maxCharge && maxCharge > 0) && (
        // The first estimate can take about a minute (the AI checks current prices on the web). The rest of the form stays usable.
        <div className="space-y-1" data-testid="max-charge-estimating" aria-live="polite">
          <p className="text-[11px] text-gray-500">{ESTIMATING_LABEL}</p>
          <div role="progressbar" aria-label={ESTIMATING_LABEL} className="h-1 w-full overflow-hidden rounded bg-gray-200">
            <div className="h-full w-1/3 rounded bg-teal-500 animate-pulse" style={{ animation: "estimate-slide 1.4s ease-in-out infinite" }} />
          </div>
          <style>{"@keyframes estimate-slide{0%{margin-left:-35%}100%{margin-left:100%}}"}</style>
        </div>
      )}
      {updating && maxCharge && maxCharge > 0 ? (
        <p className="text-[11px] text-gray-500" data-testid="max-charge-updating" aria-live="polite">Updating estimate…</p>
      ) : null}
      {valuationSource === "fallback" && maxCharge ? (
        <p className="text-[11px] text-amber-700" data-testid="max-charge-low-confidence">{LOW_CONFIDENCE_NOTE}</p>
      ) : null}
      {blockedMessage ? <p className="text-xs text-red-600" data-testid="max-charge-blocked">{blockedMessage}</p> : null}
    </div>
  );
}
