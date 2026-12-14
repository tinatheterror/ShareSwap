/**
 * RentRequestSheet
 *
 * The "Request to Rent" sheet. Mirrors the web ItemRequestForm for a rental: start and return dates (with the dates
 * already booked), the cost breakdown, the maximum-charge acknowledgment, and an optional note of up to 140 characters.
 * Rentals are always paid in-app, so there is no deposit-method choice.
 */
import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { Calendar, Shield, Tag } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { apiGet } from "@/lib/api";
import { MiniCalendar } from "@/components/BorrowRequestSheet";
import { usePricingBands } from "@/lib/pricing-bands";
import {
  calculateRentalPrice,
  capDepositAtValue,
  defaultRentalDeposit,
  defaultWeeklyRate,
  getDiscountLabel,
  processingFee as processingFeeFor,
} from "@/lib/rental-calculator";
import { holdsEnabled } from "@/lib/holdsFlag";

export interface RentRequestData {
  startDate: string;
  endDate: string;
  replacementValueAcknowledged: boolean;
  message: string;
}

export interface RentTargetItem {
  id: number;
  name?: string | null;
  title?: string | null;
  category?: string | null;
  dollarsPrice?: number | string | null;
  securityDeposit?: number | string | null;
  replacementValue?: number | string | null;
}

interface Props {
  targetItem: RentTargetItem;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (data: RentRequestData) => Promise<void>;
}

const PRIMARY = "#0DCEA1";
const H_PAD = 20;

function toApiStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function toDisplayStr(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function rentalDaysBetween(start: Date | null, end: Date | null): number {
  if (!start || !end) return 0;
  return Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86400000));
}
function fmtBooked(d: string): string {
  return new Date(d + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function RentRequestSheet({ targetItem, isOpen, onClose, onConfirm }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const bands = usePricingBands();

  const [startDateObj, setStartDateObj] = useState<Date | null>(null);
  const [endDateObj, setEndDateObj] = useState<Date | null>(null);
  const [activePicker, setActivePicker] = useState<"start" | "end" | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);

  const today = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);

  useEffect(() => {
    if (isOpen) {
      setStartDateObj(null);
      setEndDateObj(null);
      setActivePicker(null);
      setAcknowledged(false);
      setMessage("");
      setSending(false);
      setSubmissionError(null);
    }
  }, [isOpen]);

  // Dates the item is already booked, so conflicting ones can be flagged (same as web).
  const { data: bookedRanges = [] } = useQuery<{ startDate: string; endDate: string }[]>({
    queryKey: ["/api/items", targetItem.id, "booked-dates"],
    queryFn: () => apiGet<{ startDate: string; endDate: string }[]>(`/api/items/${targetItem.id}/booked-dates`),
    enabled: isOpen,
  });
  const startStr = startDateObj ? toApiStr(startDateObj) : "";
  const endStr = endDateObj ? toApiStr(endDateObj) : "";
  const conflictingRange = startStr && endStr
    ? bookedRanges.find((r) => startStr < r.endDate && endStr > r.startDate)
    : null;

  function handleDaySelect(day: Date) {
    if (activePicker === "start") {
      setStartDateObj(day);
      if (endDateObj && endDateObj <= day) setEndDateObj(null);
      setActivePicker("end");
    } else if (activePicker === "end") {
      setEndDateObj(day);
      setActivePicker(null);
    }
  }

  // ── Cost: the owner's own rate and deposit when set, otherwise the server's numbers for the item's value ──
  const itemValue = Number(targetItem.replacementValue) > 0 ? Number(targetItem.replacementValue) : 0;
  const rentalDays = rentalDaysBetween(startDateObj, endDateObj);
  const ownerRate = Number(targetItem.dollarsPrice) || 0;
  const weeklyRate = ownerRate > 0 ? ownerRate : defaultWeeklyRate(bands, itemValue, targetItem.category) ?? 0;
  const pricing = rentalDays > 0 && weeklyRate > 0 ? calculateRentalPrice(bands, weeklyRate, rentalDays) : null;
  const ownerDeposit = Number(targetItem.securityDeposit) || 0;
  const deposit = ownerDeposit > 0
    ? (itemValue > 0 ? capDepositAtValue(ownerDeposit, itemValue) : ownerDeposit)
    : defaultRentalDeposit(bands, itemValue) ?? 0;
  const fee = pricing ? processingFeeFor(bands, pricing.total + deposit) ?? 0 : 0;
  const discountLabel = pricing ? getDiscountLabel(bands, pricing.days) : "";

  const needsAck = itemValue > 0;
  const name = targetItem.name ?? targetItem.title ?? "Item";

  async function handleSend() {
    if (!startDateObj || !endDateObj) {
      Alert.alert("Choose rental dates", "Select both a start date and a return date.");
      return;
    }
    if (conflictingRange) {
      Alert.alert("Dates unavailable", "Your selected dates overlap with a booked period. Please choose different dates.");
      return;
    }
    if (needsAck && !acknowledged) {
      Alert.alert("Confirm the maximum charge", `Please confirm that you understand the maximum non-return charge of $${targetItem.replacementValue}.`);
      return;
    }
    setSubmissionError(null);
    setSending(true);
    try {
      await onConfirm({
        startDate: toApiStr(startDateObj),
        endDate: toApiStr(endDateObj),
        replacementValueAcknowledged: needsAck ? acknowledged : false,
        message: message.trim(),
      });
    } catch (error) {
      setSubmissionError(error instanceof Error && error.message ? error.message : "We couldn't send your request. Please try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal visible={isOpen} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={s.backdrop} onPress={onClose} />
      <View style={[s.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 16 }]}>
        <View style={[s.handle, { backgroundColor: colors.border }]} />
        <View style={s.header}>
          <Text style={[s.title, { color: colors.foreground }]} numberOfLines={2}>Request to Rent {name}</Text>
        </View>

        <ScrollView style={{ flex: 1 }} contentContainerStyle={s.body} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          {/* Dates */}
          <View>
            <View style={s.dateLabelRow}>
              <View style={s.dateLabelLeft}>
                <Calendar size={14} color={colors.foreground} strokeWidth={2} />
                <Text style={[s.dateLabelText, { color: colors.foreground }]}>Start Date</Text>
              </View>
              <Text style={[s.dateLabelText, { color: colors.foreground }]}>Return Date</Text>
            </View>
            <View style={s.dateRow}>
              {(["start", "end"] as const).map((which) => {
                const value = which === "start" ? startDateObj : endDateObj;
                const active = activePicker === which;
                return (
                  <Pressable
                    key={which}
                    testID={`rent-${which}-date`}
                    style={[s.datePressable, { borderColor: active || value ? PRIMARY : colors.border, backgroundColor: colors.background }]}
                    onPress={() => setActivePicker(active ? null : which)}
                  >
                    <Calendar size={13} color={active || value ? PRIMARY : colors.mutedForeground} strokeWidth={2} />
                    <Text style={[s.datePressableText, { color: value ? colors.foreground : colors.mutedForeground }]}>
                      {value ? toDisplayStr(value) : "Select date"}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {activePicker !== null && (
              <View style={[s.calendarWrap, { backgroundColor: colors.background, borderColor: colors.border }]}>
                <MiniCalendar
                  value={activePicker === "start" ? startDateObj : endDateObj}
                  minDate={activePicker === "start" ? today : (startDateObj ? new Date(startDateObj.getTime() + 86400000) : today)}
                  onSelect={handleDaySelect}
                  colors={colors}
                  primaryColor={PRIMARY}
                />
              </View>
            )}
          </View>

          {/* Booked dates */}
          {bookedRanges.length > 0 && (
            <View style={s.bookedBox}>
              <Text style={s.bookedTitle}>Item is already booked during:</Text>
              {bookedRanges.map((r, i) => (
                <Text key={i} style={s.bookedRange}>{fmtBooked(r.startDate)} – {fmtBooked(r.endDate)}</Text>
              ))}
              {conflictingRange && (
                <Text style={s.bookedConflict}>⚠ Your selected dates overlap with a booked period. Please choose different dates.</Text>
              )}
            </View>
          )}

          {/* Cost breakdown */}
          <View style={[s.grayCard, { borderColor: colors.border, backgroundColor: colors.muted }]}>
            <Text style={[s.cardTitle, { color: colors.foreground }]}>Cost Breakdown</Text>
            {pricing ? (
              <View style={{ gap: 5, marginTop: 6 }}>
                <View style={s.splitRow}>
                  <Text style={[s.rowLabel, { color: colors.mutedForeground, flex: 1 }]}>
                    Rental ({pricing.days} {pricing.days === 1 ? "day" : "days"} × ${pricing.dailyRate.toFixed(2)}/day)
                  </Text>
                  <Text style={[s.rowValue, { color: colors.foreground }]}>${pricing.subtotal.toFixed(2)}</Text>
                </View>
                {pricing.discountPct > 0 && (
                  <View style={s.splitRow}>
                    <View style={s.rowLeft}>
                      <Tag size={12} color="#0f766e" strokeWidth={2} />
                      <Text style={[s.rowLabel, { color: "#0f766e" }]}>{discountLabel}</Text>
                    </View>
                    <Text style={[s.rowValue, { color: "#0f766e" }]}>−${pricing.discountAmount.toFixed(2)}</Text>
                  </View>
                )}
                <View style={[s.splitRow, s.totalRow, { borderTopColor: colors.border }]}>
                  <Text style={[s.rowValue, { color: colors.foreground }]}>Rental total</Text>
                  <Text style={[s.rowValue, { color: "#0f766e" }]}>${pricing.total.toFixed(2)}</Text>
                </View>
                <View style={s.splitRow}>
                  <Text style={[s.micro, { color: colors.mutedForeground, flex: 1 }]}>Processing fee (not refundable if you cancel)</Text>
                  <Text testID="rent-request-processing-fee" style={[s.micro, { color: colors.mutedForeground }]}>${fee.toFixed(2)}</Text>
                </View>
                <View style={[s.depositBreakdown, { borderTopColor: colors.border }]}>
                  <View style={s.splitRow}>
                    <View style={s.rowLeft}>
                      <Shield size={12} color={colors.mutedForeground} strokeWidth={2} />
                      <Text style={[s.rowLabel, { color: colors.mutedForeground }]}>Security deposit</Text>
                    </View>
                    <Text style={[s.rowValue, { color: colors.foreground }]}>{deposit > 0 ? `$${deposit.toFixed(2)}` : "—"}</Text>
                  </View>
                  <Text style={[s.micro, { color: colors.mutedForeground }]}>
                    Refundable charge: taken with the rental, refunded after a normal return
                  </Text>
                </View>
              </View>
            ) : (
              <View style={{ gap: 4, marginTop: 4 }}>
                <Text style={[s.micro, { color: colors.mutedForeground }]}>Select dates to see cost breakdown</Text>
                <View style={{ flexDirection: "row", gap: 12 }}>
                  <Text style={[s.micro, { color: "#0d9488", fontFamily: "Inter_600SemiBold" }]}>multi-week: 10% off</Text>
                  <Text style={[s.micro, { color: "#0d9488", fontFamily: "Inter_600SemiBold" }]}>monthly: 20% off</Text>
                </View>
              </View>
            )}
          </View>

          {/* Non-return charge acknowledgment */}
          {needsAck && (
            <View style={[s.grayCard, { borderColor: colors.border, backgroundColor: colors.background, gap: 6 }]}>
              <Text style={[s.cardTitle, { color: colors.foreground }]}>
                Maximum Charge if Item Is Not Returned: ${targetItem.replacementValue}
              </Text>
              <View style={[s.innerCard, { backgroundColor: colors.muted }]}>
                <Text style={[s.chargeText, { color: colors.mutedForeground }]}>
                  🟢 <Text style={{ fontFamily: "Inter_600SemiBold" }}>Security Deposit</Text>{" "}
                  {holdsEnabled()
                    ? "— Temporary card hold, not a charge. Released after the item is returned normally; not charged unless a claim is opened."
                    : "— Refundable charge. Refunded after the item is returned normally, unless a claim is opened. The processing fee is not refunded."}
                </Text>
                <Text style={[s.chargeText, { color: colors.mutedForeground }]}>
                  🟠 <Text style={{ fontFamily: "Inter_600SemiBold" }}>Non-Return Charge</Text>{" "}
                  <Text style={{ fontStyle: "italic" }}>— Charged only if the item is not returned.</Text>
                </Text>
              </View>
              <Pressable
                style={s.checkboxRow}
                onPress={() => setAcknowledged((v) => !v)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: acknowledged }}
              >
                <View style={[s.checkbox, { borderColor: acknowledged ? PRIMARY : colors.border, backgroundColor: acknowledged ? PRIMARY : "#fff" }]}>
                  {acknowledged && <Feather name="check" size={10} color="#fff" />}
                </View>
                <Text style={[s.checkboxLabel, { color: colors.foreground }]}>
                  I understand I may be charged up to ${targetItem.replacementValue} only if the item is not returned.
                </Text>
              </Pressable>
            </View>
          )}

          {/* Note to owner */}
          <View style={{ gap: 6 }}>
            <View style={s.noteLabelRow}>
              <Text style={[s.noteLabel, { color: colors.foreground }]}>
                Note to owner{" "}
                <Text style={{ color: colors.mutedForeground, fontFamily: "Inter_400Regular" }}>(optional)</Text>
              </Text>
              <Text style={[s.noteCounter, { color: message.length > 120 ? "#f97316" : colors.mutedForeground }]}>{message.length}/140</Text>
            </View>
            <TextInput
              style={[s.msgInput, { backgroundColor: colors.muted, borderColor: colors.border, color: colors.foreground }]}
              placeholder="Anything the owner should know?"
              placeholderTextColor={colors.mutedForeground}
              value={message}
              onChangeText={setMessage}
              maxLength={140}
              multiline
              numberOfLines={3}
              textAlignVertical="top"
            />
          </View>
        </ScrollView>

        {submissionError ? (
          <View accessibilityRole="alert" style={[s.errorBanner, { backgroundColor: colors.muted }]}>
            <Feather name="alert-circle" size={16} color="#dc2626" />
            <Text style={[s.errorText, { color: colors.foreground }]}>{submissionError}</Text>
          </View>
        ) : null}

        <View style={[s.footer, { borderTopColor: colors.border }]}>
          <Pressable style={[s.footerBtn, { borderColor: colors.border, backgroundColor: colors.background }]} onPress={onClose}>
            <Text style={[s.footerBtnLabel, { color: colors.foreground }]}>Cancel</Text>
          </Pressable>
          <Pressable
            testID="rent-send-request"
            style={[s.footerBtn, { backgroundColor: PRIMARY, borderColor: "transparent", opacity: sending || (needsAck && !acknowledged) ? 0.5 : 1 }]}
            onPress={handleSend}
            disabled={sending || (needsAck && !acknowledged)}
            accessibilityState={{ disabled: sending || (needsAck && !acknowledged) }}
          >
            {sending ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <>
                <Feather name="send" size={14} color="#fff" />
                <Text style={[s.footerBtnLabel, { color: "#fff" }]}>Send Request</Text>
              </>
            )}
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.5)" },
  sheet: { position: "absolute", bottom: 0, left: 0, right: 0, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: "92%", overflow: "hidden" },
  handle: { width: 36, height: 4, borderRadius: 2, alignSelf: "center", marginTop: 10, marginBottom: 4 },
  header: { paddingHorizontal: H_PAD, paddingTop: 4, paddingBottom: 10 },
  title: { fontSize: 17, fontFamily: "Inter_700Bold", lineHeight: 22 },
  body: { paddingHorizontal: H_PAD, paddingTop: 4, paddingBottom: 16, gap: 16 },
  dateLabelRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  dateLabelLeft: { flexDirection: "row", alignItems: "center", gap: 4 },
  dateLabelText: { fontSize: 13, fontFamily: "Inter_500Medium" },
  dateRow: { flexDirection: "row", gap: 10 },
  datePressable: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 10, paddingHorizontal: 11, paddingVertical: 12 },
  datePressableText: { fontSize: 13, fontFamily: "Inter_400Regular", flex: 1 },
  calendarWrap: { borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 4 },
  bookedBox: { borderWidth: 1, borderColor: "#fcd34d", backgroundColor: "#fffbeb", borderRadius: 8, padding: 10, gap: 3 },
  bookedTitle: { fontSize: 11, fontFamily: "Inter_600SemiBold", color: "#92400e" },
  bookedRange: { fontSize: 11, fontFamily: "Inter_400Regular", color: "#b45309" },
  bookedConflict: { fontSize: 11, fontFamily: "Inter_600SemiBold", color: "#dc2626", marginTop: 4 },
  grayCard: { borderWidth: 1, borderRadius: 10, padding: 12 },
  cardTitle: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  innerCard: { borderRadius: 8, padding: 10, gap: 6 },
  splitRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  totalRow: { borderTopWidth: 1, paddingTop: 6, marginTop: 2 },
  rowLeft: { flexDirection: "row", alignItems: "center", gap: 4 },
  rowLabel: { fontSize: 12, fontFamily: "Inter_400Regular" },
  rowValue: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  micro: { fontSize: 10, fontFamily: "Inter_400Regular" },
  depositBreakdown: { marginTop: 4, paddingTop: 8, borderTopWidth: 1, gap: 3 },
  chargeText: { fontSize: 10, fontFamily: "Inter_400Regular", lineHeight: 14 },
  checkboxRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  checkbox: { width: 16, height: 16, borderRadius: 3, borderWidth: 1.5, alignItems: "center", justifyContent: "center", marginTop: 1, flexShrink: 0 },
  checkboxLabel: { fontSize: 11, fontFamily: "Inter_400Regular", flex: 1, lineHeight: 15 },
  noteLabelRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  noteLabel: { fontSize: 13, fontFamily: "Inter_500Medium" },
  noteCounter: { fontSize: 11, fontFamily: "Inter_400Regular" },
  msgInput: { borderRadius: 10, borderWidth: 1, padding: 12, fontSize: 14, fontFamily: "Inter_400Regular", minHeight: 80 },
  errorBanner: { marginHorizontal: H_PAD, marginTop: 10, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: "#dc2626", borderRadius: 10, flexDirection: "row", alignItems: "flex-start", gap: 8 },
  errorText: { flex: 1, fontSize: 13, lineHeight: 18, fontFamily: "Inter_600SemiBold" },
  footer: { flexDirection: "row", gap: 10, padding: 16, borderTopWidth: 1 },
  footerBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 13, borderRadius: 10, borderWidth: 1 },
  footerBtnLabel: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
});
