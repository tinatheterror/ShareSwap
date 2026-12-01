import { Feather } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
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
import { resumeDestination } from "@/lib/sessionNavigation";
import { ApiEnvironmentLabel } from "@/components/ApiEnvironmentLabel";
import { SocialSignInButtons } from "@/components/SocialSignInButtons";
import { useSocialSignIn } from "@/hooks/useSocialSignIn";

export default function LoginScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user, login } = useAuth();
  const params = useLocalSearchParams<{ session_expired?: string; returnTo?: string; returnUserId?: string; email?: string }>();

  useEffect(() => {
    if (user) router.replace(resumeDestination(params.returnTo, params.returnUserId, user.id) as never);
  }, [user, router, params.returnTo, params.returnUserId]);

  const sessionExpired = params.session_expired === "1";

  // Arriving from sign-up with an address that already has an account: the email form is open with the address filled in.
  const [showEmailForm, setShowEmailForm] = useState(!!params.email);
  const [username, setUsername] = useState(params.email ?? "");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showReferral, setShowReferral] = useState(false);
  const [referralCode, setReferralCode] = useState("");
  const social = useSocialSignIn(referralCode);

  async function handleLogin() {
    if (!username.trim() || !password.trim()) {
      setLoginError("Please enter your email and password.");
      return;
    }
    setLoginError("");
    setLoading(true);
    try {
      await login(username.trim(), password);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Login failed. Please try again.";
      setLoginError(msg);
    } finally {
      setLoading(false);
    }
  }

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
            Sign in and discover a world of shared resources
          </Text>

          <SocialSignInButtons
            appleAvailable={social.appleAvailable}
            lastAuthMethod={social.lastAuthMethod}
            disabled={loading || social.loading}
            onApple={social.handleAppleLogin}
            onGoogle={social.handleGoogleLogin}
          />

          {!showEmailForm ? (
            <Pressable onPress={() => setShowEmailForm(true)}>
              <Text style={[styles.emailLink, { color: colors.primaryForeground }]}>
                Continue with Email
              </Text>
            </Pressable>
          ) : (
            <View style={styles.emailForm}>
              <View
                style={[
                  styles.inputWrapper,
                  { backgroundColor: colors.muted, borderColor: colors.border },
                ]}
              >
                <Feather name="user" size={15} color={colors.mutedForeground} />
                <TextInput
                  style={[styles.input, { color: colors.foreground }]}
                  placeholder="Email"
                  placeholderTextColor={colors.mutedForeground}
                  value={username}
                  onChangeText={(value) => { setUsername(value); setLoginError(""); }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="next"
                />
              </View>
              <View
                style={[
                  styles.inputWrapper,
                  { backgroundColor: colors.muted, borderColor: colors.border },
                ]}
              >
                <Feather name="lock" size={15} color={colors.mutedForeground} />
                <TextInput
                  style={[styles.input, { color: colors.foreground }]}
                  placeholder="Password"
                  placeholderTextColor={colors.mutedForeground}
                  value={password}
                  onChangeText={(value) => { setPassword(value); setLoginError(""); }}
                  secureTextEntry={!showPassword}
                  returnKeyType="done"
                  onSubmitEditing={handleLogin}
                />
                <Pressable onPress={() => setShowPassword((v) => !v)}>
                  <Feather
                    name={showPassword ? "eye-off" : "eye"}
                    size={15}
                    color={colors.mutedForeground}
                  />
                </Pressable>
              </View>
              {!!loginError && (
                <Text accessibilityRole="alert" style={styles.loginError}>
                  {loginError}
                </Text>
              )}
              <Pressable
                style={({ pressed }) => [
                  styles.signInBtn,
                  { backgroundColor: colors.primaryForeground, opacity: pressed || loading ? 0.85 : 1 },
                ]}
                onPress={handleLogin}
                disabled={loading}
              >
                {loading ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <Text style={[styles.signInBtnText, { color: "#ffffff" }]}>Sign In</Text>
                )}
              </Pressable>

              <Pressable
                style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, alignSelf: "center" }]}
                onPress={() => router.push("/forgot-password" as never)}
                hitSlop={8}
              >
                <Text style={[styles.forgotLink, { color: colors.primaryForeground }]}>
                  Forgot password?
                </Text>
              </Pressable>

              <Pressable
                style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, alignSelf: "center" }]}
                onPress={() => router.push("/register" as never)}
                hitSlop={8}
              >
                <Text style={[styles.forgotLink, { color: colors.primaryForeground, fontFamily: "Inter_700Bold" }]}>
                  New to ShareSwap? Create an account
                </Text>
              </Pressable>
            </View>
          )}

          <View style={[styles.divider, { backgroundColor: "rgba(0,35,25,0.25)" }]} />

          <Pressable
            style={styles.referralRow}
            onPress={() => setShowReferral((v) => !v)}
          >
            <Feather name="user" size={16} color={colors.primaryForeground} />
            <Text style={[styles.referralLink, { color: colors.primaryForeground }]}>
              Have a referral code?
            </Text>
          </Pressable>

          {showReferral && (
            <View
              style={[
                styles.inputWrapper,
                { backgroundColor: colors.muted, borderColor: colors.border, marginTop: -4 },
              ]}
            >
              <Feather name="tag" size={15} color={colors.mutedForeground} />
              <TextInput
                style={[styles.input, { color: colors.foreground }]}
                placeholder="Enter referral code"
                placeholderTextColor={colors.mutedForeground}
                value={referralCode}
                onChangeText={setReferralCode}
                autoCapitalize="characters"
                autoCorrect={false}
              />
            </View>
          )}

          <View style={styles.trustRow}>
            <Feather name="lock" size={15} color={colors.primaryForeground} style={{ marginTop: 2.5 }} />
            <Text style={[styles.trustText, { color: colors.primaryForeground }]}>
              Your identity helps keep ShareSwap safe and honest.
            </Text>
          </View>
        </View>
      </ScrollView>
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
