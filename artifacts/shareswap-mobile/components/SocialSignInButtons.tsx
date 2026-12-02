import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AppleSignInButton } from "@/components/AppleSignInButton";
import { GoogleLogo } from "@/components/ProviderLogos";

/** Continue with Apple and Continue with Google: the same two buttons on the sign-in screen and the sign-up screen. */
export function SocialSignInButtons({
  appleAvailable,
  lastAuthMethod,
  disabled,
  onApple,
  onGoogle,
  providers = ["apple", "google"],
}: {
  appleAvailable: boolean;
  lastAuthMethod: "google" | "apple" | "email" | null;
  disabled?: boolean;
  onApple: () => void;
  onGoogle: () => void;
  /** Which buttons to show: both on the sign-in screen, only the account's own provider on the email page. */
  providers?: ("apple" | "google")[];
}) {
  return (
    <>
      {appleAvailable && providers.includes("apple") && (
        <View style={styles.appleRow}>
          <AppleSignInButton onPress={onApple} disabled={disabled} />
          {lastAuthMethod === "apple" && (
            <View pointerEvents="none" style={[styles.lastUsedBadge, styles.appleBadge]}>
              <Text style={styles.lastUsedBadgeText}>Last used</Text>
            </View>
          )}
        </View>
      )}

      {providers.includes("google") && (
      <Pressable
        style={({ pressed }) => [
          styles.googleBtn,
          { backgroundColor: "#ffffff", opacity: pressed ? 0.88 : 1 },
          lastAuthMethod === "google" && styles.googleBtnHighlighted,
        ]}
        onPress={onGoogle}
      >
        <GoogleLogo size={20} />
        <Text style={[styles.googleBtnText, { color: "#000000" }]}>Continue with Google</Text>
        {lastAuthMethod === "google" && (
          <View style={styles.lastUsedBadge}>
            <Text style={styles.lastUsedBadgeText}>Last used</Text>
          </View>
        )}
      </Pressable>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  appleRow: { marginBottom: 8, width: "100%" },
  appleBadge: { position: "absolute", right: 12, top: 14 },
  googleBtn: {
    borderWidth: 1,
    borderColor: "#000000",
    borderRadius: 12,
    height: 48,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 8,
  },
  googleBtnHighlighted: {
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
    elevation: 4,
  },
  googleBtnText: { fontSize: 16, fontFamily: "Inter_600SemiBold" },
  lastUsedBadge: { backgroundColor: "#0DCEA1", borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2 },
  lastUsedBadgeText: { fontSize: 11, fontFamily: "Inter_500Medium", color: "#002319" },
});
