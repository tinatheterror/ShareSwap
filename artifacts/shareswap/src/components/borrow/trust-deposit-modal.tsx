import { useState } from "react";
import { holdsEnabled } from "@/lib/holds-flag";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { VisuallyHidden } from "@radix-ui/react-visually-hidden";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChargeCardRow } from "@/components/borrow/charge-card-row";
import { apiRequest } from "@/lib/queryClient";
import { Lock, Loader2, MessageCircle, Coins } from "lucide-react";
import { calculateSecurityDeposit } from "@/lib/deposit-calculator";
import { borrowDepositFee, borrowDepositMode, borrowRuleDays, usePricingBands } from "@/lib/pricing-bands";
import { format } from "date-fns";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { getStripePromise } from "@/lib/stripe-client";
import { paymentErrorMessage } from "@/lib/payment-error";
import { CARD_VERIFICATION_MESSAGE, CARD_VERIFICATION_REQUIRED_CODE, HOLD_CONFIRM_LINE, CHARGE_CONFIRM_LINE, DEPOSIT_SUBLINE_HOLD, DEPOSIT_SUBLINE_CHARGE, DEPOSIT_CHARGE_FAILURE_NOTE, NOT_CHARGED_UNLESS_CLAIM, formatMoney } from "@/lib/deposit-copy";

const stripePromise = getStripePromise();

/** The server's consent answer for a refundable charge. processingFee is what the same payment adds to the deposit (0 when waived). */
type DepositConsent = { consentMessage: string; depositAmount: number; consentEndpoint: string; processingFee: number };

function RefundablePaymentAuthentication({ clientSecret, onAuthenticated, onCancel }: { clientSecret: string; onAuthenticated: () => void; onCancel: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const [isProcessing, setIsProcessing] = useState(false);
  const { toast } = useToast();
  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!stripe || !elements) return;
    setIsProcessing(true);
    const { error, paymentIntent } = await stripe.confirmPayment({ elements, redirect: "if_required" });
    if (error || !paymentIntent || paymentIntent.status !== "succeeded") {
      toast({ title: "Authentication required", description: paymentErrorMessage(error ?? { requiresAction: true }), variant: "destructive" });
      setIsProcessing(false);
      return;
    }
    onAuthenticated();
  };
  return <form onSubmit={confirm} className="space-y-4" data-testid="form-refundable-payment-authentication">
    <PaymentElement />
    <div className="flex gap-2">
      <Button type="button" variant="outline" className="flex-1" onClick={onCancel} disabled={isProcessing} data-testid="button-cancel-refundable-authentication">Cancel</Button>
      <Button type="submit" className="flex-1 bg-teal-600 hover:bg-teal-700" disabled={!stripe || isProcessing} data-testid="button-authenticate-refundable-payment">
        {isProcessing ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Confirming…</> : "Confirm refundable payment"}
      </Button>
    </div>
  </form>;
}

function parseLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split("T")[0].split("-").map(Number);
  return new Date(y, m - 1, d);
}

interface TrustDepositModalProps {
  isOpen: boolean;
  onClose: () => void;
  requestType?: string;
  request: {
    id: number;
    itemId: number;
    deliveryMethod: string;
    depositMethod: string;
    startDate?: string | null;
    endDate?: string | null;
    /** An in-app borrow with no recorded maximum charge (switched from in-person by a counter-offer): the borrower must acknowledge it before paying. */
    maxChargeAckNeeded?: boolean;
  };
  item: {
    name: string;
    tier: number;
    originalValue?: string;
    replacementValue?: number | string | null;
    shareCoinPrice: string;
    photos: string[];
  };
  ownerId: number;
  trustScore: number;
  onSuccess: (nextStep: string) => void;
}

export function TrustDepositModal({
  isOpen,
  onClose,
  requestType,
  request,
  item,
  ownerId,
  trustScore,
  onSuccess,
}: TrustDepositModalProps) {
  const isRental = requestType === "RENT";
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [isProcessing, setIsProcessing] = useState(false);
  const [succeeded, setSucceeded] = useState(false);
  const [successData, setSuccessData] = useState<{ nextStep: string } | null>(null);
  const [consent, setConsent] = useState<DepositConsent | null>(null);
  const [authenticationClientSecret, setAuthenticationClientSecret] = useState<string | null>(null);
  // The bank wants extra verification (3D Secure) for this card, which a deposit hold can't show: say so, with a way to change the card.
  const [cardVerificationNeeded, setCardVerificationNeeded] = useState(false);
  // A declined card on a charged deposit: the reason, then that nothing was charged. (With holds on, the toast still carries it.)
  const [declineError, setDeclineError] = useState<string | null>(null);
  const [maxChargeAcknowledged, setMaxChargeAcknowledged] = useState(false);
  const needsMaxChargeAck = !isRental && !!request.maxChargeAckNeeded;
  // Sent with each payment call while the server has no maximum charge on this borrow; it records it then.
  const ackBody = needsMaxChargeAck ? { replacementValueAcknowledged: true } : {};

  const bands = usePricingBands();
  // The item's replacement value sets the deposit (its deposit band's share, less the trust discount), not its price range or ShareCoin tier.
  const depositCalc = calculateSecurityDeposit(Number((item as any).replacementValue), trustScore, bands);
  const depositReady = depositCalc !== null;

  const _rawSCPrice = parseFloat(item.shareCoinPrice || "0") || 5;
  const shareCoinAmount = (() => {
    if (!request.startDate || !request.endDate) return _rawSCPrice;
    const start = parseLocalDate(request.startDate);
    const end = parseLocalDate(request.endDate);
    const borrowDays = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86_400_000));
    return Math.max(1, Math.ceil((_rawSCPrice / 7) * borrowDays));
  })();

  const depositAmount = depositCalc?.finalDeposit ?? 0;
  // A borrow of 4 days or more (the accepted dates) takes its deposit as a refundable charge, not a hold: say so before the borrower taps.
  const isCharge = !isRental && borrowDepositMode(bands, borrowRuleDays(request.startDate, request.endDate)) === "refundable_charge";
  // The one button carries the fee with the deposit: "Authorize $50 Deposit Hold", or for a charge "Pay $1.50 fee + Place $50 deposit" A hold has no fee; a charge always does.
  const processingFee = isCharge ? borrowDepositFee(bands, depositAmount, borrowRuleDays(request.startDate, request.endDate)) : null;
  const buttonLabel = !isCharge
    ? `Authorize ${formatMoney(depositAmount)} Deposit Hold`
    : processingFee ? `Pay ${formatMoney(processingFee)} fee + Place ${formatMoney(depositAmount)} deposit` : `Place ${formatMoney(depositAmount)} deposit`;

  const payDepositMutation = useMutation({
    mutationFn: async () => {
      setIsProcessing(true);
      setCardVerificationNeeded(false);
      setDeclineError(null);
      // Establish the deposit mode first. A 409 requires visible consent before
      // any fee endpoint is called.
      const holdRes = await apiRequest("POST", "/api/stripe/create-deposit-hold", {
        requestId: request.id,
        ...ackBody,
      });
      const holdData = await holdRes.json();
      if (!holdData.paymentIntentId) throw new Error(holdData.error || (holdsEnabled() ? "Failed to create deposit hold" : "We couldn’t complete this payment. Please try again."));
      // A held deposit (3 days or less) has no processing fee. A refundable charge (4 days or more) carries its fee in the same payment, shown at
      // the consent step; the fee is the server's and is never sent from here.
      const response = await apiRequest(
        "POST",
        `/api/requests/${request.id}/pay-deposit`,
        {
          depositAmount,
          baseDepositAmount: depositCalc?.baseDeposit,
          discountPercentage: depositCalc?.discountPercentage,
          trustScore,
          paymentIntentId: holdData.paymentIntentId,
          shareCoinAmount,
          ...ackBody,
        },
      );
      return response.json();
    },
    onSuccess: (data) => {
      setIsProcessing(false);
      queryClient.invalidateQueries({ queryKey: ["/api/requests"] });
      setSuccessData({ nextStep: data.nextStep });
      setSucceeded(true);
    },
    onError: (error: any) => {
      setIsProcessing(false);
      if (error?.code === CARD_VERIFICATION_REQUIRED_CODE) {
        setCardVerificationNeeded(true);
        return;
      }
      if (error?.status === 409 && error?.consentRequired && error?.consentEndpoint) {
        const next = { consentMessage: error.consentMessage, depositAmount: Number(error.depositAmount), consentEndpoint: error.consentEndpoint, processingFee: Number(error.processingFee ?? 0) };
        setConsent(next);
        // A borrow of 4 days or more: its sheet already showed the charge and its consent wording: tapping the button pays, with no second sheet. If the sheet
        // showed a hold and the card's window was too short for it, the charge is news and gets its own confirmation below.
        if (isCharge) confirmRefundableMutation.mutate(next.consentEndpoint);
        return;
      }
      if (isCharge) {
        setDeclineError(paymentErrorMessage(error));
        return;
      }
      toast({
        title: "Payment failed",
        description: paymentErrorMessage(error),
        variant: "destructive",
      });
    },
  });

  const confirmRefundableMutation = useMutation({
    mutationFn: async (endpoint: string) => {
      setIsProcessing(true);
      setCardVerificationNeeded(false);
      setDeclineError(null);
      return (await apiRequest("POST", endpoint, { ...ackBody })).json();
    },
    onSuccess: (data) => {
      setIsProcessing(false);
      queryClient.invalidateQueries({ queryKey: ["/api/requests"] });
      setSuccessData({ nextStep: data.nextStep || "await_handoff" });
      setSucceeded(true);
    },
    onError: (error: any) => {
      setIsProcessing(false);
      if (error?.status === 402 && error?.requiresAction && error?.clientSecret) {
        setAuthenticationClientSecret(error.clientSecret);
        return;
      }
      if (error?.code === CARD_VERIFICATION_REQUIRED_CODE || error?.code === "authentication_required") {
        // The bank wants the cardholder, which an off-session charge cannot show: the borrower is sent to card settings to use another card.
        setCardVerificationNeeded(true);
        return;
      }
      if (isCharge) {
        setDeclineError(paymentErrorMessage(error));
        return;
      }
      toast({ title: "Refundable payment failed", description: paymentErrorMessage(error), variant: "destructive" });
    },
  });

  const handleMessageLender = () => {
    onClose();
    window.dispatchEvent(
      new CustomEvent("open-chat-request", {
        detail: { requestId: request.id },
      })
    );
  };

  const handleViewRequest = () => {
    if (successData) onSuccess(successData.nextStep);
    else onClose();
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && !succeeded && onClose()}>
      <DialogContent className="sm:max-w-xs p-0 rounded-2xl overflow-hidden">
        <VisuallyHidden>
          <DialogTitle>{succeeded ? (consent ? "Refundable deposit charged" : "Temporary hold placed") : isRental ? "Confirm your rental" : "Confirm your borrow"}</DialogTitle>
        </VisuallyHidden>

        {succeeded ? (
          /* ── Success screen ── */
          <div className="flex flex-col px-7 pt-8 pb-7 text-center">
            <p className="text-3xl mb-2">✅</p>
            <p className="text-lg font-bold text-gray-900 mb-1" data-testid="text-deposit-success">{isRental ? "Rental confirmed" : "Borrow confirmed"}</p>
            <p className="text-sm text-gray-400 mb-6">{isRental ? "Your rental is confirmed for" : "Your borrow is confirmed for"}</p>

            <p className={`text-base font-semibold text-gray-900 ${request.startDate && request.endDate ? "mb-1" : "mb-6"}`}>{item.name}</p>
            {request.startDate && request.endDate && (
              <p className="text-xs italic text-teal-500 mb-6">
                {format(parseLocalDate(request.startDate), "MMM d")} – {format(parseLocalDate(request.endDate), "MMM d")}
              </p>
            )}

            <div className="bg-gray-50 rounded-xl p-4 text-left mb-6 space-y-1.5" data-testid="breakdown-deposit-success">
              {consent && consent.processingFee > 0 && (
                <div className="flex justify-between text-sm text-gray-500" data-testid="row-processing-fee-charged">
                  <span>Processing fee</span>
                  <span className="font-medium text-gray-800">${consent.processingFee.toFixed(2)} <span className="text-xs font-normal text-green-600">charged</span></span>
                </div>
              )}
              <div className="flex justify-between text-sm text-gray-500">
                <span>{isRental ? "Security deposit" : "Trust deposit"}<span className="block text-xs text-blue-500" data-testid="text-deposit-success-subline">{consent ? DEPOSIT_SUBLINE_CHARGE : DEPOSIT_SUBLINE_HOLD}</span></span>
                <span className="font-medium text-gray-800">${depositAmount.toFixed(2)} </span>
              </div>
              <p className="text-xs text-gray-400 italic pt-1 border-t border-gray-200" data-testid="text-deposit-success-explainer">{consent ? CHARGE_CONFIRM_LINE : HOLD_CONFIRM_LINE}</p>
            </div>

            <div className="text-left mb-6">
              <p className="text-xs font-semibold uppercase tracking-widest text-teal-500 mb-2">
                Next step
              </p>
              <p className="text-sm text-gray-700 mb-1">Coordinate pickup with the owner</p>
              {!isRental && (
                <p className="text-xs text-gray-400">
                  {Math.round(shareCoinAmount)} ShareCoins will be charged at handoff
                </p>
              )}
            </div>

            <Button
              onClick={handleMessageLender}
              data-testid="button-message-owner"
              className="w-full h-12 bg-teal-600 hover:bg-teal-700 text-white text-base font-medium rounded-xl mb-3"
            >
              <MessageCircle className="h-4 w-4 mr-2" />
              Message owner
            </Button>
            <button
              onClick={handleViewRequest}
              data-testid="button-view-request"
              className="text-sm text-gray-400 hover:text-gray-600 transition-colors"
            >
              View request
            </button>
          </div>
        ) : consent && authenticationClientSecret ? (
          /* ── Card authentication: only when the bank asks for it ── */
          <div className="flex flex-col px-7 pt-8 pb-7" data-testid="screen-card-verification">
            <div className="text-center mb-6">
              <p className="text-lg font-bold text-gray-900">Verify your card</p>
            </div>
            <Elements stripe={stripePromise} options={{ clientSecret: authenticationClientSecret }}>
              <RefundablePaymentAuthentication clientSecret={authenticationClientSecret} onAuthenticated={() => confirmRefundableMutation.mutate(consent.consentEndpoint)} onCancel={onClose} />
            </Elements>
          </div>
        ) : consent && !isCharge && holdsEnabled() ? (
          /* ── Fallback consent: the sheet showed a hold, but the card's authorization window was too short for it ── */
          <div className="flex flex-col px-7 pt-8 pb-7" data-testid="screen-refundable-deposit-consent">
            <div className="text-center mb-6">
              <p className="text-lg font-bold text-gray-900">Your card can’t hold this deposit</p>
            </div>
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900 mb-4" data-testid="text-refundable-consent-message">{consent.consentMessage}</div>
            <div className="bg-gray-50 rounded-xl p-4 mb-4 flex justify-between text-sm">
              <span className="text-gray-600">Trust deposit</span><span className="font-semibold">${consent.depositAmount.toFixed(2)}</span>
            </div>
            {consent.processingFee > 0 && (
              <div className="bg-gray-50 rounded-xl p-4 mb-4 space-y-2 text-sm" data-testid="breakdown-refundable-fee">
                <div className="flex justify-between"><span className="text-gray-600">Processing fee</span><span className="font-semibold" data-testid="text-refundable-processing-fee">${consent.processingFee.toFixed(2)}</span></div>
                <div className="flex justify-between border-t border-gray-200 pt-2"><span className="text-gray-800 font-medium">Charged now</span><span className="font-semibold" data-testid="text-refundable-total">${(consent.depositAmount + consent.processingFee).toFixed(2)}</span></div>
              </div>
            )}
            <Button onClick={() => confirmRefundableMutation.mutate(consent.consentEndpoint)} disabled={isProcessing} className="w-full h-12 bg-teal-600 hover:bg-teal-700 rounded-xl" data-testid="button-confirm-refundable-payment">
              {isProcessing ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Processing…</> : `Pay $${(consent.depositAmount + consent.processingFee).toFixed(2)}`}
            </Button>
            <Button variant="ghost" onClick={onClose} disabled={isProcessing} className="mt-2" data-testid="button-cancel-refundable-payment">Cancel</Button>
          </div>
        ) : (
          /* ── Payment screen ── */
          <div className="flex flex-col px-7 pt-8 pb-7">
            <div className="text-center mb-6">
              <p className="text-xs font-semibold uppercase tracking-widest text-teal-500 mb-1">
                {isRental ? "Confirm your rental" : "Confirm your borrow"}
              </p>
              <p className="text-lg font-bold text-gray-900">{item.name}</p>
            </div>

            {/* Breakdown */}
            <div className="bg-gray-50 rounded-xl p-3 mb-4 space-y-2 text-sm">
              <div className="flex justify-between items-start">
                <div>
                  <p className="text-gray-700 font-medium">{isRental ? "Security deposit" : "Trust deposit"}</p>
                  <p className="text-xs text-blue-500" data-testid="text-deposit-subline">{isCharge ? DEPOSIT_SUBLINE_CHARGE : DEPOSIT_SUBLINE_HOLD}</p>
                </div>
                <span className="font-semibold text-gray-900">{depositReady ? `$${depositAmount.toFixed(2)}` : "—"}</span>
              </div>
              {processingFee ? (
                <div className="flex justify-between items-start" data-testid="row-deposit-processing-fee">
                  <p className="text-gray-700 font-medium">Processing fee</p>
                  <span className="font-semibold text-gray-900" data-testid="text-deposit-processing-fee">${processingFee.toFixed(2)}</span>
                </div>
              ) : null}
            </div>

            {needsMaxChargeAck && Number((item as any).replacementValue) > 0 && (
              <div className="bg-white border border-gray-200 rounded-lg p-2 mb-3 space-y-1.5 text-left" data-testid="box-max-charge-confirm">
                <p className="text-sm font-medium text-gray-700">Maximum Charge if Item Is Not Returned: {formatMoney(Number((item as any).replacementValue))}</p>
                <p className="text-xs text-gray-600">Only charged if the item is not returned and a claim is approved. Your deposit is applied first, and the total never goes above this amount.</p>
                <label className="flex items-start gap-2 text-xs text-gray-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={maxChargeAcknowledged}
                    onChange={(e) => setMaxChargeAcknowledged(e.target.checked)}
                    className="h-3.5 w-3.5 mt-0.5 accent-teal-600"
                    data-testid="checkbox-max-charge-confirm"
                  />
                  <span>I understand I may be charged up to {formatMoney(Number((item as any).replacementValue))} if I don't return the item.</span>
                </label>
              </div>
            )}

            {!needsMaxChargeAck && Number((item as any).replacementValue) > 0 && (
              <p className="text-center text-xs text-gray-600 mb-2" data-testid="text-max-charge">
                Maximum charge if not returned: <span className="font-semibold">{formatMoney(Number((item as any).replacementValue))}</span>
              </p>
            )}

            <div className="text-center text-xs text-blue-600 bg-blue-50 rounded-lg px-3 py-2 mb-3 space-y-1" data-testid="text-deposit-hold-explainer">
              {isCharge
                ? <p data-testid="text-refundable-consent">{CHARGE_CONFIRM_LINE} <a href="/faq#processing-fee" target="_blank" rel="noopener noreferrer" className="underline" data-testid="link-hold-learn-more">Learn more</a></p>
                : <p data-testid="text-hold-confirm-line">{HOLD_CONFIRM_LINE} <a href="/faq#deposits-coverage" target="_blank" rel="noopener noreferrer" className="underline" data-testid="link-hold-learn-more">Learn more</a></p>}
            </div>

            {!isRental && (
              <p className="text-center text-xs text-gray-400 mb-4 flex items-center justify-center gap-1">
                <Coins className="h-3 w-3 flex-shrink-0 text-yellow-500" />
                {Math.round(shareCoinAmount)} ShareCoins charged at pickup
              </p>
            )}

            {cardVerificationNeeded && (
              <div className="text-center text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-3" data-testid="text-card-verification-needed" role="alert">
                <p>{CARD_VERIFICATION_MESSAGE}</p>
                <p data-testid="text-card-verification-note">{DEPOSIT_CHARGE_FAILURE_NOTE}</p>
                {/* A charged sheet switches cards with the card row's Change; the hold sheet has no card row. */}
                {!isCharge && <a href="/settings" className="underline font-medium" data-testid="link-card-settings">Go to card settings</a>}
              </div>
            )}

            {declineError && (
              <div className="text-center text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-3" data-testid="text-deposit-decline-error" role="alert">
                <p>{declineError}</p>
                <p data-testid="text-deposit-decline-note">{DEPOSIT_CHARGE_FAILURE_NOTE}</p>
              </div>
            )}

            {isCharge && <ChargeCardRow requestId={request.id} sheet={isRental ? "rental" : "borrow"} onClose={onClose} disabled={isProcessing} />}

            <Button
              onClick={() => payDepositMutation.mutate()}
              disabled={isProcessing || !depositReady || (needsMaxChargeAck && !maxChargeAcknowledged)}
              data-testid="button-authorize-deposit"
              className="w-full h-12 bg-teal-600 hover:bg-teal-700 text-white text-base font-medium rounded-xl mb-2"
            >
              {isProcessing ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Processing…
                </>
              ) : (
                buttonLabel
              )}
            </Button>

            <p className="text-center text-xs text-gray-300 flex items-start justify-center gap-1 mb-2">
              <Lock className="h-3 w-3 flex-shrink-0 mt-px" />
              {isCharge ? "You'll confirm the charge on the next step." : NOT_CHARGED_UNLESS_CLAIM}
            </p>

            <Button
              variant="ghost"
              onClick={onClose}
              disabled={isProcessing}
              data-testid="button-cancel-deposit"
              className="w-full text-sm text-gray-400 hover:text-gray-600"
            >
              Cancel
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
