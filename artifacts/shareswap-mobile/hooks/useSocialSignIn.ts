import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import { Alert, Platform } from "react-native";
import { LAST_AUTH_METHOD_KEY, useAuth } from "@/context/AuthContext";
import { registerPushToken } from "@/hooks/usePushNotifications";
import { BASE_URL, apiRequest } from "@/lib/api";
import { APPLE_USER_KEY, AppleSignInCancelled, appleSignInAvailable, requestAppleCredential } from "@/lib/appleSignIn";
import { parseAppleRedirect, parseGoogleRedirect } from "@/lib/appleRedirect";
import { forgetAppleName, withKeptAppleName } from "@/lib/appleNameKeep";
import { REFERRAL_NOT_FOUND_MESSAGE } from "@/lib/referralCopy";

/**
 * Continue with Apple and Continue with Google, for the sign-in screen and the sign-up screen alike. Both end the same way: the person
 * is signed in, and a new account is asked for the Terms and their age by the blocking screen that follows (the server decides).
 * `referralCode` goes with the sign-in (Apple's sheet on iOS, the browser flows). When the server says it belongs to nobody,
 * `onReferralNotFound` is called (the sign-up screen shows "Referral code not found"); without it an alert says so.
 */
export function useSocialSignIn(referralCode: string = "", onReferralNotFound?: () => void) {
  const { setUserData } = useAuth();
  const [loading, setLoading] = useState(false);
  const referralNotFound = () => (onReferralNotFound ? onReferralNotFound() : Alert.alert("Sign-in failed", REFERRAL_NOT_FOUND_MESSAGE));
  // Apple sent no name (a private relay address): the server holds the verified sign-in and the person is asked for a first and last name.
  const [nameNeeded, setNameNeeded] = useState(false);
  const pendingAppleUser = useRef<string | null>(null);
  const [lastAuthMethod, setLastAuthMethod] = useState<"google" | "apple" | "email" | null>(null);
  // Sign in with Apple: Apple's sheet on iOS (when the device supports it); the browser redirect flow on Android and the web.
  const [appleAvailable, setAppleAvailable] = useState(Platform.OS !== "ios");

  // Read the previously used sign-in method so we can highlight it.
  useEffect(() => {
    AsyncStorage.getItem(LAST_AUTH_METHOD_KEY)
      .then((val) => {
        if (val === "google" || val === "apple" || val === "email") setLastAuthMethod(val);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    appleSignInAvailable().then((ok) => {
      if (active && ok) setAppleAvailable(true);
    });
    return () => {
      active = false;
    };
  }, []);

  /** Apple (or Google) confirmed an account that is deactivated: ask, then redeem the token to bring it back. */
  async function offerReactivation(token: string): Promise<boolean> {
    const confirmed = await new Promise<boolean>((resolve) =>
      Alert.alert(
        "Account deactivated",
        "Your account is deactivated and your listings are hidden. Reactivate it now?",
        [
          { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
          { text: "Reactivate", onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      ),
    );
    if (!confirmed) return false;
    const resp = await apiRequest("POST", "/api/auth/oauth-reactivate", { token });
    const reactivated = await resp.json();
    if (!reactivated?.user?.id) throw new Error("Unable to reactivate your account. Please try again.");
    setUserData(reactivated.user);
    return true;
  }

  async function handleAppleLogin() {
    if (Platform.OS === "web") {
      window.location.href = `${BASE_URL}/api/auth/apple/start`;
      return;
    }
    setLoading(true);
    try {
      let signedIn: boolean;
      let appleUser: string | null = null;
      if (Platform.OS === "ios") {
        const { appleUser: credentialUser, ...credential } = await requestAppleCredential();
        // Apple names a person only the first time: keep what it sent so a retry of a lost first attempt does not ask for the name.
        const payload = await withKeptAppleName(credential, credentialUser);
        appleUser = credentialUser;
        pendingAppleUser.current = credentialUser;
        const ref = referralCode.trim();
        const resp = await apiRequest("POST", "/api/auth/apple/native", ref ? { ...payload, ref } : payload);
        const body = await resp.json();
        if (body?.reactivate && typeof body.token === "string") {
          signedIn = await offerReactivation(body.token);
        } else if (body?.id) {
          setUserData(body);
          signedIn = true;
        } else {
          throw new Error("Unable to verify your sign-in. Please try again.");
        }
      } else {
        // Android has no native Apple sheet: the server's redirect flow runs in the system browser and returns here.
        const redirectUri = Linking.createURL("/");
        const ref = referralCode.trim() ? `&ref=${encodeURIComponent(referralCode.trim())}` : "";
        const startUrl = `${BASE_URL}/api/auth/apple/start?platform=native&redirect_uri=${encodeURIComponent(redirectUri)}${ref}`;
        const result = await WebBrowser.openAuthSessionAsync(startUrl, redirectUri);
        if (result.type !== "success") return;
        const outcome = parseAppleRedirect(result.url);
        if (outcome.kind === "cancelled") return;
        if (outcome.kind === "referral_not_found") return referralNotFound();
        if (outcome.kind === "error") throw new Error(outcome.message);
        if (outcome.kind === "reactivate") {
          signedIn = await offerReactivation(outcome.token);
        } else {
          const resp = await apiRequest("POST", "/api/auth/exchange-token", { token: outcome.token });
          const userData = await resp.json();
          if (!userData?.id) throw new Error("Unable to verify your sign-in. Please try again.");
          setUserData(userData);
          signedIn = true;
        }
      }
      if (!signedIn) return;
      await forgetAppleName();
      await AsyncStorage.setItem(LAST_AUTH_METHOD_KEY, "apple");
      if (appleUser) await AsyncStorage.setItem(APPLE_USER_KEY, appleUser);
      registerPushToken().catch(() => {});
    } catch (err: unknown) {
      if (err instanceof AppleSignInCancelled) return;
      if ((err as { code?: string })?.code === "REFERRAL_CODE_NOT_FOUND") return referralNotFound();
      if ((err as { code?: string })?.code === "APPLE_NAME_REQUIRED") {
        setNameNeeded(true);
        return;
      }
      const msg = err instanceof Error ? err.message : "Apple sign-in failed.";
      Alert.alert("Sign-in failed", msg);
    } finally {
      setLoading(false);
    }
  }

  /**
   * The name form: finishes the sign-up the server is holding. Returns the sentence to show under the form when it did not work, or null
   * when the person is now signed in.
   */
  async function submitAppleName(firstName: string, lastName: string): Promise<string | null> {
    try {
      const resp = await apiRequest("POST", "/api/auth/apple/complete-name", { firstName: firstName.trim(), lastName: lastName.trim() });
      const body = await resp.json();
      if (!body?.id) return "Unable to finish signing up. Please try again.";
      setUserData(body);
      setNameNeeded(false);
      await forgetAppleName();
      await AsyncStorage.setItem(LAST_AUTH_METHOD_KEY, "apple");
      if (pendingAppleUser.current) await AsyncStorage.setItem(APPLE_USER_KEY, pendingAppleUser.current);
      registerPushToken().catch(() => {});
      return null;
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === "REFERRAL_CODE_NOT_FOUND") {
        setNameNeeded(false);
        referralNotFound();
        return null;
      }
      if (code === "APPLE_SIGN_IN_EXPIRED") {
        setNameNeeded(false);
        Alert.alert("Sign-in expired", "That took too long. Please tap Continue with Apple again.");
        return null;
      }
      return err instanceof Error && err.message ? err.message : "Unable to finish signing up. Please try again.";
    }
  }

  async function handleGoogleLogin() {
    if (Platform.OS === "web") {
      window.location.href = `${BASE_URL}/api/auth/google${referralCode.trim() ? `?ref=${encodeURIComponent(referralCode.trim())}` : ""}`;
    } else {
      const redirectUri = Linking.createURL("/");
      const ref = referralCode.trim() ? `&ref=${encodeURIComponent(referralCode.trim())}` : "";
      const googleUrl = `${BASE_URL}/api/auth/google?platform=native&redirect_uri=${encodeURIComponent(redirectUri)}${ref}`;
      setLoading(true);
      try {
        const result = await WebBrowser.openAuthSessionAsync(googleUrl, redirectUri);
        if (result.type === "success") {
          // The server encodes a one-time token in the deep-link URL because
          // the OAuth session cookie lives in the in-app browser's isolated
          // cookie jar and never reaches the native app's fetch credential
          // store.  We extract the token and exchange it via a normal fetch
          // call so the session cookie is set in the right jar.
          const url = result.url;
          const redirect = parseGoogleRedirect(url);
          if (redirect.referralNotFound) return referralNotFound();
          if (redirect.reactivate && redirect.token) {
            // Google confirmed the account, but it is deactivated: offer to bring it back.
            const reactivateToken = redirect.token;
            const confirmed = await new Promise<boolean>((resolve) =>
              Alert.alert(
                "Account deactivated",
                "Your account is deactivated and your listings are hidden. Reactivate it now?",
                [
                  { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
                  { text: "Reactivate", onPress: () => resolve(true) },
                ],
                { cancelable: true, onDismiss: () => resolve(false) },
              ),
            );
            if (!confirmed) return;
            const resp = await apiRequest("POST", "/api/auth/google-reactivate", { token: reactivateToken });
            const reactivated = await resp.json();
            if (!reactivated?.user?.id) throw new Error("Unable to reactivate your account. Please try again.");
            setUserData(reactivated.user);
          } else if (redirect.token) {
            // Exchange the one-time token for a session cookie via a regular
            // native fetch call. The response body is the user object — we set
            // it directly so the app knows the user is logged in before
            // navigating (avoids a race where refetchUser sees 401 while the
            // cookie is still propagating through the native cookie jar).
            const resp = await apiRequest("POST", "/api/auth/exchange-token", {
              token: redirect.token,
            });
            const userData = await resp.json();
            if (userData?.id) {
              setUserData(userData);
            } else {
              throw new Error("Unable to verify your sign-in. Please try again.");
            }
          } else {
            throw new Error("Unable to verify your sign-in. Please try again.");
          }
          await AsyncStorage.setItem(LAST_AUTH_METHOD_KEY, "google");
          // Register push token after Google OAuth — mirrors what login() and
          // register() do so no auth path is left uncovered.
          registerPushToken().catch(() => {});
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Google sign-in failed.";
        Alert.alert("Sign-in failed", msg);
      } finally {
        setLoading(false);
      }
    }
  }

  return {
    loading,
    appleAvailable,
    lastAuthMethod,
    handleAppleLogin,
    handleGoogleLogin,
    /** The "what's your name" form for a new Apple account Apple gave no name for. */
    appleName: { visible: nameNeeded, submit: submitAppleName, cancel: () => setNameNeeded(false) },
  };
}
