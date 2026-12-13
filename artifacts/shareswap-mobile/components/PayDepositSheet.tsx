/**
 * PayDepositSheet
 *
 * Bottom-sheet modal for the BORROW + in_app deposit flow on native.
 * Mirrors the web TrustDepositModal: charge platform fee → place temporary deposit
 * hold (off-session using saved card) → record in DB.
 *
 * No Stripe SDK needed — all payment operations are off-session and
 * handled server-side using the user's saved card.
 */

import React, { useState, useCallback } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Shield, Lock, Coins, CheckCircle } from "lucide-react-native";
import { useColors } from "@/hooks/useColors";
import { apiPost } from "@/lib/api";
import { calculateSecurityDeposit } from "@/lib/deposit-calculator";
import { usePricingBands, borrowDepositFee, borrowDepositMode, borrowRuleDays } from "@/lib/pricing-bands";
import { paymentErrorMessage } from "@/lib/payment-error";
import { CARD_VERIFICATION_MESSAGE, CARD_VERIFICATION_REQUIRED_CODE, HOLD_CONFIRM_LINE, depositFailureNote, CHARGE_CONFIRM_LINE, DEPOSIT_SUBLINE_HOLD, DEPOSIT_SUBLINE_CHARGE, formatMoney } from "@/lib/depositCopy";
import { holdsEnabled } from "@/lib/holdsFlag";
import { ChargeCardRow } from "@/components/ChargeCardRow";

const PRIMARY = "#0d9488";

type PaymentApiError = Error & {
  status?: number;
  selectionState?: string;
  consentRequired?: boolean;
  consentMessage?: string;
  consentEndpoint?: string;
  depositAmount?: number;
  /** What a refundable charge adds to the deposit (0 when waived): the server's number, shown, never worked out here. */
  processingFee?: number;
  requiresAction?: boolean;
  stripeStatus?: string;
};

// ── Helpers ────────────────────────────────────────────────────────────────────

function parseLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split("T")[0].split("-").map(Number);
  return new Date(y, m - 1, d);
}

function computeShareCoins(
  startDate: string | null,
  endDate: string | null,
  rawSCPrice: number,
): number {
  if (!startDate || !endDate) return Math.max(1, Math.ceil(rawSCPrice));
  const s = parseLocalDate(startDate);
  const e = parseLocalDate(endDate);
  const days = Math.max(1, Math.ceil((e.getTime() - s.getTime()) / 86_400_000));
  return Math.max(1, Math.ceil((rawSCPrice / 7) * days));
}

// ── Props ──────────────────────────────────────────────────────────────────────

export interface PayDepositSheetProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: () => void;
  requestId: number;
  item: {
    name: string;
    tier: number | null;
    originalValue: string | null;
    /** What the deposit is worked out from (the item's maximum charge). */
    replacementValue: number | string | null;
    shareCoinPrice: number | null;
  };
  startDate: string | null;
  endDate: string | null;
  /** User's reputation score — used to compute the trust discount. */
  trustScore: number;
  /** An in-app borrow with no recorded maximum charge (switched from in-person by a counter-offer): the borrower must acknowledge it before paying. */
  maxChargeAckNeeded?: boolean;
  /** The Change link on the card row: the screen closes this sheet, opens card settings, and opens the sheet again afterwards. */
  onChangeCard?: () => void;
}

// ── Component ──────────────────────────────────────────────────────────────────

export function PayDepositSheet({
  visible,
  onClose,
  onSuccess,
  requestId,
  item,
  startDate,
  endDate,
  trustScore,
  maxChargeAckNeeded = false,
  onChangeCard,
}: PayDepositSheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const router = useRouter();

  const [processing, setProcessing] = useState(false);
  const [succeeded, setSucceeded] = useState(false);
  const [succeededRefundable, setSucceededRefundable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the fallback: the sheet showed a hold and the card's authorization window turned out too short for it. The borrower has not yet seen a
  // charge, so it needs its own confirmation. (A borrow of 4 days or more shows the charge up front and pays directly.)
  const [refundableConsent, setRefundableConsent] = useState<{ message: string; endpoint: string; amount: number; processingFee: number } | null>(null);
  const [succeededFee, setSucceededFee] = useState(0);
  const [maxChargeAcknowledged, setMaxChargeAcknowledged] = useState(false);
  // Sent with each payment call while the server has no maximum charge on this borrow; it records it then.
  const ackBody = maxChargeAckNeeded ? { replacementValueAcknowledged: true } : {};

  // ── Calculations ─────────────────────────────────────────────────────────────

  // The deposit: the item's replacement value (its maximum charge) in its deposit band, less the trust-level discount, from the server's numbers.
  const bands = usePricingBands();
  const quoted = calculateSecurityDeposit(bands, Number((item as any).replacementValue), trustScore);
  const pricesReady = !!quoted;
  const depositCalc = quoted ?? { baseDeposit: 0, trustDiscount: 0, discountPercentage: 0, finalDeposit: 0, trustScore };
  const depositAmount = depositCalc.finalDeposit;
  const shareCoins = computeShareCoins(startDate, endDate, item.shareCoinPrice ?? 5);
  // Four days or more (the accepted dates) takes the deposit as a refundable charge, not a hold: say so before the borrower taps, as the server will.
  const isCharge = borrowDepositMode(bands, borrowRuleDays(startDate, endDate)) === "refundable_charge";
  // The one button carries the fee with the deposit: "Authorize $50 Deposit Hold", or for a charge "Pay $1.50 fee + Place $50 deposit". A hold has no fee; a charge always does.
  const processingFee = isCharge ? borrowDepositFee(bands, depositAmount, borrowRuleDays(startDate, endDate)) : null;
  const buttonLabel = !isCharge
    ? `Authorize ${formatMoney(depositAmount)} Deposit Hold`
    : processingFee ? `Pay ${formatMoney(processingFee)} fee + Place ${formatMoney(depositAmount)} deposit` : `Place ${formatMoney(depositAmount)} deposit`;

  // ── Pay handler ──────────────────────────────────────────────────────────────

  const confirmRefundablePayment = useCallback(async (endpoint: string, fee: number) => {
    setProcessing(true);
    setError(null);
    try {
      const result = await apiPost<{ selectionState?: string; requiresAction?: boolean }>(
        endpoint,
        { ...ackBody },
      );
      if (result.selectionState === "payment_pending" || result.requiresAction) {
        setError(
          result.requiresAction
            ? "Your card needs additional authentication. Update or authenticate your card in Payment Settings, then try again."
            : "Your refundable deposit payment is still pending. Check Payment Settings and try again once it is complete.",
        );
        return;
      }
      qc.invalidateQueries({ queryKey: ["/api/requests"] });
      setRefundableConsent(null);
      setSucceededFee(fee);
      setSucceededRefundable(true);
      setSucceeded(true);
      onSuccess();
    } catch (e: unknown) {
      const paymentError = e as PaymentApiError;
      if (paymentError.selectionState === "payment_pending" || paymentError.requiresAction) {
        setError(
          paymentError.requiresAction
            ? "Your card needs additional authentication. Update or authenticate your card in Payment Settings, then try again."
            : "Your refundable deposit payment is still pending. Check Payment Settings and try again once it is complete.",
        );
      } else {
        setError(paymentErrorMessage(paymentError));
      }
    } finally {
      setProcessing(false);
    }
  }, [qc, onSuccess, maxChargeAckNeeded]);


  const handlePay = useCallback(async () => {
    setProcessing(true);
    setError(null);
    try {
      // Prepare the hold first. The API can require an explicit confirmation
      // before changing this into a refundable charge.
      const holdData = await apiPost<{ paymentIntentId: string }>(
        "/api/stripe/create-deposit-hold",
        { depositAmount, requestId, ...ackBody },
      );

      // A held deposit has no processing fee. (A refundable charge, for 4 days or more, carries its fee in the same payment: see the
      // consent step below. The fee is the server's, never sent from here.)
      // Record the authorization hold and advance to DEPOSIT_CONFIRMED.
      await apiPost(`/api/requests/${requestId}/pay-deposit`, {
        depositAmount,
        baseDepositAmount: depositCalc.baseDeposit,
        discountPercentage: depositCalc.discountPercentage,
        trustScore,
        paymentIntentId: holdData.paymentIntentId,
        shareCoinAmount: shareCoins,
        ...ackBody,
      });

      qc.invalidateQueries({ queryKey: ["/api/requests"] });
      setSucceededRefundable(false);
      setSucceededFee(0);
      setSucceeded(true);
      onSuccess();
    } catch (e: unknown) {
      const paymentError = e as PaymentApiError;
      if (
        paymentError.selectionState === "consent_required" &&
        paymentError.consentRequired &&
        paymentError.consentEndpoint
      ) {
        if (isCharge) {
          // The button already showed the charge and its consent wording, so tapping it pays: no second sheet.
          await confirmRefundablePayment(paymentError.consentEndpoint, Number(paymentError.processingFee ?? 0));
        } else {
          setRefundableConsent({
            message: paymentError.consentMessage ||
              `Your trust deposit requires a refundable payment of $${Number(paymentError.depositAmount ?? depositAmount).toFixed(2)} because your card’s authorization window doesn’t provide enough coverage for this borrow.`,
            endpoint: paymentError.consentEndpoint,
            amount: Number(paymentError.depositAmount ?? depositAmount),
            processingFee: Number(paymentError.processingFee ?? 0),
          });
        }
        return;
      }
      if ((paymentError as { code?: string }).code === CARD_VERIFICATION_REQUIRED_CODE) {
        // The bank wants extra verification for this card (3D Secure), which a deposit hold can't show. The Open Payment Settings button goes to the card.
        setError(CARD_VERIFICATION_MESSAGE);
        return;
      }
      if (paymentError.selectionState === "payment_pending" || paymentError.requiresAction) {
        setError(
          paymentError.requiresAction
            ? "Your card needs additional authentication. Update or authenticate your card in Payment Settings, then try again."
            : "Your refundable deposit payment is still pending. Check Payment Settings and try again once it is complete.",
        );
        return;
      }
      setError(paymentErrorMessage(paymentError));
    } finally {
      setProcessing(false);
    }
  }, [depositAmount, requestId, depositCalc, trustScore, shareCoins, isCharge, qc, onSuccess, confirmRefundablePayment]);

  // ── Reset on close ────────────────────────────────────────────────────────────

  const handleClose = useCallback(() => {
    if (processing) return;
    setSucceeded(false);
    setSucceededRefundable(false);
    setError(null);
    setRefundableConsent(null);
    onClose();
  }, [processing, onClose]);

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={handleClose}
    >
      <Pressable style={s.backdrop} onPress={handleClose} />
      <View style={[s.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 16 }]}>

        {/* Handle bar */}
        <View style={[s.handle, { backgroundColor: colors.border }]} />

        <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          {succeeded ? (
            /* ── Success ─────────────────────────────────────────────────────── */
            <View style={s.successWrap}>
              <CheckCircle size={48} color={PRIMARY} strokeWidth={1.5} />
              <Text style={[s.successTitle, { color: colors.foreground }]}>{succeededRefundable ? "Refundable deposit charged" : "Temporary hold placed"}</Text>
              <Text style={[s.successSub, { color: colors.mutedForeground }]}>
                Your borrow of{" "}
                <Text style={{ fontFamily: "Inter_600SemiBold" }}>{item.name}</Text>
                {" "}is confirmed.
              </Text>

              <View style={[s.breakdownBox, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                {succeededRefundable && succeededFee > 0 && (
                  <>
                    <View style={s.breakdownRow}>
                      <Text style={[s.breakdownLabel, { color: colors.mutedForeground }]}>Processing fee</Text>
                      <Text style={[s.breakdownValue, { color: colors.foreground }]}>${succeededFee.toFixed(2)} charged</Text>
                    </View>
                    <View style={[s.divider, { backgroundColor: colors.border }]} />
                  </>
                )}
                <View style={s.breakdownRow}>
                   <View style={{ flex: 1 }}>
                    <Text style={[s.breakdownLabel, { color: colors.mutedForeground }]}>Trust deposit</Text>
                    <Text style={[s.breakdownNote, { color: "#2563eb", marginTop: 2 }]}>{succeededRefundable ? DEPOSIT_SUBLINE_CHARGE : DEPOSIT_SUBLINE_HOLD}</Text>
                  </View>
                  <Text style={[s.breakdownValue, { color: colors.foreground }]}>${depositAmount.toFixed(2)}</Text>
                </View>
                <Text testID="deposit-success-note" style={[s.breakdownNote, { color: colors.mutedForeground }]}>
                  {succeededRefundable ? CHARGE_CONFIRM_LINE : HOLD_CONFIRM_LINE}
                </Text>
              </View>

              <Text style={[s.nextStepLabel, { color: PRIMARY }]}>Next step</Text>
              <Text style={[s.nextStepText, { color: colors.foreground }]}>
                Coordinate pickup with the owner
              </Text>
              <Text style={[s.coinNote, { color: colors.mutedForeground }]}>
                {Math.round(shareCoins)} ShareCoins will be charged at handoff
              </Text>

              <Pressable style={[s.primaryBtn, { backgroundColor: PRIMARY }]} onPress={handleClose}>
                <Text style={s.primaryBtnText}>Done</Text>
              </Pressable>
            </View>
          ) : refundableConsent && holdsEnabled() ? (
            <View style={s.content}>
              <Text style={[s.title, { color: colors.foreground }]}>Your card can’t hold this deposit</Text>
              <View style={[s.breakdownBox, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                <View style={s.breakdownRow}>
                  <Text style={[s.breakdownLabel, { color: colors.foreground, fontFamily: "Inter_500Medium" }]}>
                    Trust deposit
                  </Text>
                  <Text style={[s.breakdownValue, { color: colors.foreground }]}>
                    ${refundableConsent.amount.toFixed(2)}
                  </Text>
                </View>
                {refundableConsent.processingFee > 0 && (
                  <>
                    <View style={s.breakdownRow}>
                      <Text style={[s.breakdownLabel, { color: colors.foreground, fontFamily: "Inter_500Medium" }]}>Processing fee</Text>
                      <Text testID="refundable-processing-fee" style={[s.breakdownValue, { color: colors.foreground }]}>${refundableConsent.processingFee.toFixed(2)}</Text>
                    </View>
                    <View style={[s.divider, { backgroundColor: colors.border }]} />
                    <View style={s.breakdownRow}>
                      <Text style={[s.breakdownLabel, { color: colors.foreground, fontFamily: "Inter_600SemiBold" }]}>Charged now</Text>
                      <Text testID="refundable-total" style={[s.breakdownValue, { color: colors.foreground }]}>${(refundableConsent.amount + refundableConsent.processingFee).toFixed(2)}</Text>
                    </View>
                  </>
                )}
                <Text style={[s.breakdownNote, { color: colors.mutedForeground }]}>
                  {refundableConsent.message}
                </Text>
              </View>
              {error && <View style={s.errorBox}><Text style={s.errorText}>{error}</Text></View>}
              <Pressable
                style={[s.primaryBtn, { backgroundColor: PRIMARY, opacity: processing ? 0.7 : 1 }]}
                onPress={() => confirmRefundablePayment(refundableConsent.endpoint, refundableConsent.processingFee)}
                disabled={processing}
              >
                {processing ? <ActivityIndicator size="small" color="#fff" /> : <Text style={s.primaryBtnText}>Pay ${(refundableConsent.amount + refundableConsent.processingFee).toFixed(2)}</Text>}
              </Pressable>
              {error && (
                <Pressable style={[s.primaryBtn, { backgroundColor: colors.muted }]} onPress={() => router.push("/payment-methods" as never)} disabled={processing}>
                  <Text style={[s.primaryBtnText, { color: colors.foreground }]}>Open Payment Settings</Text>
                </Pressable>
              )}
              <Pressable style={s.cancelBtn} onPress={handleClose} disabled={processing}>
                <Text style={[s.cancelBtnText, { color: colors.mutedForeground }]}>Cancel</Text>
              </Pressable>
            </View>
          ) : (
            /* ── Payment screen ──────────────────────────────────────────────── */
            <View style={s.content}>
              <Text style={[s.subtitle, { color: PRIMARY }]}>Confirm your borrow</Text>
              <Text style={[s.title, { color: colors.foreground }]}>{item.name}</Text>

              {/* Breakdown */}
              <View style={[s.breakdownBox, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                <View style={s.breakdownRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.breakdownLabel, { color: colors.foreground, fontFamily: "Inter_500Medium" }]}>
                       Trust deposit
                    </Text>
                    <Text testID="deposit-subline" style={[s.breakdownNote, { color: "#2563eb", marginTop: 2 }]}>
                      {isCharge ? DEPOSIT_SUBLINE_CHARGE : DEPOSIT_SUBLINE_HOLD}
                    </Text>
                  </View>
                  <Text style={[s.breakdownValue, { color: colors.foreground }]}>
                    ${depositAmount.toFixed(2)}
                  </Text>
                </View>
                {processingFee ? (
                  <View style={s.breakdownRow}>
                    <Text style={[s.breakdownLabel, { color: colors.foreground, fontFamily: "Inter_500Medium" }]}>Processing fee</Text>
                    <Text testID="deposit-processing-fee" style={[s.breakdownValue, { color: colors.foreground }]}>${processingFee.toFixed(2)}</Text>
                  </View>
                ) : null}
                <Text style={[s.breakdownNote, { color: colors.mutedForeground }]}>
                  {`${isCharge ? CHARGE_CONFIRM_LINE : HOLD_CONFIRM_LINE} `}
                  <Text
                    testID="deposit-hold-learn-more"
                    accessibilityRole="link"
                    style={{ color: PRIMARY, textDecorationLine: "underline" }}
                    onPress={() => { onClose(); router.push({ pathname: "/help", params: { open: isCharge ? "fee" : "deposits" } }); }}
                  >
                    Learn more
                  </Text>
                </Text>
              </View>

              {/* Maximum charge acknowledgment: only when the server has no maximum recorded for this borrow */}
              {maxChargeAckNeeded && Number((item as any).replacementValue) > 0 && (
                <View testID="box-max-charge-confirm" style={{ gap: 6, marginBottom: 10 }}>
                  <Text style={[s.breakdownNote, { color: colors.foreground, fontWeight: "600" }]}>
                    {`Maximum Charge if Item Is Not Returned: $${Number((item as any).replacementValue)}`}
                  </Text>
                  <Text style={[s.breakdownNote, { color: colors.mutedForeground }]}>
                    Only charged if the item is not returned and a claim is approved. Your deposit is applied first, and the total never goes above this amount.
                  </Text>
                  <Pressable
                    testID="checkbox-max-charge-confirm"
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: maxChargeAcknowledged }}
                    onPress={() => setMaxChargeAcknowledged((v) => !v)}
                    style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                  >
                    <View style={{ width: 18, height: 18, borderRadius: 4, borderWidth: 1.5, borderColor: maxChargeAcknowledged ? PRIMARY : colors.border, backgroundColor: maxChargeAcknowledged ? PRIMARY : "#fff" }} />
                    <Text style={[s.breakdownNote, { color: colors.foreground, flex: 1 }]}>
                      {`I understand I may be charged up to $${Number((item as any).replacementValue)} if I don't return the item.`}
                    </Text>
                  </Pressable>
                </View>
              )}

              {/* ShareCoins note */}
              <View style={s.coinRow}>
                <Coins size={12} color="#0d9488" strokeWidth={2} />
                <Text style={[s.coinNote, { color: colors.mutedForeground }]}>
                  {Math.round(shareCoins)} ShareCoins charged at pickup
                </Text>
              </View>

              {/* Error */}
              {error && (
                <View style={s.errorBox}>
                  <Text style={s.errorText}>{error}</Text>
                  <Text style={[s.errorText, { marginTop: 4 }]}>{depositFailureNote()}</Text>
                </View>
              )}
              {/* A charged sheet switches cards with the card row's Change; only the hold sheet (no card row) needs this link. */}
              {error === CARD_VERIFICATION_MESSAGE && !isCharge && (
                <Pressable
                  testID="link-card-settings"
                  style={[s.primaryBtn, { backgroundColor: colors.muted }]}
                  onPress={() => { onClose(); router.push("/payment-methods" as never); }}
                  disabled={processing}
                >
                  <Text style={[s.primaryBtnText, { color: colors.foreground }]}>Open card settings</Text>
                </Pressable>
              )}

              {/* The card this charge goes on */}
              {isCharge && (
                <ChargeCardRow
                  disabled={processing}
                  onChange={() => { if (onChangeCard) onChangeCard(); else { onClose(); router.push("/payment-methods" as never); } }}
                />
              )}

              {/* CTA */}
              <Pressable
                style={[s.primaryBtn, { backgroundColor: PRIMARY, opacity: processing ? 0.7 : 1 }]}
                onPress={handlePay}
                disabled={processing || !pricesReady || (maxChargeAckNeeded && !maxChargeAcknowledged)}
              >
                {processing ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <>
                    <Lock size={16} color="#fff" strokeWidth={2} style={{ marginRight: 6 }} />
                    <Text style={s.primaryBtnText}>
                      {buttonLabel}
                    </Text>
                  </>
                )}
              </Pressable>

              <Pressable style={s.cancelBtn} onPress={handleClose} disabled={processing}>
                <Text style={[s.cancelBtnText, { color: colors.mutedForeground }]}>Cancel</Text>
              </Pressable>
            </View>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
  },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: "85%",
    paddingTop: 12,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 16,
  },
  content: {
    paddingHorizontal: 24,
    paddingBottom: 8,
  },
  subtitle: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    textTransform: "uppercase",
    letterSpacing: 1,
    textAlign: "center",
    marginBottom: 4,
  },
  title: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
    marginBottom: 20,
  },
  breakdownBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    marginBottom: 12,
    gap: 8,
  },
  breakdownRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 8,
  },
  breakdownLabel: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
  },
  breakdownValue: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    flexShrink: 0,
  },
  breakdownNote: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    marginTop: 4,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  holdNote: {
    flexDirection: "row",
    gap: 6,
    backgroundColor: "#eff6ff",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 10,
  },
  holdNoteText: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#1d4ed8",
    flex: 1,
    lineHeight: 16,
  },
  coinRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    justifyContent: "center",
    marginBottom: 16,
  },
  coinNote: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
  },
  errorBox: {
    backgroundColor: "#fef2f2",
    borderRadius: 8,
    padding: 12,
    marginBottom: 12,
  },
  errorText: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#dc2626",
    textAlign: "center",
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    paddingVertical: 14,
    marginBottom: 8,
    gap: 6,
  },
  primaryBtnText: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: "#fff",
  },
  secureNote: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    marginBottom: 8,
  },
  cancelBtn: {
    paddingVertical: 8,
    alignItems: "center",
  },
  cancelBtnText: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
  },
  // Success
  successWrap: {
    paddingHorizontal: 24,
    paddingBottom: 8,
    alignItems: "center",
  },
  successTitle: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    marginTop: 12,
    marginBottom: 4,
  },
  successSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    marginBottom: 20,
  },
  nextStepLabel: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    textTransform: "uppercase",
    letterSpacing: 1,
    marginBottom: 4,
    alignSelf: "flex-start",
  },
  nextStepText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    marginBottom: 4,
    alignSelf: "flex-start",
  },
});
