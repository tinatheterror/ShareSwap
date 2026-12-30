import React, { useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { apiPost } from "@/lib/api";
import { BORROWER_RETURN_PIN_TEXT, returnPinSupportMailto, type ReturnPinState } from "@/lib/returnPin";
import { useColors } from "@/hooks/useColors";

/** The borrower types the Return PIN to hand the item back. Never shows, stores or logs any PIN but the digits being typed. */
export function ReturnPinEntry({ requestId, state, onReturned }: {
  requestId: number;
  state: ReturnPinState;
  onReturned: (result: { inPerson: boolean; reportBy: string | null; message?: string }) => void;
}) {
  const colors = useColors();
  const [digits, setDigits] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supportLocked, setSupportLocked] = useState(state.supportLocked);
  const [lockMinutes, setLockMinutes] = useState(state.locked ? state.minutesRemaining : 0);
  const supportEmail = state.supportEmail;
  const mailto = returnPinSupportMailto(requestId, supportEmail);

  async function submit() {
    if (digits.length !== 4 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = await apiPost<{ inPerson?: boolean; reportBy?: string | null; message?: string }>(`/api/requests/${requestId}/return-pin/verify`, { pin: digits });
      setDigits("");
      onReturned({ inPerson: !!body?.inPerson, reportBy: body?.reportBy ?? null, message: body?.message });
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
  }

  return (
    <View testID="return-pin-entry" style={{ gap: 10 }}>
      <Text style={{ color: colors.foreground, fontSize: 14 }}>{BORROWER_RETURN_PIN_TEXT}</Text>
      {supportLocked ? (
        <View testID="return-pin-support-locked" style={ss.warn}>
          <Text style={ss.warnText}>Too many wrong tries. Please contact support to finish this return: {supportEmail}</Text>
        </View>
      ) : lockMinutes > 0 ? (
        <View testID="return-pin-locked" style={ss.warn}>
          <Text style={ss.warnText}>Too many tries. Try again in {lockMinutes} minute{lockMinutes === 1 ? "" : "s"}.</Text>
        </View>
      ) : (
        <>
          <TextInput
            testID="input-return-pin"
            value={digits}
            onChangeText={(t) => setDigits(t.replace(/\D/g, "").slice(0, 4))}
            keyboardType="number-pad"
            maxLength={4}
            placeholder="4-digit PIN"
            placeholderTextColor={colors.mutedForeground}
            accessibilityLabel="Return PIN"
            style={[ss.input, { color: colors.foreground, borderColor: colors.border }]}
          />
          {error ? <Text testID="return-pin-error" style={{ color: "#dc2626", fontSize: 13, fontFamily: "Inter_500Medium" }}>{error}</Text> : null}
          <Pressable
            testID="submit-return-pin"
            style={[ss.btn, { backgroundColor: "#2563eb", opacity: digits.length !== 4 || busy ? 0.5 : 1 }]}
            disabled={digits.length !== 4 || busy}
            onPress={() => void submit()}
          >
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ color: "#fff", fontFamily: "Inter_600SemiBold", fontSize: 14 }}>Return Item</Text>}
          </Pressable>
        </>
      )}
      <Pressable testID="link-cant-get-return-pin" accessibilityRole="link" onPress={() => void Linking.openURL(mailto)} style={{ alignItems: "center", paddingVertical: 4 }}>
        <Text style={{ color: "#1d4ed8", textDecorationLine: "underline", fontSize: 13 }}>Can't get the PIN?</Text>
      </Pressable>
    </View>
  );
}

const ss = StyleSheet.create({
  input: { borderWidth: 1, borderRadius: 10, paddingVertical: 12, textAlign: "center", fontSize: 24, letterSpacing: 10 },
  btn: { borderRadius: 10, paddingVertical: 12, alignItems: "center" },
  warn: { borderWidth: 1, borderColor: "#fde68a", backgroundColor: "#fffbeb", borderRadius: 10, padding: 10 },
  warnText: { color: "#92400e", fontSize: 13 },
});
