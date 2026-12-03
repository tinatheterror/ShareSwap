import { Feather } from "@expo/vector-icons";
import { AppleNamePrompt } from "@/components/AppleNamePrompt";
import { useRouter, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  Image,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/context/AuthContext";
import { apiPost } from "@/lib/api";
import { SocialSignInButtons } from "@/components/SocialSignInButtons";
import { useSocialSignIn } from "@/hooks/useSocialSignIn";
import { useReferralCodeCheck } from "@/hooks/useReferralCodeCheck";
import { useColors } from "@/hooks/useColors";
import { GUIDELINES_URL, openLegalLink, PRIVACY_URL, TERMS_URL } from "@/lib/legalLinks";
import { AgeFields, ageComplete, emptyAge, type AgeValue } from "@/components/AgeFields";
import { REFERRAL_NOT_FOUND_MESSAGE } from "@/lib/referralCopy";
import { leaveAuthSheets } from "@/lib/sessionNavigation";

const MIN_PASSWORD_LENGTH = 8;
const LOOKUP_FAILED_MESSAGE = "Something went wrong. Try again.";

type EmailLookup = { exists: boolean; hasPassword: boolean; providers: ("apple" | "google")[] };

export default function RegisterScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ ref?: string }>();
  const { register, login, user } = useAuth() as any;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [referralCode, setReferralCode] = useState(params.ref ?? "");
  const [showPassword, setShowPassword] = useState(false);
  // "Referral code not found": the server refused a code that belongs to nobody (here, or before Google or Apple).
  const [referralError, setReferralError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [age, setAge] = useState<AgeValue>(emptyAge);
  // Step one asks for email and password only. The sign-up fields open when that pair is not an existing account.
  const [isNewMember, setIsNewMember] = useState(false);
  const [loginError, setLoginError] = useState("");
  // What the server said about this address: whether it has an account, a password, and Apple or Google sign-in.
  const [lookup, setLookup] = useState<EmailLookup | null>(null);
  const social = useSocialSignIn(referralCode, () => setReferralError(REFERRAL_NOT_FOUND_MESSAGE));

  // Signing up with Apple or Google signs the person in without passing through the email form above, so leaving the sheets is
  // also done as soon as there is a signed-in user (the email paths call it too; doing it twice is harmless).
  useEffect(() => {
    if (user) leaveAuthSheets(router);
  }, [user, router]);
  // Checked as soon as the typing pauses, so a wrong code is flagged before the rest of the form is filled in. A valid code says nothing.
  const codeNotFound = useReferralCodeCheck(referralCode);
  const shownReferralError = referralError ?? (codeNotFound ? REFERRAL_NOT_FOUND_MESSAGE : null);
  const providerOnly = !!lookup?.exists && !lookup.hasPassword;
  const providerName = (p: "apple" | "google") => (p === "apple" ? "Apple" : "Google");

  async function handleContinue() {
    if (!email.trim()) {
      setLoginError("Please enter your email.");
      return;
    }
    if (!email.includes("@")) {
      setLoginError("Please enter a valid email address.");
      return;
    }
    setLoginError("");
    setLoading(true);
    try {
      // Ask first whether this address has an account: yes means log in, no means open the sign-up fields.
      let found: EmailLookup;
      try {
        found = await apiPost<EmailLookup>("/api/auth/email-exists", { email: email.trim().toLowerCase() });
      } catch {
        // Any failure of the lookup (404, 500, no network) says so plainly; it must not open or block sign-up.
        setLoginError(LOOKUP_FAILED_MESSAGE);
        return;
      }
      setLookup(found);
      if (!found.exists) {
        setIsNewMember(true);
        return;
      }
      // An Apple or Google account has no password: the page now offers that provider instead.
      if (!found.hasPassword) return;
      if (!password.trim()) {
        setLoginError("Please enter your password.");
        return;
      }
      await login(email.trim().toLowerCase(), password);
      leaveAuthSheets(router);
    } catch (err: unknown) {
      setLoginError(
        (err as { status?: number })?.status === 401
          ? "That password is not right. Try again, or use Forgot password."
          : err instanceof Error ? err.message : "Something went wrong. Please try again.",
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleRegister() {
    if (!firstName.trim() || !lastName.trim()) {
      Alert.alert("Missing fields", "Please enter your first and last name.");
      return;
    }
    if (!email.trim() || !password.trim()) {
      Alert.alert("Missing fields", "Please enter your email and password.");
      return;
    }
    if (!email.includes("@")) {
      Alert.alert("Invalid email", "Please enter a valid email address.");
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      Alert.alert("Weak password", `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (!ageComplete(age)) {
      Alert.alert("One more thing", "Please choose where you live and enter your date of birth.");
      return;
    }
    if (!acceptedTerms) {
      Alert.alert("One more thing", "Please agree to the Terms of Service and Community Guidelines to create an account.");
      return;
    }
    setLoading(true);
    try {
      await register({
        email: email.trim().toLowerCase(),
        password,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        referralCode: referralCode.trim() || undefined,
        acceptedTerms,
        dateOfBirth: age.dateOfBirth,
        region: age.region,
      });
      // Straight to the app: the sheets are dismissed so home is the root screen, then the location step comes up over it, then the
      // tour, and the "Verify your email" banner (with Resend) stays on the home screen throughout. See lib/firstRun.ts.
      leaveAuthSheets(router);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Registration failed. Please try again.";
      if ((err as { code?: string })?.code === "REFERRAL_CODE_NOT_FOUND") {
        setReferralError(REFERRAL_NOT_FOUND_MESSAGE);
        return;
      }
      if ((err as { code?: string })?.code === "EMAIL_ALREADY_REGISTERED") {
        // The email has an account and the password did not match it: back to step one.
        setIsNewMember(false);
        setLookup(null);
        setLoginError("That email already has an account. Enter its password to log in, or use Forgot password.");
        return;
      }
      Alert.alert("Registration failed", msg);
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

        <View style={styles.card}>
          <Text style={[styles.heading, { color: colors.foreground }]}>
            New here? Sign up. Already a member? Log in.
          </Text>

          {/* Email */}
          <View style={[styles.inputWrapper, { backgroundColor: colors.muted, borderColor: colors.border }]}>
            <Feather name="mail" size={15} color={colors.mutedForeground} />
            <TextInput
              style={[styles.input, { color: colors.foreground }]}
              placeholder="Email"
              placeholderTextColor={colors.mutedForeground}
              value={email}
              onChangeText={(value) => { setEmail(value); setLoginError(""); setIsNewMember(false); setLookup(null); }}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              returnKeyType="next"
            />
          </View>

          {/* Password: an Apple or Google account has none, so it is hidden for those */}
          {!providerOnly && (
          <View style={[styles.inputWrapper, { backgroundColor: colors.muted, borderColor: colors.border }]}>
            <Feather name="lock" size={15} color={colors.mutedForeground} />
            <TextInput
              style={[styles.input, { color: colors.foreground }]}
              placeholder="Password"
              placeholderTextColor={colors.mutedForeground}
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              returnKeyType="done"
              onSubmitEditing={isNewMember ? undefined : handleContinue}
            />
            <Pressable onPress={() => setShowPassword((v) => !v)}>
              <Feather name={showPassword ? "eye-off" : "eye"} size={15} color={colors.mutedForeground} />
            </Pressable>
          </View>

          )}

          {!providerOnly && password.length > 0 && password.length < MIN_PASSWORD_LENGTH && (
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>At least {MIN_PASSWORD_LENGTH} characters.</Text>
          )}

          {providerOnly && lookup && (
            <View style={{ gap: 12 }} testID="provider-only">
              <Text style={[styles.heading, { fontSize: 16, color: colors.foreground }]}>
                You signed up with {lookup.providers.map(providerName).join(" and ")}
              </Text>
              <SocialSignInButtons
                appleAvailable={social.appleAvailable}
                lastAuthMethod={social.lastAuthMethod}
                disabled={loading || social.loading}
                onApple={social.handleAppleLogin}
                onGoogle={social.handleGoogleLogin}
                providers={lookup.providers}
              />
            </View>
          )}

          {!!loginError && (
            <Text accessibilityRole="alert" testID="login-error" style={styles.fieldError}>{loginError}</Text>
          )}

          {providerOnly ? null : !isNewMember ? (
            <>
              <Pressable
                testID="continue-button"
                style={({ pressed }) => [styles.submitBtn, { backgroundColor: colors.primary, opacity: pressed || loading ? 0.85 : 1 }]}
                onPress={handleContinue}
                disabled={loading}
              >
                {loading ? (
                  <ActivityIndicator color={colors.primaryForeground} />
                ) : (
                  <Text style={[styles.submitBtnText, { color: colors.primaryForeground }]}>Continue</Text>
                )}
              </Pressable>
              {!!lookup?.exists && lookup.providers.map((provider) => (
                <Pressable
                  key={provider}
                  testID={`or-continue-${provider}`}
                  accessibilityRole="button"
                  onPress={provider === "apple" ? social.handleAppleLogin : social.handleGoogleLogin}
                  hitSlop={8}
                  style={{ alignSelf: "center" }}
                >
                  <Text style={[styles.switchText, { color: colors.primary, fontFamily: "Inter_600SemiBold" }]}>
                    Or continue with {providerName(provider)}
                  </Text>
                </Pressable>
              ))}
              <Pressable onPress={() => router.push("/forgot-password" as never)} hitSlop={8} style={{ alignSelf: "center" }}>
                <Text style={[styles.switchText, { color: colors.mutedForeground }]}>Forgot password?</Text>
              </Pressable>
            </>
          ) : (
            <>
              {/* First name */}
              <View style={[styles.inputWrapper, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                <Feather name="user" size={15} color={colors.mutedForeground} />
                <TextInput
                  testID="first-name-input"
                  style={[styles.input, { color: colors.foreground }]}
                  placeholder="First name"
                  placeholderTextColor={colors.mutedForeground}
                  value={firstName}
                  onChangeText={setFirstName}
                  autoCapitalize="words"
                  autoCorrect={false}
                  autoComplete="given-name"
                  returnKeyType="next"
                />
              </View>

              {/* Last name */}
              <View style={[styles.inputWrapper, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                <Feather name="user" size={15} color={colors.mutedForeground} />
                <TextInput
                  testID="last-name-input"
                  style={[styles.input, { color: colors.foreground }]}
                  placeholder="Last name"
                  placeholderTextColor={colors.mutedForeground}
                  value={lastName}
                  onChangeText={setLastName}
                  autoCapitalize="words"
                  autoCorrect={false}
                  autoComplete="family-name"
                  returnKeyType="next"
                />
              </View>
              <Text style={[styles.helper, { color: colors.mutedForeground }]} testID="last-name-helper">
                Neighbours only see your last initial.
              </Text>

              {/* Referral code: a labelled optional field, filled in when the app was opened from an invite link */}
              <View style={styles.fieldBlock}>
                <Text style={[styles.fieldLabel, { color: colors.foreground }]}>Referral code (optional)</Text>
                <View
                  style={[
                    styles.inputWrapper,
                    { backgroundColor: colors.muted, borderColor: shownReferralError ? "#dc2626" : colors.border },
                  ]}
                >
                  <Feather name="tag" size={15} color={colors.mutedForeground} />
                  <TextInput
                    testID="referral-code-input"
                    style={[styles.input, { color: colors.foreground }]}
                    placeholder="Enter referral code"
                    placeholderTextColor={colors.mutedForeground}
                    value={referralCode}
                    onChangeText={(value) => { setReferralCode(value); setReferralError(null); }}
                    autoCapitalize="characters"
                    autoCorrect={false}
                  />
                </View>
                {shownReferralError ? (
                  <Text testID="referral-error" accessibilityRole="alert" style={styles.fieldError}>{shownReferralError}</Text>
                ) : null}
              </View>

              {/* Age of majority where they live: checked by the server, birth date not kept. */}
              <AgeFields value={age} onChange={setAge} />

              {/* Agreement: explicit, and required before the account is created. */}
              <View style={styles.agreeRow}>
                <Pressable
                  testID="accept-terms-checkbox"
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: acceptedTerms }}
                  accessibilityLabel="I agree to the Terms of Service and Community Guidelines"
                  onPress={() => setAcceptedTerms((value) => !value)}
                  hitSlop={8}
                >
                  <Feather name={acceptedTerms ? "check-square" : "square"} size={22} color={acceptedTerms ? colors.primary : colors.mutedForeground} />
                </Pressable>
                <Text style={[styles.agreeText, { color: colors.mutedForeground }]}>
                  I agree to the{" "}
                  <Text style={styles.consentLink} accessibilityRole="link" onPress={() => openLegalLink(TERMS_URL)}>
                    Terms of Service
                  </Text>{" "}
                  and{" "}
                  <Text style={styles.consentLink} accessibilityRole="link" onPress={() => openLegalLink(GUIDELINES_URL)}>
                    Community Guidelines
                  </Text>
                  , including no tolerance for objectionable content or abusive people.
                </Text>
              </View>

              {/* Submit */}
              <Pressable
                testID="create-account-button"
                accessibilityState={{ disabled: loading || !acceptedTerms }}
                style={({ pressed }) => [
                  styles.submitBtn,
                  { backgroundColor: colors.primary, opacity: !acceptedTerms ? 0.5 : pressed || loading ? 0.85 : 1 },
                ]}
                onPress={handleRegister}
                disabled={loading || !acceptedTerms}
              >
                {loading ? (
                  <ActivityIndicator color={colors.primaryForeground} />
                ) : (
                  <Text style={[styles.submitBtnText, { color: colors.primaryForeground }]}>
                    Create Account
                  </Text>
                )}
              </Pressable>

              <Text style={[styles.consentText, { color: colors.mutedForeground }]}>
                How we handle your information is in our{" "}
                <Text style={styles.consentLink} accessibilityRole="link" onPress={() => openLegalLink(PRIVACY_URL)}>
                  Privacy Policy
                </Text>
                .
              </Text>

            </>
          )}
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
  logo: { width: 240, height: 60 },
  card: {
    width: "100%",
    backgroundColor: "#fff",
    borderRadius: 20,
    padding: 24,
    gap: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 12,
    elevation: 3,
  },
  fieldBlock: { gap: 6 },
  fieldLabel: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  fieldError: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#dc2626" },
  orText: { fontSize: 13, fontFamily: "Inter_500Medium", textAlign: "center" },
  helper: { fontSize: 12, lineHeight: 17, fontFamily: "Inter_400Regular", marginTop: -6 },
  duplicateBox: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, borderRadius: 12, borderWidth: 1, borderColor: "#fecaca", backgroundColor: "#fef2f2", padding: 12 },
  duplicateText: { flex: 1, fontSize: 13, lineHeight: 18, fontFamily: "Inter_500Medium", color: "#b91c1c" },
  duplicateLink: { fontSize: 14, fontFamily: "Inter_700Bold", textDecorationLine: "underline" },
  heading: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
    lineHeight: 28,
    marginBottom: 4,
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
  submitBtn: {
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: "center",
    marginTop: 2,
  },
  submitBtnText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  consentText: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    lineHeight: 18,
  },
  consentLink: { textDecorationLine: "underline" },
  agreeRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  agreeText: { flex: 1, fontSize: 13, lineHeight: 19, fontFamily: "Inter_400Regular" },
  divider: { height: 1, width: "100%" },
  switchText: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
  },
  trustRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  trustText: {
    fontSize: 14,
    fontFamily: "Inter_500Medium",
    flex: 1,
  },
});
