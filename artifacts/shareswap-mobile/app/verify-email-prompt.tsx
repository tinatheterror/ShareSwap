/**
 * Post-registration email verification prompt.
 * Shown immediately after a new user registers so they know to check their inbox, and again when an action needs a verified email.
 */
import React from "react";
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator } from "react-native";
import { router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { resendLabel, useResendVerification } from "@/hooks/useResendVerification";

export default function VerifyEmailPromptScreen() {
  const resend = useResendVerification();
  const waiting = resend.sending || resend.secondsLeft > 0;

  function goHome() {
    router.replace("/(tabs)");
  }

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.card}>
        <Text style={styles.emoji}>✉️</Text>
        <Text style={styles.title}>Check your inbox</Text>
        <Text style={styles.body}>
          We sent a verification link to your email address. Tap it to confirm your account.
        </Text>
        <Text style={styles.body} testID="verify-prompt-copy">
          Verify your email to list, message or request items. You can browse right away.
        </Text>
        {resend.sent && resend.secondsLeft > 0 ? (
          <Text style={styles.note}>Verification email sent. Check your inbox (and spam folder).</Text>
        ) : null}
        {resend.error ? <Text accessibilityRole="alert" style={styles.error}>{resend.error}</Text> : null}
        <TouchableOpacity
          testID="verify-prompt-resend"
          style={[styles.secondaryButton, waiting && styles.disabled]}
          disabled={waiting}
          accessibilityState={{ disabled: waiting }}
          onPress={() => void resend.resend()}
        >
          {resend.sending ? <ActivityIndicator color="#0D9488" /> : <Text style={styles.secondaryButtonText}>{resendLabel(resend)}</Text>}
        </TouchableOpacity>
        <TouchableOpacity testID="verify-prompt-continue" style={styles.button} onPress={goHome}>
          <Text style={styles.buttonText}>Continue to ShareSwap</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f1f5f9",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  card: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    padding: 32,
    alignItems: "center",
    width: "100%",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 3,
  },
  emoji: {
    fontSize: 48,
    marginBottom: 16,
  },
  title: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    color: "#0f172a",
    marginBottom: 12,
    textAlign: "center",
  },
  body: {
    fontSize: 15,
    fontFamily: "Inter_400Regular",
    color: "#64748b",
    textAlign: "center",
    lineHeight: 22,
    marginBottom: 14,
  },
  note: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#0D9488", textAlign: "center", marginBottom: 10 },
  error: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#dc2626", textAlign: "center", marginBottom: 10 },
  button: {
    backgroundColor: "#0D9488",
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 32,
    width: "100%",
    alignItems: "center",
  },
  buttonText: {
    color: "#ffffff",
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  secondaryButton: {
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "#0D9488",
    paddingVertical: 13,
    paddingHorizontal: 32,
    width: "100%",
    alignItems: "center",
    marginBottom: 12,
  },
  secondaryButtonText: { color: "#0D9488", fontSize: 16, fontFamily: "Inter_600SemiBold" },
  disabled: { opacity: 0.6 },
});
