import AsyncStorage from "@react-native-async-storage/async-storage";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AppState, AppStateStatus, Platform } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost, onSessionExpired, onTermsAcceptanceRequired, setApiSession } from "@/lib/api";
import { getPushTokenForLogout, registerPushToken } from "@/hooks/usePushNotifications";
import { signInPurchases, signOutPurchases } from "@/lib/purchases";

const HAS_SESSION_KEY = "has_session";
export const LAST_AUTH_METHOD_KEY = "lastAuthMethod";

interface User {
  id: number;
  username: string;
  handle?: string;
  email: string;
  displayName?: string;
  bio?: string;
  avatarUrl?: string;
  trustScore?: number;
  trustLevel?: string;
  shareCoins?: number;
  location?: string;
  neighbourhood?: string;
  isVerified?: boolean;
  defaultCity?: string | null;
  defaultPostalCode?: string | null;
  locationRadius?: number | null;
  /** The centre of their postal area, set with the location by the server (numbers as text). */
  defaultLatitude?: string | null;
  defaultLongitude?: string | null;
  hasCompletedLocationSetup?: boolean;
  /** When they finished or skipped the first-run tour (the same flag the web uses); null until then. */
  onboardingTutorialCompletedAt?: string | null;
  emailVerified?: boolean;
  authProvider?: string;
  // Capability flags decided by the server; the app only reads them.
  canSwap?: boolean;
  canClaimGift?: boolean;
  canList?: boolean;
  canBorrow?: boolean;
  canRent?: boolean;
  missing?: ("email" | "id" | "card")[];
  // Decided by the server: the current Terms and Community Guidelines still have to be accepted.
  termsAcceptanceRequired?: boolean;
  /** AI features this person has agreed to send content to OpenAI for (see the server's ai-consent.ts). */
  aiConsents?: string[];
  /** True until the age of majority check has passed (date of birth and province/state, asked on the same screen as the Terms). */
  ageConfirmationRequired?: boolean;
  currentTermsVersion?: string;
  supportEmail?: string;
}

interface AuthContextValue {
  user: User | null;
  isLoading: boolean;
  sessionExpired: boolean;
  clearSessionExpired: () => void;
  login: (username: string, password: string) => Promise<void>;
  register: (opts: { email: string; password: string; firstName: string; lastName: string; referralCode?: string; acceptedTerms: boolean; dateOfBirth: string; region: string }) => Promise<void>;
  logout: () => Promise<void>;
  refetchUser: () => Promise<number | null>;
  resendVerification: () => Promise<void>;
  /** Set user state directly from a response payload (e.g. after OAuth token exchange) */
  setUserData: (user: User) => void;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  isLoading: true,
  sessionExpired: false,
  clearSessionExpired: () => {},
  login: async () => {},
  register: async () => {},
  logout: async () => {},
  refetchUser: async () => null,
  resendVerification: async () => {},
  setUserData: () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const queryClient = useQueryClient();

  // Track whether we had a valid session before this fetch so we can
  // distinguish "first open with no session" from "session expired mid-use".
  const hadSession = useRef(false);
  const authGeneration = useRef(0);

  const expireSession = useCallback(() => {
    if (!hadSession.current) return;
    hadSession.current = false;
    authGeneration.current++;
    setUser(null);
    setSessionExpired(true);
    // Cancel first, then remove both queries and mutations. Late responses are
    // also rejected by the API epoch, including requests without AbortSignals.
    void queryClient.cancelQueries();
    queryClient.clear();
    AsyncStorage.removeItem(HAS_SESSION_KEY).catch(() => {});
  }, [queryClient]);

  useEffect(() => onSessionExpired(expireSession), [expireSession]);

  const fetchUser = useCallback(async (): Promise<number | null> => {
    const generation = authGeneration.current;
    try {
      const data = await apiGet<User>("/api/user");
      if (generation !== authGeneration.current) return null;
      setUser(data);
      queryClient.setQueryData(["/api/user", data.id], data);
      if (!hadSession.current) setApiSession(true);
      hadSession.current = true;
      // Persist the fact that the user has an active session.
      await AsyncStorage.setItem(HAS_SESSION_KEY, "1").catch(() => {});
      return data.id;
    } catch (err: unknown) {
      if (generation !== authGeneration.current) return null;
      const status = (err as { status?: number })?.status;
      if (status === 401) {
        // Only flag as expired when the user had a prior session.
        // This avoids showing the banner on a fresh install / clean logout.
        expireSession();
      }
      return null;
    } finally {
      setIsLoading(false);
    }
  }, [expireSession, queryClient]);

  // A write the server refused because the Terms are not accepted: reload the user so the acceptance screen opens.
  useEffect(() => onTermsAcceptanceRequired(() => { void fetchUser(); }), [fetchUser]);

  useEffect(() => {
    let mounted = true;
    const generation = authGeneration.current;
    AsyncStorage.getItem(HAS_SESSION_KEY).then((stored) => {
      if (!mounted || generation !== authGeneration.current) return;
      hadSession.current = stored === "1";
      setApiSession(hadSession.current);
      void fetchUser();
    }).catch(() => { if (mounted) void fetchUser(); });
    return () => { mounted = false; };
  }, [fetchUser]);

  // Keep context-backed balance consumers (header badges, wallet widgets, etc.)
  // in sync when another observer refreshes the account-scoped user query.
  // The account and auth-generation checks reject stale data after sign-out or
  // an account switch; this only observes cache writes and never starts polling.
  useEffect(() => {
    const accountId = user?.id;
    if (accountId === undefined) return;
    const generation = authGeneration.current;
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        generation !== authGeneration.current ||
        event.type !== "updated" ||
        event.action.type !== "success" ||
        event.query.queryKey[0] !== "/api/user" ||
        event.query.queryKey[1] !== accountId
      ) return;

      const cachedUser = event.query.state.data as User | undefined;
      if (!cachedUser || cachedUser.id !== accountId) return;
      setUser((current) =>
        current?.id === accountId ? { ...current, ...cachedUser } : current,
      );
    });
  }, [queryClient, user]);

  const clearSessionExpired = useCallback(() => {
    setSessionExpired(false);
  }, []);

  // Stable device fingerprint stored in AsyncStorage — used for referral fraud detection
  const getDeviceFingerprint = useCallback(async (): Promise<string> => {
    const FINGERPRINT_KEY = "device_fingerprint";
    try {
      const stored = await AsyncStorage.getItem(FINGERPRINT_KEY);
      if (stored) return stored;
      // Simple UUID v4-like generator without external deps
      const id = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = Math.random() * 16 | 0;
        const v = c === "x" ? r : (r & 0x3 | 0x8);
        return v.toString(16);
      });
      await AsyncStorage.setItem(FINGERPRINT_KEY, id);
      return id;
    } catch {
      return "unknown";
    }
  }, []);

  const login = useCallback(
    async (username: string, password: string) => {
      authGeneration.current++;
      const deviceFingerprint = await getDeviceFingerprint();
      await apiPost("/api/login", { username, password, deviceFingerprint });
      // A successful POST alone is not enough: the next request must be able to
      // use the session cookie. Unlike fetchUser(), do not swallow a failed check.
      const authenticatedUser = await apiGet<User>("/api/user", { sessionProbe: true });
      authGeneration.current++;
      setApiSession(true);
      setUser(authenticatedUser);
      queryClient.setQueryData(["/api/user", authenticatedUser.id], authenticatedUser);
      hadSession.current = true;
      await AsyncStorage.setItem(HAS_SESSION_KEY, "1");
      await AsyncStorage.setItem(LAST_AUTH_METHOD_KEY, "email");
      setSessionExpired(false);
      // Register Expo push token with the server after successful login
      registerPushToken().catch(() => {});
    },
    [getDeviceFingerprint, queryClient],
  );

  const register = useCallback(
    async (opts: { email: string; password: string; firstName: string; lastName: string; referralCode?: string; acceptedTerms: boolean; dateOfBirth: string; region: string }) => {
      authGeneration.current++;
      const deviceFingerprint = await getDeviceFingerprint();
      await apiPost("/api/register", {
        username: opts.email,
        password: opts.password,
        firstName: opts.firstName,
        lastName: opts.lastName,
        referralCode: opts.referralCode,
        acceptedTerms: opts.acceptedTerms,
        dateOfBirth: opts.dateOfBirth,
        region: opts.region,
        deviceFingerprint,
      });
      await AsyncStorage.setItem(LAST_AUTH_METHOD_KEY, "email");
      setSessionExpired(false);
      setApiSession(false);
      await fetchUser();
      // Register Expo push token with the server after successful registration
      registerPushToken().catch(() => {});
    },
    [fetchUser, getDeviceFingerprint],
  );

  const resendVerification = useCallback(async () => {
    await apiPost("/api/auth/resend-verification", {});
  }, []);

  // Refresh user whenever the app comes back to the foreground so that
  // emailVerified changes (user clicked the link in their email) are picked up.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next === "active" && hadSession.current) fetchUser();
    });
    return () => sub.remove();
  }, [fetchUser]);

  const logout = useCallback(async () => {
    // Always clear local state first so the user is signed out immediately
    // even if the server request fails (network error, expired CSRF, etc.).
    const pushToken = getPushTokenForLogout().catch(() => null);
    setUser(null);
    setSessionExpired(false);
    hadSession.current = false;
    authGeneration.current++;
    setApiSession(false);
    await AsyncStorage.multiRemove([HAS_SESSION_KEY, LAST_AUTH_METHOD_KEY, "appleUserId"]);
    queryClient.clear();
    // Best-effort server-side session teardown. The device's push token goes with it, so the server stops
    // pushing to this device for the account that just signed out.
    pushToken
      .then((token) => apiPost("/api/logout", token ? { token } : {}))
      .catch(() => {});
  }, [queryClient]);

  // Sign in with Apple: if the person removed ShareSwap under Settings > Apple Account > Sign in with Apple (or deleted the Apple ID),
  // Apple says so on this device even though the server never heard of it. Checked when the app opens with a session and each time
  // it comes back to the foreground; only sessions that signed in with Apple on this device (the Apple user id is stored then) are asked.
  const checkAppleCredential = useCallback(async () => {
    if (Platform.OS !== "ios" || !hadSession.current) return;
    try {
      const [method, appleUser] = await Promise.all([AsyncStorage.getItem(LAST_AUTH_METHOD_KEY), AsyncStorage.getItem("appleUserId")]);
      if (method !== "apple" || !appleUser) return;
      // Required here, not imported at the top, so the Apple native modules load only for the sessions that need them.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { appleCredentialRevoked } = require("@/lib/appleSignIn") as typeof import("@/lib/appleSignIn");
      if (hadSession.current && (await appleCredentialRevoked(appleUser))) await logout();
    } catch {
      // A failed check never signs anyone out.
    }
  }, [logout]);

  const signedInUserId = user?.id ?? null;
  // The store (App Store / Google Play) purchase record follows the signed-in member: purchases made now belong to them, and the next
  // person on this device starts clean.
  useEffect(() => {
    if (signedInUserId !== null) void signInPurchases(signedInUserId);
    else void signOutPurchases();
  }, [signedInUserId]);
  useEffect(() => {
    if (signedInUserId !== null) void checkAppleCredential();
  }, [signedInUserId, checkAppleCredential]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next === "active") void checkAppleCredential();
    });
    return () => sub.remove();
  }, [checkAppleCredential]);

  const setUserData = useCallback((data: User) => {
    authGeneration.current++;
    setApiSession(true);
    setUser(data);
    queryClient.setQueryData(["/api/user", data.id], data);
    hadSession.current = true;
    setSessionExpired(false);
    AsyncStorage.setItem(HAS_SESSION_KEY, "1").catch(() => {});
  }, [queryClient]);

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        sessionExpired,
        clearSessionExpired,
        login,
        register,
        logout,
        refetchUser: fetchUser,
        resendVerification,
        setUserData,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

export type { User };
