import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/queryClient";
import { BORROWER_RETURN_PIN_TEXT, returnPinSupportMailto, type ReturnPinState } from "@/lib/return-pin";

/** The borrower types the Return PIN to hand the item back. Never shows, stores or logs any PIN but the digits being typed. */
export function ReturnPinEntry({ requestId, state, onReturned }: {
  requestId: number;
  state: ReturnPinState;
  onReturned: (result: { inPerson: boolean; reportBy: string | null; message?: string }) => void;
}) {
  const [digits, setDigits] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supportLocked, setSupportLocked] = useState(state.supportLocked);
  const [lockMinutes, setLockMinutes] = useState(state.locked ? state.minutesRemaining : 0);
  const inputRef = useRef<HTMLInputElement>(null);
  const supportEmail = state.supportEmail;

  const submit = async () => {
    if (digits.length !== 4 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await apiRequest("POST", `/api/requests/${requestId}/return-pin/verify`, { pin: digits });
      const body = await response.json();
      setDigits("");
      onReturned({ inPerson: !!body.inPerson, reportBy: body.reportBy ?? null, message: body.message });
    } catch (e: any) {
      if (e?.status === 423 || e?.supportLocked) {
        setSupportLocked(true);
        setDigits("");
      } else if (e?.status === 429 || e?.rateLimited) {
        setLockMinutes(Number(e.minutesRemaining) || 15);
        setDigits("");
      } else if (e?.status === 400 && e?.incorrect) {
        setDigits("");
        setError(`That PIN didn't match. ${e.attemptsRemaining} ${Number(e.attemptsRemaining) === 1 ? "try" : "tries"} left before it locks.`);
      } else if (typeof e?.status !== "number") {
        // No answer from the server: keep the digits so the borrower can just try again.
        setError("No connection. Try again.");
      } else {
        setError(e?.error || e?.message || "Could not use the Return PIN.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="return-pin-entry">
      <p className="text-sm text-gray-700">{BORROWER_RETURN_PIN_TEXT}</p>
      {supportLocked ? (
        <div role="alert" data-testid="return-pin-support-locked" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Too many wrong tries. Please contact support to finish this return:{" "}
          <a className="underline font-medium" href={returnPinSupportMailto(requestId, supportEmail)}>{supportEmail}</a>
        </div>
      ) : lockMinutes > 0 ? (
        <div role="alert" data-testid="return-pin-locked" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Too many tries. Try again in {lockMinutes} minute{lockMinutes === 1 ? "" : "s"}.
        </div>
      ) : (
        <>
          <Input
            ref={inputRef}
            data-testid="input-return-pin"
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            aria-label="Return PIN"
            placeholder="4-digit PIN"
            className="text-center text-2xl tracking-[0.5em]"
            value={digits}
            onChange={(e) => setDigits(e.target.value.replace(/\D/g, "").slice(0, 4))}
            onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
          />
          {error && <p role="alert" data-testid="return-pin-error" className="text-sm text-red-600 font-medium">{error}</p>}
          <Button className="w-full bg-blue-600 hover:bg-blue-700" disabled={digits.length !== 4 || busy} onClick={() => void submit()} data-testid="button-submit-return-pin">
            {busy && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Return Item
          </Button>
        </>
      )}
      <a data-testid="link-cant-get-return-pin" className="block text-center text-sm text-blue-700 underline" href={returnPinSupportMailto(requestId, supportEmail)}>
        Can't get the PIN?
      </a>
    </div>
  );
}
