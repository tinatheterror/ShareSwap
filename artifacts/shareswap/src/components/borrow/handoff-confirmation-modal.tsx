import { useState, useRef, useEffect } from "react";
import { holdsEnabled } from "@/lib/holds-flag";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Loader2, KeyRound } from "lucide-react";

interface HandoffConfirmationModalProps {
  isOpen: boolean;
  onClose: () => void;
  requestId: number;
  itemName: string;
  shareCoinAmount: number;
  userRole: "owner" | "borrower";
  deliveryMethod: "in_person" | "courier";
  requestType?: "BORROW" | "RENT" | "GIFT" | "SWAP";
  pinExpiresAt?: string | null;
  pinUsed?: boolean;
  onSuccess: () => void;
}

/** Said above every handoff code step, to whoever shows the code and whoever enters it. */
export const CHECK_ITEM_NOTICE = "Check the item carefully. Once you confirm, you accept it as-is.";

type BorrowerView = "pin" | "wrong_pin" | "expired" | "rate_limited";

/** GET /api/requests/:id/handoff-code-state. Until it loads the screens use the server's defaults (code-only). */
interface HandoffInfo {
  otherName: string;
  locked: boolean;
  lockedUntil: string | null;
  minutesRemaining: number;
  /** Borrows and rentals: the handoff opens 12:00 AM Vancouver time the day before the start. Until then it says "Handoff opens Dec 7." */
  handoffNotYetOpen?: boolean;
  handoffNotOpenMessage?: string | null;
}

export function HandoffConfirmationModal({
  isOpen,
  onClose,
  requestId,
  itemName,
  shareCoinAmount,
  userRole,
  deliveryMethod,
  requestType = "BORROW",
  pinExpiresAt,
  pinUsed,
  onSuccess,
}: HandoffConfirmationModalProps) {
  const isRental = requestType === "RENT";
  const isGift = requestType === "GIFT";
  const isSwap = requestType === "SWAP";
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Borrower state
  const [pinDigits, setPinDigits] = useState(["", "", "", ""]);
  const [view, setView] = useState<BorrowerView>("pin");
  const [attemptsRemaining, setAttemptsRemaining] = useState<number | null>(null);
  const [ownerPin, setOwnerPin] = useState<{ pin: string | null; pinExpiresAt: string | null; pinUsed: boolean; expired: boolean; waitingForDeposit?: boolean; handoffNotYetOpen?: boolean; message?: string } | null>(null);
  const [ownerPinLoading, setOwnerPinLoading] = useState(false);
  const [ownerPinError, setOwnerPinError] = useState<string | null>(null);
  const [info, setInfo] = useState<HandoffInfo | null>(null);
  const [lockMinutes, setLockMinutes] = useState<number | null>(null);
  const ownerName = info?.otherName || "the owner";
  // Not open yet: "Handoff opens Dec 7." replaces the code (owner) and the code entry (borrower). An unpaid deposit keeps its own message.
  const handoffNotOpenText = info?.handoffNotYetOpen ? (info.handoffNotOpenMessage || "Handoff opens soon.") : null;
  const inputRefs = [
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
  ];

  const isPinExpired = pinExpiresAt ? new Date(pinExpiresAt) < new Date() : false;

  useEffect(() => {
    if (isOpen) {
      setPinDigits(["", "", "", ""]);
      setView(isPinExpired ? "expired" : "pin");
      // Auto-focus first digit after a tick
      setTimeout(() => inputRefs[0].current?.focus(), 100);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLockMinutes(null);
    apiRequest("GET", `/api/requests/${requestId}/handoff-code-state`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: HandoffInfo | null) => {
        if (cancelled || !data) return;
        setInfo(data);
        if (data.locked) {
          setLockMinutes(data.minutesRemaining);
          setView("rate_limited");
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, requestId]);

  useEffect(() => {
    if (!isOpen || userRole !== "owner") return;

    let cancelled = false;
    setOwnerPin(null);
    setOwnerPinError(null);
    setOwnerPinLoading(true);

    apiRequest("GET", `/api/requests/${requestId}/handoff-pin`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not load the Pickup PIN");
        if (!cancelled) setOwnerPin(data);
      })
      .catch((error: any) => {
        if (!cancelled) setOwnerPinError(error.message || "Could not load the Pickup PIN");
      })
      .finally(() => {
        if (!cancelled) setOwnerPinLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, requestId, userRole]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/requests"] });
    queryClient.invalidateQueries({ queryKey: ["/api/user"] });
    queryClient.invalidateQueries({ queryKey: ["/api/messages"] });
    queryClient.invalidateQueries({ queryKey: ["/api/inbox"] });
  };

  const verifyPinMutation = useMutation({
    mutationFn: async (pin: string) => {
      const res = await apiRequest("POST", `/api/requests/${requestId}/verify-pin`, { pin });
      const data = await res.json();
      if (!res.ok) throw data;
      return data;
    },
    onSuccess: () => {
      invalidate();
      const desc = isGift ? "Gift successfully received!" : isSwap ? "Swap successfully completed!" : "Borrow period has started.";
      toast({ title: "Confirmed!", description: desc });
      onSuccess();
    },
    onError: (err: any) => {
      if (err.code === "HANDOFF_NOT_OPEN") {
        // The server's answer wins over a screen that loaded before the day changed.
        setInfo((prev) => ({ ...(prev ?? { otherName: "", locked: false, lockedUntil: null, minutesRemaining: 0 }), handoffNotYetOpen: true, handoffNotOpenMessage: err.error ?? null }));
        setPinDigits(["", "", "", ""]);
      } else if (err.rateLimited) {
        setLockMinutes(typeof err.minutesRemaining === "number" ? err.minutesRemaining : null);
        setPinDigits(["", "", "", ""]);
        setView("rate_limited");
      } else if (err.expired) {
        setView("expired");
      } else if (err.incorrect) {
        setView("wrong_pin");
        setAttemptsRemaining(err.attemptsRemaining ?? null);
      } else {
        toast({ title: "Error", description: err.error || "Failed to verify the Pickup PIN", variant: "destructive" });
      }
    },
  });

  const isProcessing = verifyPinMutation.isPending;

  const handleDigitChange = (i: number, val: string) => {
    if (!/^\d?$/.test(val)) return;
    const next = [...pinDigits];
    next[i] = val;
    setPinDigits(next);
    if (val && i < 3) inputRefs[i + 1].current?.focus();
    if (next.every((d) => d !== "")) {
      verifyPinMutation.mutate(next.join(""));
    }
  };

  const handleKeyDown = (i: number, e: React.KeyboardEvent) => {
    if (e.key === "Backspace" && !pinDigits[i] && i > 0) {
      inputRefs[i - 1].current?.focus();
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 4);
    if (text.length === 4) {
      setPinDigits(text.split(""));
      inputRefs[3].current?.focus();
      verifyPinMutation.mutate(text);
    }
  };

  // ----- OWNER VIEW -----
  if (userRole === "owner") {
    return (
      <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-indigo-500" />
              Pickup PIN
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p data-testid="handoff-check-item-notice" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-center text-sm font-medium text-amber-900">{CHECK_ITEM_NOTICE}</p>
            {ownerPinLoading ? (
              <div className="flex items-center justify-center gap-2 py-7 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading Pickup PIN…
              </div>
            ) : ownerPinError ? (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-3 text-sm text-red-700">
                {ownerPinError}
              </div>
            ) : ownerPin?.pin && !ownerPin.pinUsed ? (
              <>
                <div className="rounded-xl border-2 border-indigo-200 bg-indigo-50 px-4 py-5 text-center">
                  <p className="text-xs font-medium uppercase tracking-[0.2em] text-indigo-600">Pickup PIN</p>
                  <p className="mt-1 text-4xl font-bold tracking-[0.45em] text-indigo-900">{ownerPin.pin}</p>
                </div>
                <p className="text-xs text-center text-muted-foreground">
                  You can show this in person or send it in chat once you&apos;ve handed the item over.
                </p>
              </>
            ) : ownerPin?.waitingForDeposit ? (
              <div data-testid="handoff-code-waiting-for-deposit" className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-3 text-sm text-amber-800">
                {ownerPin.message || (holdsEnabled() ? "Waiting for the borrower to place their deposit hold." : "The Pickup PIN will be available once the borrower has paid.")}
              </div>
            ) : ownerPin?.handoffNotYetOpen ? (
              <div data-testid="handoff-not-open" className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-3 text-center text-sm font-medium text-amber-800">
                {ownerPin.message || handoffNotOpenText || "Handoff opens soon."}
              </div>
            ) : ownerPin?.pinUsed ? (
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-3 text-sm text-emerald-700">
                This Pickup PIN has already been used.
              </div>
            ) : ownerPin?.expired ? (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-3 text-sm text-amber-800">
                This Pickup PIN has expired.
              </div>
            ) : (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-3 text-sm text-amber-800">
                No Pickup PIN is available for this request.
              </div>
            )}
          </div>
          <Button variant="outline" onClick={onClose} disabled={isProcessing} className="w-full">Done</Button>
        </DialogContent>
      </Dialog>
    );
  }

  // ----- BORROWER VIEW — PIN-first -----
  const pinValue = pinDigits.join("");

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-500" />
            Ask for the Pickup PIN
          </DialogTitle>
        </DialogHeader>

        <div className="py-2 space-y-4">
          {handoffNotOpenText ? (
            <div data-testid="handoff-not-open" className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-3 text-center text-sm font-medium text-amber-800">
              {handoffNotOpenText}
            </div>
          ) : (
            <p data-testid="handoff-check-item-notice" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-center text-sm font-medium text-amber-900">{CHECK_ITEM_NOTICE}</p>
          )}
          {/* PIN digit boxes: not before the handoff opens */}
          {!handoffNotOpenText && view !== "expired" && view !== "rate_limited" && (
            <div className="flex justify-center gap-3">
              {pinDigits.map((digit, i) => (
                <input
                  key={i}
                  ref={inputRefs[i]}
                  type="text"
                  inputMode="numeric"
                  maxLength={1}
                  value={digit}
                  onChange={(e) => handleDigitChange(i, e.target.value)}
                  onKeyDown={(e) => handleKeyDown(i, e)}
                  onPaste={i === 0 ? handlePaste : undefined}
                  disabled={isProcessing}
                  className={`w-14 h-16 text-center text-2xl font-bold border-2 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-400 transition-colors ${
                    view === "wrong_pin"
                      ? "border-red-400 bg-red-50 text-red-700"
                      : "border-gray-300 bg-white"
                  } disabled:opacity-50`}
                />
              ))}
            </div>
          )}

          {!handoffNotOpenText && view === "pin" && !verifyPinMutation.isPending && (
            <p className="text-xs text-center text-muted-foreground">
              Only enter the Pickup PIN once you have the item.
            </p>
          )}

          {verifyPinMutation.isPending && (
            <div className="flex items-center justify-center gap-2 text-sm text-indigo-600">
              <Loader2 className="h-4 w-4 animate-spin" />
              Checking PIN…
            </div>
          )}

          {view === "wrong_pin" && (
            <div className="text-center space-y-1">
              <p className="text-sm text-red-600 font-medium">That PIN didn't match.</p>
              {attemptsRemaining !== null && attemptsRemaining <= 2 && (
                <p className="text-xs text-red-500">{attemptsRemaining} attempt{attemptsRemaining !== 1 ? "s" : ""} remaining</p>
              )}
              <button
                onClick={() => { setPinDigits(["", "", "", ""]); setView("pin"); setTimeout(() => inputRefs[0].current?.focus(), 50); }}
                className="text-sm text-indigo-600 hover:underline mt-1 block mx-auto"
              >
                Try again
              </button>
            </div>
          )}

          {view === "expired" && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-3 text-center">
              <p className="text-sm font-medium text-amber-800">This Pickup PIN has expired</p>
              <p className="text-xs text-amber-700 mt-0.5">You can cancel this request from the chat.</p>
            </div>
          )}

          {view === "rate_limited" && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-3 text-center">
              <p className="text-sm font-medium text-red-800">
                {lockMinutes !== null
                  ? `Too many tries. Try again in ${lockMinutes} minute${lockMinutes === 1 ? "" : "s"}.`
                  : "Too many tries. Try again later."}
              </p>
            </div>
          )}
        </div>

        <div className="space-y-2 pt-1">
          {view !== "expired" && view !== "rate_limited" && (
            <Button variant="outline" onClick={onClose} disabled={isProcessing} className="w-full">
              Cancel
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
