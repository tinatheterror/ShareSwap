import React, { useState, useRef, useEffect } from "react";
import { OWNER_CODE_WAITING_FOR_HOLD } from "@/lib/depositCopy";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { markOwnConfirm } from "@/hooks/useRequestChangeHaptics";
import { useColors } from "@/hooks/useColors";
import { apiGet, apiPost } from "@/lib/api";
import { inPersonDepositReminder } from "@/lib/depositCopy";
import { holdsEnabled } from "@/lib/holdsFlag";

interface HandoffSheetProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: () => void;
  requestId: number;
  userRole: "owner" | "borrower";
  itemName: string;
  requestType?: string;
  deliveryMethod?: string | null;
  pinExpiresAt?: string | null;
  pinUsed?: boolean;
  /** Borrow with the deposit exchanged in person: both people are reminded to swap it before the code. */
  inPersonDeposit?: boolean;
  /** The request's agreed trust deposit (after any trust-score discount), named in the in-person reminder. */
  depositAmount?: number | string | null;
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

export function HandoffSheet({
  visible,
  onClose,
  onSuccess,
  requestId,
  userRole,
  itemName,
  requestType = "BORROW",
  deliveryMethod,
  pinExpiresAt,
  pinUsed,
  inPersonDeposit = false,
  depositAmount = null,
}: HandoffSheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();

  const [pinDigits, setPinDigits] = useState(["", "", "", ""]);
  const [borrowerView, setBorrowerView] = useState<BorrowerView>("pin");
  const [attemptsRemaining, setAttemptsRemaining] = useState<number | null>(null);
  const [ownerPin, setOwnerPin] = useState<{ pin: string | null; pinUsed: boolean; expired: boolean; waitingForDeposit?: boolean; handoffNotYetOpen?: boolean; message?: string } | null>(null);
  const [ownerPinLoading, setOwnerPinLoading] = useState(false);
  const [ownerPinError, setOwnerPinError] = useState<string | null>(null);
  const [info, setInfo] = useState<HandoffInfo | null>(null);
  const [lockMinutes, setLockMinutes] = useState<number | null>(null);
  const ownerName = info?.otherName || "the owner";
  // Not open yet: "Handoff opens Dec 7." replaces the code (owner) and the code entry (borrower). An unpaid deposit keeps its own message.
  const handoffNotOpenText = info?.handoffNotYetOpen ? (info.handoffNotOpenMessage || "Handoff opens soon.") : null;

  const ref0 = useRef<TextInput>(null);
  const ref1 = useRef<TextInput>(null);
  const ref2 = useRef<TextInput>(null);
  const ref3 = useRef<TextInput>(null);
  const inputRefs = [ref0, ref1, ref2, ref3];

  const isPinExpired = pinExpiresAt ? new Date(pinExpiresAt) < new Date() : false;
  const isCourier = deliveryMethod === "courier";

  useEffect(() => {
    if (visible) {
      setPinDigits(["", "", "", ""]);
      setBorrowerView(isPinExpired ? "expired" : "pin");
      setAttemptsRemaining(null);
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLockMinutes(null);
    apiGet<HandoffInfo>(`/api/requests/${requestId}/handoff-code-state`)
      .then((data) => {
        if (cancelled || !data) return;
        setInfo(data);
        if (data.locked) {
          setLockMinutes(data.minutesRemaining);
          setBorrowerView("rate_limited");
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [visible, requestId]);

  useEffect(() => {
    if (!visible || userRole !== "owner") return;

    let cancelled = false;
    setOwnerPin(null);
    setOwnerPinError(null);
    setOwnerPinLoading(true);

    apiGet<{ pin: string | null; pinUsed: boolean; expired: boolean }>(`/api/requests/${requestId}/handoff-pin`)
      .then((data) => {
        if (!cancelled) setOwnerPin(data);
      })
      .catch((error: any) => {
        if (!cancelled) setOwnerPinError(error?.message || "Could not load the Pickup PIN");
      })
      .finally(() => {
        if (!cancelled) setOwnerPinLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [visible, requestId, userRole]);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["/api/requests"] });
    qc.invalidateQueries({ queryKey: ["/api/user"] });
    qc.invalidateQueries({ queryKey: ["/api/messages"] });
    qc.invalidateQueries({ queryKey: ["/api/inbox"] });
  };

  const verifyPinMutation = useMutation({
    mutationFn: (pin: string) => apiPost(`/api/requests/${requestId}/verify-pin`, { pin }),
    onSuccess: () => {
      markOwnConfirm();
      invalidate();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onSuccess();
    },
    onError: (err: any) => {
      if (err?.code === "HANDOFF_NOT_OPEN") {
        // The server's answer wins over a screen that loaded before the day changed.
        setInfo((prev) => ({ ...(prev ?? { otherName: "", locked: false, lockedUntil: null, minutesRemaining: 0 }), handoffNotYetOpen: true, handoffNotOpenMessage: err.error ?? null }));
        setPinDigits(["", "", "", ""]);
      } else if (err?.rateLimited) {
        setLockMinutes(typeof err.minutesRemaining === "number" ? err.minutesRemaining : null);
        setBorrowerView("rate_limited");
        setPinDigits(["", "", "", ""]);
      } else if (err?.expired) {
        setBorrowerView("expired");
        setPinDigits(["", "", "", ""]);
      } else if (err?.incorrect) {
        setBorrowerView("wrong_pin");
        setAttemptsRemaining(err.attemptsRemaining ?? null);
        // Keep digits visible (user sees what they typed) — "Try again" clears them
      } else {
        setBorrowerView("wrong_pin");
      }
    },
  });

  const isProcessing = verifyPinMutation.isPending;

  const handleDigitChange = (i: number, val: string) => {
    const digit = val.replace(/\D/g, "").slice(-1);
    const next = [...pinDigits];
    next[i] = digit;
    setPinDigits(next);
    if (digit && i < 3) inputRefs[i + 1].current?.focus();
    if (next.every((d) => d !== "")) {
      verifyPinMutation.mutate(next.join(""));
    }
  };

  const handleKeyPress = (i: number, key: string) => {
    if (key === "Backspace" && !pinDigits[i] && i > 0) {
      inputRefs[i - 1].current?.focus();
    }
  };

  const resetPin = () => {
    setPinDigits(["", "", "", ""]);
    setBorrowerView("pin");
    setTimeout(() => ref0.current?.focus(), 50);
  };

  // ── OWNER view ─────────────────────────────────────────────────────────────
  if (userRole === "owner") {
    return (
      <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
        <Pressable style={ss.backdrop} onPress={onClose} />
        <View
          style={[ss.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 24 }]}
        >
          <View style={[ss.handle, { backgroundColor: colors.border }]} />
          <View style={ss.titleRow}>
            <Text style={ss.keyIcon}>🔑</Text>
            <Text style={[ss.title, { color: colors.foreground }]}>Pickup PIN</Text>
          </View>
          {inPersonDeposit && (
            <View testID="handoff-deposit-reminder" style={[ss.warnBox, { backgroundColor: "#fffbeb", borderColor: "#fde68a" }]}>
              <Text style={{ color: "#92400e", fontSize: 13, textAlign: "center", fontFamily: "Inter_500Medium" }}>{inPersonDepositReminder("owner", depositAmount)}</Text>
            </View>
          )}
          <View style={[ss.ownerCodeBox, { backgroundColor: "#eef2ff", borderColor: "#c7d2fe" }]}>
            {ownerPinLoading ? (
              <ActivityIndicator color="#4f46e5" />
            ) : ownerPinError ? (
              <Text style={{ color: "#b91c1c", fontSize: 13, textAlign: "center" }}>{ownerPinError}</Text>
            ) : ownerPin?.pin && !ownerPin.pinUsed ? (
              <>
                <Text style={ss.ownerCodeLabel}>PICKUP PIN</Text>
                <Text style={ss.ownerCode}>{ownerPin.pin}</Text>
              </>
            ) : ownerPin?.waitingForDeposit ? (
              <Text testID="handoff-code-waiting-for-deposit" style={{ color: "#92400e", fontSize: 13, textAlign: "center" }}>{ownerPin.message || (holdsEnabled() ? OWNER_CODE_WAITING_FOR_HOLD : "The Pickup PIN will be available once the borrower has paid.")}</Text>
            ) : ownerPin?.handoffNotYetOpen ? (
              <Text testID="handoff-not-open" style={{ color: "#92400e", fontSize: 14, fontFamily: "Inter_600SemiBold", textAlign: "center" }}>{ownerPin.message || handoffNotOpenText || "Handoff opens soon."}</Text>
            ) : ownerPin?.pinUsed ? (
              <Text style={{ color: "#047857", fontSize: 13, textAlign: "center" }}>This Pickup PIN has already been used.</Text>
            ) : ownerPin?.expired ? (
              <Text style={{ color: "#92400e", fontSize: 13, textAlign: "center" }}>This Pickup PIN has expired.</Text>
            ) : (
              <Text style={{ color: "#92400e", fontSize: 13, textAlign: "center" }}>No Pickup PIN is available for this request.</Text>
            )}
          </View>
          <Text style={[ss.footNote, { color: colors.mutedForeground }]}>
            You can show this in person or send it in chat once you've handed the item over.
          </Text>
          <Pressable
            style={[ss.btn, { borderColor: colors.border, marginTop: 4 }]}
            onPress={onClose}
            disabled={isProcessing}
          >
            <Text style={[ss.btnTxt, { color: colors.foreground }]}>Done</Text>
          </Pressable>
        </View>
      </Modal>
    );
  }

  // ── BORROWER PIN entry view (default) ──────────────────────────────────────
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <Pressable style={ss.backdrop} onPress={onClose} />
      <View
        style={[ss.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 24 }]}
      >
        <View style={[ss.handle, { backgroundColor: colors.border }]} />

        {/* Title row with key icon */}
        <View style={ss.titleRow}>
          <Text style={ss.keyIcon}>🔑</Text>
          <Text style={[ss.title, { color: colors.foreground }]}>{"Ask for the Pickup PIN"}</Text>
        </View>

        {!handoffNotOpenText && (
          <View testID="handoff-check-item-notice" style={[ss.warnBox, { backgroundColor: "#fffbeb", borderColor: "#fde68a" }]}>
            <Text style={{ color: "#92400e", fontSize: 13, textAlign: "center", fontFamily: "Inter_500Medium" }}>{CHECK_ITEM_NOTICE}</Text>
          </View>
        )}
        {inPersonDeposit && (
          <View testID="handoff-deposit-reminder" style={[ss.warnBox, { backgroundColor: "#fffbeb", borderColor: "#fde68a" }]}>
            <Text style={{ color: "#92400e", fontSize: 13, textAlign: "center", fontFamily: "Inter_500Medium" }}>{inPersonDepositReminder("borrower", depositAmount)}</Text>
          </View>
        )}

        {/* Before the handoff opens: when, in place of the code entry */}
        {handoffNotOpenText && (
          <View style={[ss.warnBox, { backgroundColor: "#fffbeb", borderColor: "#fde68a" }]}>
            <Text testID="handoff-not-open" style={{ color: "#92400e", fontSize: 14, fontFamily: "Inter_600SemiBold", textAlign: "center" }}>{handoffNotOpenText}</Text>
          </View>
        )}

        {/* PIN boxes — hidden when expired, rate-limited or not open yet */}
        {!handoffNotOpenText && borrowerView !== "expired" && borrowerView !== "rate_limited" && (
          <>
            <View style={ss.pinRow}>
              {pinDigits.map((digit, i) => (
                <TextInput
                  key={i}
                  ref={inputRefs[i]}
                  style={[
                    ss.pinBox,
                    {
                      borderColor:
                        borrowerView === "wrong_pin"
                          ? "#ef4444"
                          : digit
                          ? "#6366f1"
                          : colors.border,
                      backgroundColor:
                        borrowerView === "wrong_pin" ? "#fef2f2" : colors.muted,
                      color:
                        borrowerView === "wrong_pin" ? "#ef4444" : colors.foreground,
                    },
                  ]}
                  value={digit}
                  onChangeText={(val) => handleDigitChange(i, val)}
                  onKeyPress={({ nativeEvent }) => handleKeyPress(i, nativeEvent.key)}
                  keyboardType="number-pad"
                  maxLength={1}
                  textAlign="center"
                  editable={!isProcessing}
                  selectTextOnFocus
                />
              ))}
            </View>

            {verifyPinMutation.isPending ? (
              <View style={ss.centered}>
                <ActivityIndicator size="small" color="#6366f1" />
                <Text style={{ color: "#6366f1", fontSize: 13 }}>Checking PIN…</Text>
              </View>
            ) : borrowerView === "wrong_pin" ? (
              <View style={{ alignItems: "center", gap: 4 }}>
                <Text style={{ color: "#ef4444", fontFamily: "Inter_600SemiBold", fontSize: 13 }}>
                  That PIN didn't match.
                </Text>
                {attemptsRemaining !== null && attemptsRemaining <= 2 && (
                  <Text style={{ color: "#ef4444", fontSize: 12 }}>
                    {attemptsRemaining} attempt{attemptsRemaining !== 1 ? "s" : ""} remaining
                  </Text>
                )}
                <Pressable onPress={resetPin} style={{ marginTop: 2 }}>
                  <Text style={{ color: "#6366f1", fontSize: 13 }}>Try again</Text>
                </Pressable>
              </View>
            ) : (
              <Text style={{ color: colors.mutedForeground, fontSize: 12, textAlign: "center" }}>
                Only enter the Pickup PIN once you have the item.
              </Text>
            )}
          </>
        )}

        {/* Expired state */}
        {borrowerView === "expired" && (
          <View style={[ss.warnBox, { backgroundColor: "#fffbeb", borderColor: "#fde68a" }]}>
            <Text style={{ color: "#92400e", fontSize: 14, fontFamily: "Inter_600SemiBold", textAlign: "center" }}>
              This Pickup PIN has expired
            </Text>
            <Text style={{ color: "#b45309", fontSize: 12, textAlign: "center", marginTop: 2 }}>
              You can cancel this request from the chat.
            </Text>
          </View>
        )}

        {/* Rate limited state */}
        {borrowerView === "rate_limited" && (
          <View style={[ss.warnBox, { backgroundColor: "#fef2f2", borderColor: "#fecaca" }]}>
            <Text style={{ color: "#991b1b", fontSize: 14, fontFamily: "Inter_600SemiBold", textAlign: "center" }}>
              {lockMinutes !== null
                ? `Too many tries. Try again in ${lockMinutes} minute${lockMinutes === 1 ? "" : "s"}.`
                : "Too many tries. Try again later."}
            </Text>
          </View>
        )}

        <View style={{ gap: 10, marginTop: 4 }}>
          {borrowerView !== "expired" && borrowerView !== "rate_limited" && (
            <Pressable
              style={[ss.btn, { borderColor: colors.border }]}
              onPress={onClose}
              disabled={isProcessing}
            >
              <Text style={[ss.btnTxt, { color: colors.foreground }]}>Cancel</Text>
            </Pressable>
          )}
        </View>
      </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const ss = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 12,
    gap: 12,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 4,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  keyIcon: { fontSize: 16 },
  title: { fontSize: 17, fontFamily: "Inter_600SemiBold" },
  sub: { fontSize: 13, lineHeight: 18 },
  warnBox: { borderRadius: 10, padding: 12, borderWidth: 1, gap: 2 },
  ownerCodeBox: {
    minHeight: 118,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 18,
    gap: 6,
  },
  ownerCodeLabel: {
    color: "#4f46e5",
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 2,
  },
  ownerCode: {
    color: "#312e81",
    fontSize: 36,
    fontFamily: "Inter_700Bold",
    letterSpacing: 12,
    paddingLeft: 12,
  },
  btnRow: { flexDirection: "row", gap: 10 },
  btn: {
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  btnTxt: { fontSize: 14, fontFamily: "Inter_500Medium" },
  footNote: { fontSize: 11, textAlign: "center", marginTop: -4 },
  pinRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
    marginTop: 8,
    marginBottom: 4,
  },
  pinBox: {
    width: 56,
    height: 64,
    borderRadius: 12,
    borderWidth: 2,
    fontSize: 28,
    fontFamily: "Inter_700Bold",
  },
  centered: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 6,
  },
});
