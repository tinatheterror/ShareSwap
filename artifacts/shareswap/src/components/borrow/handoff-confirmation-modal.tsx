import { useState, useRef, useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Loader2, CheckCircle2, AlertTriangle, KeyRound } from "lucide-react";

interface HandoffConfirmationModalProps {
  isOpen: boolean;
  onClose: () => void;
  requestId: number;
  itemName: string;
  shareCoinAmount: number;
  userRole: "owner" | "borrower";
  deliveryMethod: "in_person" | "courier";
  otherPartyConfirmed?: boolean;
  requestType?: "BORROW" | "RENT" | "GIFT" | "SWAP";
  pinExpiresAt?: string | null;
  pinUsed?: boolean;
  onSuccess: () => void;
  /**
   * "Report a problem" (not for gifts). The chat closes this dialog and opens the report form once the close has finished, so no
   * dialog opens while another is closing. Without it (or with the report switch off) the old "not received" confirmation shows.
   */
  onReportProblem?: () => void;
}

type BorrowerView = "pin" | "manual" | "wrong_pin" | "expired" | "rate_limited";

/** GET /api/requests/:id/handoff-code-state. Until it loads the screens use the server's defaults (code-only). */
interface HandoffInfo {
  hideManualConfirm: boolean;
  reportProblem: boolean;
  autoConfirm: boolean;
  otherName: string;
  locked: boolean;
  lockedUntil: string | null;
  minutesRemaining: number;
}

export function HandoffConfirmationModal({
  isOpen,
  onClose,
  requestId,
  itemName,
  shareCoinAmount,
  userRole,
  deliveryMethod,
  otherPartyConfirmed = false,
  requestType = "BORROW",
  pinExpiresAt,
  pinUsed,
  onSuccess,
  onReportProblem,
}: HandoffConfirmationModalProps) {
  const isRental = requestType === "RENT";
  const isGift = requestType === "GIFT";
  const isSwap = requestType === "SWAP";
  const otherParty = isRental ? "renter" : isGift ? "receiver" : isSwap ? "partner" : "borrower";
  const OtherParty = otherParty.charAt(0).toUpperCase() + otherParty.slice(1);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Borrower state
  const [pinDigits, setPinDigits] = useState(["", "", "", ""]);
  const [view, setView] = useState<BorrowerView>("pin");
  const [attemptsRemaining, setAttemptsRemaining] = useState<number | null>(null);
  const [showDenyView, setShowDenyView] = useState(false);
  const [ownerPin, setOwnerPin] = useState<{ pin: string | null; pinExpiresAt: string | null; pinUsed: boolean; expired: boolean } | null>(null);
  const [ownerPinLoading, setOwnerPinLoading] = useState(false);
  const [ownerPinError, setOwnerPinError] = useState<string | null>(null);
  const [info, setInfo] = useState<HandoffInfo | null>(null);
  const [lockMinutes, setLockMinutes] = useState<number | null>(null);
  const hideManualConfirm = info?.hideManualConfirm ?? true;
  const canReport = info?.reportProblem ?? true;
  // A gift has no dispute flow: problems with a gift go through Report user / block in the chat's menu.
  const showReportLink = !isGift;
  const openReport = () => {
    if (canReport && onReportProblem) onReportProblem();
    else setShowDenyView(true);
  };
  const autoConfirm = info?.autoConfirm ?? false;
  const ownerName = info?.otherName || "the owner";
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
      setShowDenyView(false);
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
        if (!res.ok) throw new Error(data.error || "Could not load the handoff code");
        if (!cancelled) setOwnerPin(data);
      })
      .catch((error: any) => {
        if (!cancelled) setOwnerPinError(error.message || "Could not load the handoff code");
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
      if (err.rateLimited) {
        setLockMinutes(typeof err.minutesRemaining === "number" ? err.minutesRemaining : null);
        setPinDigits(["", "", "", ""]);
        setView("rate_limited");
      } else if (err.expired) {
        setView("expired");
      } else if (err.incorrect) {
        setView("wrong_pin");
        setAttemptsRemaining(err.attemptsRemaining ?? null);
      } else {
        toast({ title: "Error", description: err.error || "Failed to verify PIN", variant: "destructive" });
      }
    },
  });

  const confirmHandoffMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/requests/${requestId}/handoff`, { confirmedBy: userRole });
      return res.json();
    },
    onSuccess: (data) => {
      invalidate();
      if (data.disputeTriggered) {
        toast({ title: "Dispute opened", description: "We've paused this transaction while we review.", variant: "destructive" });
      } else if (data.bothConfirmed) {
        toast({ title: "Handoff complete", description: "Borrow period has started." });
      }
      onSuccess();
    },
    onError: (error: any) => {
      toast({ title: "Handoff failed", description: error.message || "Failed to confirm handoff", variant: "destructive" });
    },
  });

  const denyHandoffMutation = useMutation({
    // Only the old "not received" confirmation reaches this (the report switch is off). "Report a problem" opens the report form
    // through onReportProblem and creates nothing until it is submitted.
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/requests/${requestId}/deny-handoff`, {});
      return res.json();
    },
    onSuccess: (data) => {
      invalidate();
      if (data.disputeTriggered) {
        toast({ title: "Dispute opened", description: "We've paused this transaction while both sides are reviewed.", variant: "destructive" });
      } else {
        toast({ title: "Reported", description: "The other party has 24 hours to respond, then this will be flagged for review." });
      }
      onSuccess();
    },
    onError: (error: any) => {
      toast({ title: "Error", description: error.message || "Failed to report issue", variant: "destructive" });
    },
  });

  const isProcessing = verifyPinMutation.isPending || confirmHandoffMutation.isPending || denyHandoffMutation.isPending;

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
    if (showDenyView) {
      return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-red-500" />
                Item not handed off?
              </DialogTitle>
              <DialogDescription>
                {canReport || otherPartyConfirmed
                  ? `Reporting this will open a dispute.`
                  : `The ${otherParty} will have 24 hours to respond.`}
              </DialogDescription>
            </DialogHeader>
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2.5 text-sm text-red-800">
              {canReport || otherPartyConfirmed
                ? "⚠️ This will open a dispute. Both parties must submit proof within 24 hours."
                : `We'll notify the ${otherParty} and wait for their response.`}
            </div>
            <div className="flex gap-3 pt-1">
              <Button variant="outline" onClick={() => setShowDenyView(false)} disabled={isProcessing} className="flex-1">Go back</Button>
              <Button onClick={() => denyHandoffMutation.mutate()} disabled={isProcessing} variant="destructive" className="flex-1">
                {isProcessing ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Reporting...</> : "Report a problem"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      );
    }

    return (
      <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-indigo-500" />
              Handoff code
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {ownerPinLoading ? (
              <div className="flex items-center justify-center gap-2 py-7 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading code…
              </div>
            ) : ownerPinError ? (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-3 text-sm text-red-700">
                {ownerPinError}
              </div>
            ) : ownerPin?.pin ? (
              <>
                <div className="rounded-xl border-2 border-indigo-200 bg-indigo-50 px-4 py-5 text-center">
                  <p className="text-xs font-medium uppercase tracking-[0.2em] text-indigo-600">Handoff code</p>
                  <p className="mt-1 text-4xl font-bold tracking-[0.45em] text-indigo-900">{ownerPin.pin}</p>
                </div>
                <p className="text-xs text-center text-muted-foreground">
                  You can show this in person or send it in chat once you&apos;ve handed the item over.
                </p>
              </>
            ) : ownerPin?.pinUsed ? (
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-3 text-sm text-emerald-700">
                This handoff code has already been used.
              </div>
            ) : ownerPin?.expired ? (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-3 text-sm text-amber-800">
                This handoff code has expired.
              </div>
            ) : (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-3 text-sm text-amber-800">
                No handoff code is available for this request.
              </div>
            )}
          </div>
          <Button variant="outline" onClick={onClose} disabled={isProcessing} className="w-full">Done</Button>
          {showReportLink && (
            <button onClick={openReport} className="text-xs text-red-500 hover:text-red-600 text-center w-full mt-1 underline-offset-2 hover:underline">
              {canReport ? "Report a problem" : "Item was not handed off?"}
            </button>
          )}
          {autoConfirm && (
            <p className="text-xs text-muted-foreground text-center -mt-1">
              If only one person confirms, we'll complete this automatically in 24 hours.
            </p>
          )}
        </DialogContent>
      </Dialog>
    );
  }

  // ----- BORROWER VIEW — PIN-first -----
  const pinValue = pinDigits.join("");

  if (showDenyView) {
    return (
      <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-500" />
              Item not received?
            </DialogTitle>
            <DialogDescription>
              {canReport || otherPartyConfirmed
                ? "Reporting this will open a dispute."
                : "The owner will have 24 hours to respond."}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2.5 text-sm text-red-800">
            {canReport || otherPartyConfirmed
              ? "⚠️ This will open a dispute. Both parties must submit proof within 24 hours."
              : "We'll notify the owner and wait for their response before taking action."}
          </div>
          <div className="flex gap-3 pt-1">
            <Button variant="outline" onClick={() => setShowDenyView(false)} disabled={isProcessing} className="flex-1">Go back</Button>
            <Button onClick={() => denyHandoffMutation.mutate()} disabled={isProcessing} variant="destructive" className="flex-1">
              {isProcessing ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Reporting...</> : "Report a problem"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  if (view === "manual" && !hideManualConfirm) {
    return (
      <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{deliveryMethod === "courier" ? "Confirm Item Received" : "Confirm Item Received"}</DialogTitle>
            <DialogDescription>Confirm you've received {itemName}.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {otherPartyConfirmed && (
              <div className="flex items-start gap-2 text-sm text-green-700">
                <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
                <span>Owner has already confirmed. Your confirmation will complete the handoff.</span>
              </div>
            )}
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2.5">
              <span className="text-amber-500 text-base leading-snug">⚠</span>
              <p className="text-sm text-amber-800">Only confirm once you've physically received the item.</p>
            </div>
          </div>
          <div className="flex gap-3">
            <Button variant="outline" onClick={() => setView("pin")} disabled={isProcessing} className="flex-1">Back</Button>
            <Button onClick={() => confirmHandoffMutation.mutate()} disabled={isProcessing} className="flex-1 bg-teal-600 hover:bg-teal-700">
              {isProcessing ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Confirming...</> : "Confirm received"}
            </Button>
          </div>
          {showReportLink && (
            <button onClick={openReport} className="text-xs text-red-500 hover:text-red-600 text-center w-full mt-1 underline-offset-2 hover:underline">
              Item was not received?
            </button>
          )}
          {autoConfirm && (
            <p className="text-xs text-muted-foreground text-center -mt-1">
              If only one person confirms, we'll complete this automatically in 24 hours.
            </p>
          )}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-500" />
            Ask {ownerName} for the handoff code
          </DialogTitle>
        </DialogHeader>

        <div className="py-2 space-y-4">
          {/* PIN digit boxes */}
          {view !== "expired" && view !== "rate_limited" && (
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

          {view === "pin" && !verifyPinMutation.isPending && (
            <p className="text-xs text-center text-muted-foreground">
              Only enter the code once you have the item.
            </p>
          )}

          {verifyPinMutation.isPending && (
            <div className="flex items-center justify-center gap-2 text-sm text-indigo-600">
              <Loader2 className="h-4 w-4 animate-spin" />
              Checking code…
            </div>
          )}

          {view === "wrong_pin" && (
            <div className="text-center space-y-1">
              <p className="text-sm text-red-600 font-medium">That code didn't match.</p>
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
              <p className="text-sm font-medium text-amber-800">This code has expired</p>
              <p className="text-xs text-amber-700 mt-0.5">{hideManualConfirm ? "Report a problem below if the item was not handed over." : "Ask the owner to confirm manually, or confirm below."}</p>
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
          {!hideManualConfirm && (
            <button
              onClick={() => setView("manual")}
              className="text-xs text-muted-foreground hover:text-indigo-600 text-center w-full py-0.5 transition-colors"
            >
              Didn't get a code? Confirm without code →
            </button>
          )}
          {showReportLink && (
            <button
              onClick={openReport}
              className="text-xs text-red-500 hover:text-red-600 text-center w-full py-0.5 transition-colors"
            >
              {canReport ? "Report a problem" : "Item was not received?"}
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
