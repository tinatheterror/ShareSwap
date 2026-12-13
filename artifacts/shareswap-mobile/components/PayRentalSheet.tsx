/**
 * PayRentalSheet
 *
 * Bottom-sheet modal for the RENT + ACCEPTED payment flow on native.
 * Mirrors the web RentalDepositModal.
 *
 * Flow:
 *  1. Call /api/rentals/create-payment-hold with confirmIfSaved: true.
 *  2. If hasSavedCard: backend confirms immediately (off-session) →
 *     we call /api/requests/:id/confirm-rental-deposit → DEPOSIT_CONFIRMED.
 *  3. If no saved card: show instructions to add a card in Settings.
 *
 * No Stripe SDK needed for the saved-card path — all payment operations
 * are handled server-side.
 */

import React, { useState, useCallback } from "react";
import { HOLD_CONFIRM_LINE, CHARGE_CONFIRM_LINE, DEPOSIT_SUBLINE_HOLD, DEPOSIT_SUBLINE_CHARGE, PROCESSING_FEE_NOT_REFUNDABLE, depositFailureNote, formatMoney } from "@/lib/depositCopy";
import { ChargeCardRow } from "@/components/ChargeCardRow";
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
import { CreditCard, CheckCircle, Shield, Tag, Truck, AlertCircle } from "lucide-react-native";
import { useColors } from "@/hooks/useColors";
import { apiPost } from "@/lib/api";
import { paymentErrorMessage } from "@/lib/payment-error";
import {
  calculateRentalPrice,
  capDepositAtValue,
  defaultRentalDeposit,
  defaultWeeklyRate,
  getDiscountLabel,
  processingFee as processingFeeFor,
} from "@/lib/rental-calculator";
import { usePricingBands } from "@/lib/pricing-bands";
import { useRouter } from "expo-router";
import { holdsEnabled } from "@/lib/holdsFlag";

const PRIMARY_GREEN = "#16a34a";

// ── Helpers ────────────────────────────────────────────────────────────────────

type PaymentApiError = Error & {
  selectionState?: string;
  consentRequired?: boolean;
  consentMessage?: string;
  consentEndpoint?: string;
  depositAmount?: number;
  /** On a refundable-charge consent: the server's fee (rental plus deposit), charged in the same single payment as the deposit and the rental. */
  processingFee?: number;
  requiresAction?: boolean;
};

function parseDays(startDate: string | null, endDate: string | null): number {
  if (!startDate || !endDate) return 7;
  return Math.max(
    1,
    Math.ceil(
      (new Date(endDate).getTime() - new Date(startDate).getTime()) /
        (1000 * 60 * 60 * 24),
    ),
  );
}

// ── Props ──────────────────────────────────────────────────────────────────────

export interface PayRentalSheetProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: () => void;
  requestId: number;
  item: {
    name: string;
    tier: number | null;
    category: string | null;
    replacementValue: number | null;
    dollarsPrice: string | null;
    securityDeposit: number | null;
  };
  startDate: string | null;
  endDate: string | null;
  /** The Change link on the card row: the screen closes this sheet, opens card settings, and opens the sheet again afterwards. */
  onChangeCard?: () => void;
}

// ── Component ──────────────────────────────────────────────────────────────────

export function PayRentalSheet({
  visible,
  onClose,
  onSuccess,
  requestId,
  item,
  startDate,
  endDate,
  onChangeCard,
}: PayRentalSheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const router = useRouter();

  const [processing, setProcessing] = useState(false);
  const [succeeded, setSucceeded] = useState(false);
  const [succeededRefundable, setSucceededRefundable] = useState(false);
  const [noSavedCard, setNoSavedCard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the fallback uses this: a rental the sheet showed as a hold whose card's authorization window turned out too short. The borrower has
  // not yet seen a charge, so the charge needs its own explicit confirmation. (A rental shows the charge up front and pays directly.)
  const [refundableConsent, setRefundableConsent] = useState<{ message: string; endpoint: string; amount: number; processingFee: number } | null>(null);

  // ── Rental pricing ────────────────────────────────────────────────────────────

  // The owner's own weekly rate and deposit when they set them; otherwise the server's numbers for the item's replacement value (never a
  // default value). The deposit is never more than the item is worth.
  const bands = usePricingBands();
  const itemValue = Number(item.replacementValue) > 0 ? Number(item.replacementValue) : 0;
  const lenderDeposit = item.securityDeposit ? Number(item.securityDeposit) : null;
  const lenderRate = item.dollarsPrice ? parseFloat(item.dollarsPrice) : null;

  const days = parseDays(startDate, endDate);
  const weeklyRate = lenderRate && lenderRate > 0 ? lenderRate : defaultWeeklyRate(bands, itemValue, item.category ?? "Home & Kitchen");
  const defaultDeposit = defaultRentalDeposit(bands, itemValue);
  const depositBase = lenderDeposit && lenderDeposit > 0 ? capDepositAtValue(lenderDeposit, itemValue || lenderDeposit) : defaultDeposit;
  const quoted = weeklyRate !== null && depositBase !== null ? calculateRentalPrice(bands, weeklyRate, days) : null;
  // Until the numbers have loaded nothing is shown as a price and the button stays off.
  const pricesReady = !!quoted && depositBase !== null;
  const pricing = quoted ?? { days, weeklyRate: 0, dailyRate: 0, subtotal: 0, discountPct: 0, discountAmount: 0, total: 0 };

  const rentalPrice = pricing.total;
  const rentalSubtotal = pricing.subtotal;
  const discountPct = pricing.discountPct;
  const discountAmount = pricing.discountAmount;
  const depositAmount = depositBase ?? 0;
  // The fee on what is actually charged: with the deposit held, the rental alone. If the deposit has to be charged instead, the refundable-payment
  // screen shows the server's higher fee (rental plus deposit) before anything is charged.
  // EVERY rental, of any length, charges the deposit (refundably), with the rental and the fee in ONE payment. Only borrows of 3 days or less are held.
  const isCharge = true;
  const processingFee = (isCharge ? processingFeeFor(bands, rentalPrice + depositAmount) : processingFeeFor(bands, rentalPrice)) ?? 0;
  const dailyRate = days > 0 ? rentalSubtotal / days : 0;
  // A held deposit is not charged, so it is not part of what is charged today; a charged deposit is.
  const totalDueToday = rentalPrice + processingFee + (isCharge ? depositAmount : 0);
  const discountLabel = getDiscountLabel(bands, days);

  // ── Pay handler ──────────────────────────────────────────────────────────────

  const confirmRefundablePayment = useCallback(async (endpoint: string) => {
    setProcessing(true);
    setError(null);
    try {
      const result = await apiPost<{ selectionState?: string; requiresAction?: boolean }>(endpoint, {});
      if (result.selectionState === "payment_pending" || result.requiresAction) {
        setError(result.requiresAction
          ? "Your card needs additional authentication. Update or authenticate your card in Payment Settings, then try again."
          : "Your refundable deposit payment is still pending. Check Payment Settings and try again once it is complete.");
        return;
      }
      qc.invalidateQueries({ queryKey: ["/api/requests"] });
      setRefundableConsent(null);
      setSucceededRefundable(true);
      setSucceeded(true);
      onSuccess();
    } catch (e: unknown) {
      const paymentError = e as PaymentApiError;
      setError(paymentError.requiresAction
        ? "Your card needs additional authentication. Update or authenticate your card in Payment Settings, then try again."
        : paymentErrorMessage(paymentError));
    } finally {
      setProcessing(false);
    }
  }, [qc, onSuccess]);


  const handlePay = useCallback(async () => {
    setProcessing(true);
    setError(null);
    try {
      // Create the payment hold — backend auto-confirms if saved card present
      const holdData = await apiPost<{
        clientSecret: string;
        paymentIntentId: string;
        hasSavedCard: boolean;
        alreadyConfirmed?: boolean;
      }>("/api/rentals/create-payment-hold", {
        requestId,
        depositAmount,
        rentalAmount: rentalPrice,
        processingFee,
        platformFee: 0,
        confirmIfSaved: true,
      });

      if (!holdData.hasSavedCard) {
        setNoSavedCard(true);
        setProcessing(false);
        return;
      }

      // Payment was confirmed off-session on the server — record it
      await apiPost(`/api/requests/${requestId}/confirm-rental-deposit`, {
        paymentIntentId: holdData.paymentIntentId,
        depositAmount,
        rentalAmount: rentalPrice,
        processingFee,
        platformFee: 0,
      });

      qc.invalidateQueries({ queryKey: ["/api/requests"] });
      setSucceededRefundable(false);
      setSucceeded(true);
      onSuccess();
    } catch (e: unknown) {
      const paymentError = e as PaymentApiError;
      if (paymentError.selectionState === "consent_required" && paymentError.consentRequired && paymentError.consentEndpoint) {
        if (isCharge) {
          // The sheet already showed the charge, the fee and the consent wording, so tapping pays: no second sheet.
          await confirmRefundablePayment(paymentError.consentEndpoint);
        } else {
          // The sheet showed a hold and the card's window was too short for it: the charge is news, so it needs its own consent.
          setRefundableConsent({
            message: paymentError.consentMessage || "A deposit hold isn’t available for this rental.",
            endpoint: paymentError.consentEndpoint,
            amount: Number(paymentError.depositAmount ?? depositAmount),
            processingFee: Number(paymentError.processingFee ?? 0),
          });
        }
      } else if (paymentError.selectionState === "payment_pending" || paymentError.requiresAction) {
        setError(paymentError.requiresAction
          ? "Your card needs additional authentication. Update or authenticate your card in Payment Settings, then try again."
          : "Your refundable deposit payment is still pending. Check Payment Settings and try again once it is complete.");
      } else {
        const message = paymentErrorMessage(paymentError);
        if (message.startsWith("No payment card is saved.")) setNoSavedCard(true);
        else setError(message);
      }
    } finally {
      setProcessing(false);
    }
  }, [requestId, depositAmount, rentalPrice, processingFee, isCharge, qc, onSuccess, confirmRefundablePayment]);

  // ── Reset on close ────────────────────────────────────────────────────────────

  const handleClose = useCallback(() => {
    if (processing) return;
    setSucceeded(false);
    setSucceededRefundable(false);
    setNoSavedCard(false);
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
        <View style={[s.handle, { backgroundColor: colors.border }]} />

        <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">

          {/* ── Success ──────────────────────────────────────────────────────── */}
          {succeeded ? (
            <View style={s.centeredWrap}>
              <CheckCircle size={48} color={PRIMARY_GREEN} strokeWidth={1.5} />
              <Text style={[s.successTitle, { color: colors.foreground }]}>Booking confirmed!</Text>
              <Text style={[s.successSub, { color: colors.mutedForeground }]}>
                Your rental of{" "}
                <Text style={{ fontFamily: "Inter_600SemiBold" }}>{item.name}</Text>
                {" "}is booked.
              </Text>
              <Text style={[s.nextStepText, { color: colors.foreground, fontFamily: "Inter_500Medium" }]}>
                {succeededRefundable ? CHARGE_CONFIRM_LINE : HOLD_CONFIRM_LINE}
              </Text>
              <Text style={[s.nextStepText, { color: colors.mutedForeground }]}>
                Coordinate pickup with the owner. Return here on the rental start date to confirm handoff.
              </Text>
              <Pressable style={[s.primaryBtn, { backgroundColor: PRIMARY_GREEN }]} onPress={handleClose}>
                <Text style={s.primaryBtnText}>Done</Text>
              </Pressable>
            </View>

          /* ── Fallback consent: the card's authorization window was too short for the hold shown ── */
          ) : refundableConsent && holdsEnabled() ? (
            <View style={s.centeredWrap}>
              <Shield size={40} color={PRIMARY_GREEN} strokeWidth={1.5} />
              <Text style={[s.successTitle, { color: colors.foreground }]}>Your card can't hold this deposit</Text>
              <View style={{ alignSelf: "stretch", gap: 4 }}>
                <View style={s.breakdownRow}>
                  <Text style={[s.breakdownLabel, { color: colors.mutedForeground }]}>Rental</Text>
                  <Text testID="refundable-rental" style={[s.breakdownValue, { color: colors.foreground }]}>${rentalPrice.toFixed(2)}</Text>
                </View>
                <View style={s.breakdownRow}>
                  <Text style={[s.breakdownLabel, { color: colors.mutedForeground }]}>Security deposit</Text>
                  <Text style={[s.breakdownValue, { color: colors.foreground }]}>${refundableConsent.amount.toFixed(2)}</Text>
                </View>
                <View style={s.breakdownRow}>
                  <Text style={[s.breakdownLabel, { color: colors.mutedForeground }]}>Processing fee</Text>
                  <Text testID="refundable-processing-fee" style={[s.breakdownValue, { color: colors.foreground }]}>${refundableConsent.processingFee.toFixed(2)}</Text>
                </View>
                <View style={s.breakdownRow}>
                  <Text style={[s.breakdownLabel, { color: colors.foreground, fontFamily: "Inter_600SemiBold" }]}>Charged now</Text>
                  <Text testID="refundable-total" style={[s.breakdownValue, { color: colors.foreground, fontFamily: "Inter_700Bold" }]}>${(refundableConsent.amount + rentalPrice + refundableConsent.processingFee).toFixed(2)}</Text>
                </View>
              </View>
              <Text style={[s.nextStepText, { color: colors.mutedForeground, textAlign: "center" }]}>{refundableConsent.message}</Text>
              {error && <View style={s.errorBox}><Text style={s.errorText}>{error}</Text></View>}
              <Pressable style={[s.primaryBtn, { backgroundColor: PRIMARY_GREEN, opacity: processing ? 0.7 : 1 }]} onPress={() => confirmRefundablePayment(refundableConsent.endpoint)} disabled={processing}>
                {processing ? <ActivityIndicator size="small" color="#fff" /> : <Text style={s.primaryBtnText}>Pay ${(refundableConsent.amount + rentalPrice + refundableConsent.processingFee).toFixed(2)}</Text>}
              </Pressable>
              {error && <Pressable style={[s.primaryBtn, { backgroundColor: colors.muted }]} onPress={() => router.push("/payment-methods" as never)} disabled={processing}>
                <Text style={[s.primaryBtnText, { color: colors.foreground }]}>Open Payment Settings</Text>
              </Pressable>}
              <Pressable style={s.cancelBtn} onPress={handleClose} disabled={processing}>
                <Text style={[s.cancelBtnText, { color: colors.mutedForeground }]}>Cancel</Text>
              </Pressable>
            </View>

          /* ── No saved card ──────────────────────────────────────────────── */
          ) : noSavedCard ? (
            <View style={s.centeredWrap}>
              <AlertCircle size={40} color="#f59e0b" strokeWidth={1.5} />
              <Text style={[s.successTitle, { color: colors.foreground }]}>Payment card required</Text>
              <Text style={[s.nextStepText, { color: colors.mutedForeground, textAlign: "center" }]}>
                To pay for your rental on the app, please add a payment card first.{"\n\n"}
                Go to{" "}
                <Text style={{ fontFamily: "Inter_600SemiBold", color: colors.foreground }}>
                  Settings → Payment Method
                </Text>
                {" "}on the ShareSwap web app to add your card, then return here.
              </Text>
              <Pressable style={[s.primaryBtn, { backgroundColor: colors.muted }]} onPress={handleClose}>
                <Text style={[s.primaryBtnText, { color: colors.foreground }]}>Got it</Text>
              </Pressable>
            </View>

          /* ── Payment screen ──────────────────────────────────────────────── */
          ) : (
            <View style={s.content}>
              <View style={s.headerRow}>
                <CreditCard size={20} color={PRIMARY_GREEN} strokeWidth={2} />
                <Text style={[s.title, { color: colors.foreground }]}>Confirm Your Rental</Text>
              </View>
              <Text style={[s.subtitle, { color: colors.mutedForeground }]}>
                Renting{" "}
                <Text style={{ fontFamily: "Inter_600SemiBold", color: colors.foreground }}>
                  {item.name}
                </Text>
              </Text>

              {/* Breakdown */}
              <View style={[s.breakdownBox, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                {/* Rental */}
                <View style={s.breakdownRow}>
                  <Text style={[s.breakdownLabel, { color: colors.mutedForeground }]}>
                    Rental ({days} day{days !== 1 ? "s" : ""} × ${dailyRate.toFixed(2)}/day)
                  </Text>
                  <Text style={[s.breakdownValue, { color: colors.foreground }]}>
                    ${rentalSubtotal.toFixed(2)}
                  </Text>
                </View>

                {/* Discount */}
                {discountPct > 0 && (
                  <View style={s.breakdownRow}>
                    <View style={s.discountLabelRow}>
                      <Tag size={11} color="#0d9488" strokeWidth={2} />
                      <Text style={[s.breakdownLabel, { color: "#0d9488" }]}>{discountLabel}</Text>
                    </View>
                    <Text style={[s.breakdownValue, { color: "#0d9488" }]}>
                      −${discountAmount.toFixed(2)}
                    </Text>
                  </View>
                )}

                {/* Rental total */}
                <View style={[s.breakdownRow, s.subtotalRow]}>
                  <Text style={[s.breakdownLabel, { color: colors.foreground, fontFamily: "Inter_600SemiBold" }]}>
                    Rental total
                  </Text>
                  <Text style={[s.breakdownValue, { color: "#0d9488", fontFamily: "Inter_700Bold" }]}>
                    ${rentalPrice.toFixed(2)}
                  </Text>
                </View>

                {/* Platform fee */}
                <View style={s.breakdownRow}>
                  <Text style={[s.breakdownLabel, { color: colors.mutedForeground }]}>
                    Processing fee
                  </Text>
                  <Text testID="rental-processing-fee" style={[s.breakdownValue, { color: colors.mutedForeground }]}>
                    ${processingFee.toFixed(2)}
                  </Text>
                </View>
                <Text testID="rental-processing-fee-note" style={[s.breakdownNote, { color: colors.mutedForeground }]}>
                  {PROCESSING_FEE_NOT_REFUNDABLE}
                </Text>

                {/* Security deposit */}
                <View style={[s.depositBlock]}>
                  <View style={s.breakdownRow}>
                    <View style={s.discountLabelRow}>
                      <Shield size={11} color={colors.mutedForeground} strokeWidth={2} />
                      <Text style={[s.breakdownLabel, { color: colors.mutedForeground }]}>
                        Security deposit
                      </Text>
                    </View>
                    <Text style={[s.breakdownValue, { color: colors.foreground }]}>
                      ${depositAmount.toFixed(2)}
                    </Text>
                  </View>
                  <Text testID="rental-deposit-charge-note" style={[s.breakdownNote, { color: "#2563eb" }]}>
                    {isCharge ? DEPOSIT_SUBLINE_CHARGE : DEPOSIT_SUBLINE_HOLD}
                  </Text>
                  {isCharge ? (
                    <Text testID="rental-refundable-consent" style={[s.breakdownNote, { color: colors.mutedForeground }]}>
                      {CHARGE_CONFIRM_LINE}{" "}
                      <Text
                        testID="rental-charge-learn-more"
                        accessibilityRole="link"
                        style={{ color: "#2563eb", textDecorationLine: "underline" }}
                        onPress={() => { onClose(); router.push({ pathname: "/help", params: { open: "fee" } }); }}
                      >
                        Learn more
                      </Text>
                    </Text>
                  ) : null}
                </View>

                {/* Total */}
                <View style={[s.breakdownRow, s.subtotalRow]}>
                  <Text style={[s.breakdownLabel, { color: colors.foreground, fontFamily: "Inter_700Bold", fontSize: 14 }]}>
                    Charged today
                  </Text>
                  <Text style={[s.breakdownValue, { color: colors.foreground, fontFamily: "Inter_700Bold", fontSize: 15 }]}>
                    ${totalDueToday.toFixed(2)}
                  </Text>
                </View>
              </View>

              {/* Hold clarification */}
              <View style={s.holdNote}>
                <AlertCircle size={12} color="#2563eb" strokeWidth={2} />
                {isCharge ? (
                  <Text style={s.holdNoteText}>
                    <Text style={{ fontFamily: "Inter_600SemiBold" }}>${totalDueToday.toFixed(2)}</Text>
                    {" "}is charged now: the rental, the processing fee and the {formatMoney(depositAmount)} deposit, in one payment. Only the deposit is refunded after a safe return.
                  </Text>
                ) : (
                  <Text style={s.holdNoteText}>
                    {HOLD_CONFIRM_LINE}{" "}
                    <Text
                      testID="rental-hold-learn-more"
                      accessibilityRole="link"
                      style={{ color: "#2563eb", textDecorationLine: "underline" }}
                      onPress={() => { onClose(); router.push({ pathname: "/help", params: { open: "deposits" } }); }}
                    >
                      Learn more
                    </Text>
                    {" "}The{" "}
                    <Text style={{ fontFamily: "Inter_600SemiBold" }}>
                      ${rentalPrice.toFixed(2)} rental fee
                    </Text>
                    {" "}is charged now.
                  </Text>
                )}
              </View>

              {/* Error */}
              {error && (
                <View style={s.errorBox}>
                  <Text style={s.errorText}>{error}</Text>
                  <Text style={[s.errorText, { marginTop: 4 }]}>{depositFailureNote()}</Text>
                </View>
              )}

              {/* The card this charge goes on */}
              {isCharge && (
                <ChargeCardRow
                  disabled={processing}
                  onChange={() => { if (onChangeCard) onChangeCard(); else { onClose(); router.push("/payment-methods" as never); } }}
                />
              )}

              {/* CTA */}
              <View style={s.btnRow}>
                <Pressable
                  style={[s.cancelOutlineBtn, { borderColor: colors.border }]}
                  onPress={handleClose}
                  disabled={processing}
                >
                  <Text style={[s.cancelOutlineBtnText, { color: colors.foreground }]}>Cancel</Text>
                </Pressable>
                <Pressable
                  style={[s.primaryBtn, { flex: 1, backgroundColor: PRIMARY_GREEN, opacity: processing ? 0.7 : 1 }]}
                  onPress={handlePay}
                  disabled={processing || !pricesReady}
                >
                  {processing ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : (
                    <>
                      <CreditCard size={15} color="#fff" strokeWidth={2} style={{ marginRight: 5 }} />
                      <Text style={s.primaryBtnText}>{isCharge ? `Pay $${totalDueToday.toFixed(2)}` : `Pay $${totalDueToday.toFixed(2)} + place hold`}</Text>
                    </>
                  )}
                </Pressable>
              </View>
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
    maxHeight: "90%",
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
    paddingHorizontal: 20,
    paddingBottom: 8,
  },
  centeredWrap: {
    paddingHorizontal: 24,
    paddingBottom: 8,
    alignItems: "center",
    gap: 12,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 4,
  },
  title: {
    fontSize: 17,
    fontFamily: "Inter_700Bold",
  },
  subtitle: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    marginBottom: 16,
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
  },
  breakdownLabel: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    flex: 1,
    paddingRight: 8,
  },
  breakdownValue: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    flexShrink: 0,
  },
  breakdownNote: {
    fontSize: 10,
    fontFamily: "Inter_400Regular",
    marginTop: 2,
  },
  discountLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flex: 1,
  },
  subtotalRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(0,0,0,0.1)",
    paddingTop: 8,
    marginTop: 2,
  },
  depositBlock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(0,0,0,0.1)",
    paddingTop: 8,
    marginTop: 2,
    gap: 2,
  },
  holdNote: {
    flexDirection: "row",
    gap: 6,
    backgroundColor: "#eff6ff",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 14,
  },
  holdNoteText: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#1d4ed8",
    flex: 1,
    lineHeight: 16,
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
  btnRow: {
    flexDirection: "row",
    gap: 10,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    paddingVertical: 13,
    gap: 5,
  },
  primaryBtnText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: "#fff",
  },
  cancelOutlineBtn: {
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelOutlineBtnText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
  },
  cancelBtn: {
    paddingVertical: 8,
    alignItems: "center",
  },
  cancelBtnText: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
  },
  successTitle: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
  },
  successSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
  },
  nextStepText: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    lineHeight: 20,
  },
});
