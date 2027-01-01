import { Info } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { STILL_WORKING_MESSAGE, TRY_AGAIN_LABEL } from "@workspace/api-client-react/valuation-request";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

export const maxChargeInfo = (who: "borrower" | "renter") => `This is the most you can recover from the ${who}.`;

function MaxChargeInfo({ who }: { who: "borrower" | "renter" }) {
  const text = maxChargeInfo(who);
  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" aria-label={text} data-testid="max-charge-info" className="ml-1 inline-flex align-middle text-gray-500 hover:text-gray-700 focus:outline-none">
            <Info className="h-3.5 w-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs">
          <p className="text-xs">{text}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export const ESTIMATING_LABEL = STILL_WORKING_MESSAGE;

export const LOW_CONFIDENCE_NOTE =
  "Low-confidence estimate. Add brand, model, details or clearer photos to improve the estimate.";

/**
 * "Maximum charge if not returned: $X" for the Borrow and Rental cards on the list-an-item form. The number is the server's
 * replacement value (the AI's value, or the fallback) and the owner cannot change it. While it is the fallback a low-confidence note
 * says why. "Still working out the value…" shows while the server is asked, and "Try again" when that failed.
 */
export function MaxChargeNote({
  maxCharge,
  valuationSource,
  updating,
  unavailable,
  failed,
  onRetry,
  blockedMessage,
  who = "borrower",
}: {
  maxCharge: number | null | undefined;
  valuationSource: "ai" | "fallback" | null | undefined;
  updating?: boolean;
  unavailable?: boolean;
  /** Both tries failed: what to say next to "Try again". */
  failed?: string | null;
  onRetry?: () => void;
  blockedMessage?: string | null;
  /** Whose card this is: the tooltip says who the owner recovers the money from. */
  who?: "borrower" | "renter";
}) {
  return (
    <div className="mt-2 pt-2 border-t border-gray-200 space-y-1" data-testid="max-charge-note">
      {maxCharge && maxCharge > 0 ? (
        <p className="text-xs font-medium text-gray-700">
          Maximum charge if not returned:{" "}
          <span className="font-semibold text-gray-900" data-testid="max-charge-value">{formatMoney(maxCharge)}</span>
          <MaxChargeInfo who={who} />
        </p>
      ) : unavailable ? (
        <p className="text-xs text-gray-600" data-testid="max-charge-unavailable">
          We can't estimate the value right now. You can still list this item; borrowing and renting turn on once it has been valued, and we'll let you know.
        </p>
      ) : (
        <p className="text-xs text-gray-500">Maximum charge if not returned: —<MaxChargeInfo who={who} /></p>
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
        <p className="text-[11px] text-gray-500" data-testid="max-charge-updating" aria-live="polite">{STILL_WORKING_MESSAGE}</p>
      ) : null}
      {failed && !updating ? (
        <div className="space-y-1" data-testid="max-charge-failed" aria-live="polite">
          <p className="text-xs text-red-600">{failed}</p>
          <button type="button" data-testid="max-charge-retry" onClick={onRetry} className="text-xs font-semibold text-teal-700 underline">
            {TRY_AGAIN_LABEL}
          </button>
        </div>
      ) : null}
      {valuationSource === "fallback" && maxCharge ? (
        <p className="text-[11px] text-amber-700" data-testid="max-charge-low-confidence">{LOW_CONFIDENCE_NOTE}</p>
      ) : null}
      {blockedMessage ? <p className="text-xs text-red-600" data-testid="max-charge-blocked">{blockedMessage}</p> : null}
    </div>
  );
}
