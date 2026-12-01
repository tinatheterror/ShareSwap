import { Feather } from "@expo/vector-icons";
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { useResendVerification } from "@/hooks/useResendVerification";
import { needsEmailVerification } from "@/lib/verificationCapabilities";

/**
 * Mirrors the web's EmailVerificationBanner in navbar.tsx.
 * Shows only when the server lists "email" as missing for the current user.
 * Tapping "Resend" calls POST /api/auth/resend-verification.
 */
export function EmailVerificationBanner() {
  const { user } = useAuth();
  const colors = useColors();
  const { resend, sending, sent, error, secondsLeft } = useResendVerification();

  if (!user || !needsEmailVerification(user)) return null;

  const waiting = sending || secondsLeft > 0;

  return (
    <View style={[styles.banner, { backgroundColor: "#fffbeb", borderBottomColor: "#fde68a" }]}>
      <Feather name="mail" size={14} color="#d97706" style={styles.icon} />
      <Text style={styles.message} numberOfLines={2}>
        {sent && secondsLeft > 0
          ? "Verification email sent! Check your inbox."
          : error
          ? "Failed to send. Please try again."
          : "Please verify your email to access all features."}
      </Text>
      <Pressable
        onPress={() => void resend()}
        disabled={waiting}
        hitSlop={8}
        style={({ pressed }) => [styles.btn, { opacity: pressed || waiting ? 0.7 : 1 }]}
      >
        {sending ? (
          <ActivityIndicator size="small" color="#d97706" />
        ) : (
          <Text style={[styles.btnText, { color: colors.primary }]}>{secondsLeft > 0 ? `${secondsLeft}s` : "Resend"}</Text>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: 1,
  },
  icon: {
    marginRight: 8,
    flexShrink: 0,
  },
  message: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#92400e",
    lineHeight: 16,
  },
  btn: {
    marginLeft: 10,
    minWidth: 52,
    alignItems: "center",
  },
  btnText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
  },
});
