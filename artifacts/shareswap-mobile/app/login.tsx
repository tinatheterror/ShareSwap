import { Feather } from "@expo/vector-icons";
import { AppleNamePrompt } from "@/components/AppleNamePrompt";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { leaveAuthSheets, resumeDestination } from "@/lib/sessionNavigation";
import { ApiEnvironmentLabel } from "@/components/ApiEnvironmentLabel";
import { SocialSignInButtons } from "@/components/SocialSignInButtons";
import { useSocialSignIn } from "@/hooks/useSocialSignIn";
import { useReferralCodeCheck } from "@/hooks/useReferralCodeCheck";
import { REFERRAL_NOT_FOUND_MESSAGE } from "@/lib/referralCopy";

export default function LoginScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const params = useLocalSearchParams<{ session_expired?: string; returnTo?: string; returnUserId?: string }>();

  useEffect(() => {
    if (user) leaveAuthSheets(router, resumeDestination(params.returnTo, params.returnUserId, user.id));
  }, [user, router, params.returnTo, params.returnUserId]);

  const sessionExpired = params.session_expired === "1";

  const [showReferral, setShowReferral] = useState(false);
  const [referralCode, setReferralCode] = useState("");
  // "Referral code not found": Apple or Google sign-in refused a code that belongs to nobody. Said under the field, which is opened if closed.
  const [referralError, setReferralError] = useState<string | null>(null);
  // Said as soon as the typed code is known to belong to nobody, before Apple or Google is used. It never stops a tap: someone who already
  // has an account is signed in whatever code is typed (the server ignores it), and a new account is refused by the server.
  const codeNotFound = useReferralCodeCheck(referralCode);
  const shownReferralError = referralError ?? (codeNotFound ? REFERRAL_NOT_FOUND_MESSAGE : null);
  const social = useSocialSignIn(referralCode, () => {
    setShowReferral(true);
    setReferralError(REFERRAL_NOT_FOUND_MESSAGE);
  });

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: "#f1f5f9" }}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 32 },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Image
          source={require("@/assets/images/shareswap-full-logo.png")}
          style={styles.logo}
          resizeMode="contain"
        />

        <ApiEnvironmentLabel />

        <View style={styles.card}>
          {sessionExpired && (
            <View style={[styles.sessionBanner, { backgroundColor: "#fff7ed", borderColor: "#fdba74" }]}>
              <Feather name="clock" size={15} color="#ea580c" />
              <Text style={styles.sessionBannerText}>
                Your session expired — please sign in again.
              </Text>
            </View>
          )}

          <Text style={[styles.heading, { color: colors.primaryForeground }]}>
            Discover a world of shared resources
          </Text>

          <SocialSignInButtons
            appleAvailable={social.appleAvailable}
            lastAuthMethod={social.lastAuthMethod}
            disabled={social.loading}
            onApple={social.handleAppleLogin}
            onGoogle={social.handleGoogleLogin}
          />

          {/* The code typed below goes with the person to the email page, which shows it filled in (a code typed only here used to be lost). */}
          <Pressable
            testID="login-continue-email"
            onPress={() => {
              const ref = referralCode.trim();
              router.push((ref ? { pathname: "/register", params: { ref } } : "/register") as never);
            }}
          >
            <Text style={[styles.emailLink, { color: colors.primaryForeground }]}>
              Continue with Email
            </Text>
          </Pressable>

          <View style={[styles.divider, { backgroundColor: "rgba(0,35,25,0.25)" }]} />

          <Pressable
            testID="login-referral-toggle"
            style={styles.referralRow}
            onPress={() => setShowReferral((v) => !v)}
          >
            <Feather name="user" size={16} color={colors.primaryForeground} />
            <Text style={[styles.referralLink, { color: colors.primaryForeground }]}>
              Joining with a referral code?
            </Text>
          </Pressable>

          {showReferral && (
            <View
              style={[
                styles.inputWrapper,
                { backgroundColor: colors.muted, borderColor: shownReferralError ? "#dc2626" : colors.border, marginTop: -4 },
              ]}
            >
              <Feather name="tag" size={15} color={colors.mutedForeground} />
              <TextInput
                testID="login-referral-input"
                style={[styles.input, { color: colors.foreground }]}
                placeholder="Enter referral code"
                placeholderTextColor={colors.mutedForeground}
                value={referralCode}
                onChangeText={(value) => { setReferralCode(value); setReferralError(null); }}
                autoCapitalize="characters"
                autoCorrect={false}
              />
            </View>
          )}
          {showReferral && shownReferralError ? (
            <Text testID="login-referral-error" accessibilityRole="alert" style={styles.referralError}>{shownReferralError}</Text>
          ) : null}

          <View style={styles.trustRow}>
            <Feather name="lock" size={15} color={colors.primaryForeground} style={{ marginTop: 2.5 }} />
            <Text style={[styles.trustText, { color: colors.primaryForeground }]}>
              Your identity helps keep ShareSwap safe and honest.
            </Text>
          </View>
        </View>
      </ScrollView>
      {social.appleName ? <AppleNamePrompt visible={social.appleName.visible} onSubmit={social.appleName.submit} onCancel={social.appleName.cancel} /> : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flexGrow: 1,
    paddingHorizontal: 20,
    alignItems: "center",
    gap: 24,
  },
  logo: {
    width: 240,
    height: 60,
  },
  card: {
    width: "100%",
    backgroundColor: "#0DCEA1",
    borderRadius: 20,
    padding: 24,
    gap: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 12,
    elevation: 3,
  },
  heading: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
    lineHeight: 28,
    marginBottom: 4,
  },
  sessionBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  sessionBannerText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: "#ea580c",
    flex: 1,
  },
  emailLink: {
    fontSize: 15,
    fontFamily: "Inter_500Medium",
    textAlign: "center",
    textDecorationLine: "underline",
  },
  emailForm: {
    gap: 10,
  },
  loginError: {
    color: "#b91c1c",
    fontSize: 13,
    fontFamily: "Inter_500Medium",
  },
  inputWrapper: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  input: {
    flex: 1,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
  },
  signInBtn: {
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: "center",
    marginTop: 2,
  },
  signInBtnText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  divider: {
    height: 1,
    width: "100%",
  },
  referralError: { color: "#7f1d1d", fontSize: 13, fontFamily: "Inter_600SemiBold", textAlign: "center", marginTop: -6 },
  referralRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  referralLink: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    textDecorationLine: "underline",
  },
  forgotLink: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    textDecorationLine: "underline",
    textAlign: "center",
  },
  trustRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  trustText: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: "Inter_500Medium",
    flex: 1,
  },
});
