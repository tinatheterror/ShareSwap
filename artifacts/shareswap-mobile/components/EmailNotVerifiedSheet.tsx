import { Feather } from "@expo/vector-icons";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { resendLabel, useResendVerification } from "@/hooks/useResendVerification";
import { installAlertFilter } from "@/lib/alertFilter";
import { EMAIL_NOT_VERIFIED_TEXT, EMAIL_NOT_VERIFIED_TITLE, onEmailNotVerified } from "@/lib/emailNotVerified";

/** What every "verify your email first" refusal opens, wherever in the app it came from. Mounted once, in the root layout. */
export function EmailNotVerifiedSheet() {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const resend = useResendVerification();

  useEffect(() => {
    installAlertFilter();
    return onEmailNotVerified(() => setOpen(true));
  }, []);

  const waiting = resend.sending || resend.secondsLeft > 0;

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)} statusBarTranslucent>
      <Pressable style={styles.overlay} onPress={() => setOpen(false)}>
        <Pressable style={[styles.sheet, { backgroundColor: colors.card }]} onPress={() => {}} testID="email-not-verified-sheet">
          <View style={[styles.iconWrap, { backgroundColor: colors.primary }]}>
            <Feather name="mail" size={28} color="#fff" />
          </View>
          <Text style={[styles.title, { color: colors.foreground }]}>{EMAIL_NOT_VERIFIED_TITLE}</Text>
          <Text style={[styles.text, { color: colors.mutedForeground }]} testID="email-not-verified-text">{EMAIL_NOT_VERIFIED_TEXT}</Text>
          {resend.sent && resend.secondsLeft > 0 ? (
            <Text style={[styles.note, { color: colors.primary }]}>Verification email sent. Check your inbox (and spam folder).</Text>
          ) : null}
          {resend.error ? <Text accessibilityRole="alert" style={styles.error}>{resend.error}</Text> : null}
          <Pressable
            testID="email-not-verified-resend"
            accessibilityRole="button"
            accessibilityState={{ disabled: waiting }}
            disabled={waiting}
            onPress={() => void resend.resend()}
            style={({ pressed }) => [styles.primaryBtn, { backgroundColor: colors.primary, opacity: waiting ? 0.6 : pressed ? 0.85 : 1 }]}
          >
            {resend.sending ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>{resendLabel(resend)}</Text>}
          </Pressable>
          <Pressable
            testID="email-not-verified-close"
            accessibilityRole="button"
            onPress={() => setOpen(false)}
            style={({ pressed }) => [styles.closeBtn, { borderColor: colors.border, opacity: pressed ? 0.7 : 1 }]}
          >
            <Text style={[styles.closeText, { color: colors.mutedForeground }]}>Close</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center", alignItems: "center", paddingHorizontal: 20 },
  sheet: { width: "100%", maxWidth: 400, borderRadius: 20, padding: 24, alignItems: "center", gap: 12 },
  iconWrap: { width: 60, height: 60, borderRadius: 16, alignItems: "center", justifyContent: "center", marginBottom: 2 },
  title: { fontSize: 18, fontFamily: "Inter_700Bold", textAlign: "center" },
  text: { fontSize: 14, fontFamily: "Inter_400Regular", textAlign: "center", lineHeight: 21 },
  note: { fontSize: 13, fontFamily: "Inter_500Medium", textAlign: "center" },
  error: { fontSize: 13, fontFamily: "Inter_500Medium", textAlign: "center", color: "#dc2626" },
  primaryBtn: { width: "100%", height: 48, borderRadius: 12, alignItems: "center", justifyContent: "center", marginTop: 4 },
  primaryBtnText: { color: "#fff", fontSize: 15, fontFamily: "Inter_600SemiBold" },
  closeBtn: { width: "100%", height: 44, borderRadius: 12, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  closeText: { fontSize: 14, fontFamily: "Inter_500Medium" },
});
