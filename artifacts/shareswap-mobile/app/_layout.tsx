import {
  Inter_300Light,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { PageHeader } from "@/components/PageHeader";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { SessionGuard } from "@/components/SessionGuard";
import {
  usePushNotificationNavigation,
  useRegisterPushToken,
  useReturnReminderCheck,
  setCurrentUser,
} from "@/hooks/usePushNotifications";
import { ShareCoinAnimation } from "@/components/ShareCoinAnimation";
import { LevelUpBanner } from "@/components/LevelUpBanner";
import { PushPrePrompt } from "@/components/PushPrePrompt";
import { TermsGate } from "@/components/TermsGate";
import { EmailNotVerifiedSheet } from "@/components/EmailNotVerifiedSheet";
import { LocationGate } from "@/components/LocationStep";
import { OnboardingTour } from "@/components/OnboardingTour";
import { OnboardingProvider } from "@/context/OnboardingContext";
import { AiConsentProvider } from "@/components/AiConsent";

if (Platform.OS !== "web") {
  SplashScreen.preventAutoHideAsync();
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: false,
    },
  },
});

// The white page banner for screens that use the stack's own title: the same header as "List an Item" (see PageHeader).
const pageBanner = ({ options }: { options: { title?: string; headerLeft?: (props: any) => React.ReactNode } }) => (
  <PageHeader title={options.title ?? ""} left={options.headerLeft ? options.headerLeft({ canGoBack: true }) : undefined} />
);

function RootLayoutNav() {
  // Set up deep-link navigation from push notification taps
  usePushNotificationNavigation();

  // Re-register the push token on every app launch when a session already
  // exists (catches permission grants after the initial install, and token
  // rotations after app updates).
  const { user } = useAuth();
  useEffect(() => { setCurrentUser(user); }, [user]);
  useRegisterPushToken(!!user);
  useReturnReminderCheck(!!user);

  return (
    <OnboardingProvider>
    <View style={{ flex: 1 }}>
      {/* Global trust-score overlays — rendered on top of all screens */}
      <ShareCoinAnimation />
      <LevelUpBanner />
      <PushPrePrompt />
      <TermsGate />
      <EmailNotVerifiedSheet />
      <LocationGate />
      {/* The first-run tour starts once the Terms, age and location steps above are done */}
      <OnboardingTour />
      <Stack>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen
        name="login"
        options={{
          title: "Sign In or Join",
          headerBackButtonDisplayMode: "minimal",
          presentation: "modal",
        }}
      />
      <Stack.Screen
        name="register"
        options={{
          title: "Continue with email",
          headerBackButtonDisplayMode: "minimal",
          presentation: "modal",
        }}
      />
      <Stack.Screen
        name="notifications"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="item/[id]"
        options={{
          title: "",
          headerBackButtonDisplayMode: "minimal",
          headerTransparent: true,
        }}
      />
      <Stack.Screen
        name="edit-item/[id]"
        options={{
          header: pageBanner,
          title: "Edit item",
          headerBackButtonDisplayMode: "minimal",
        }}
      />
      <Stack.Screen
        name="profile/[id]"
        options={{
          header: pageBanner,
          title: "Profile",
          headerBackButtonDisplayMode: "minimal",
        }}
      />
      <Stack.Screen
        name="chat/[id]"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="wallet"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="sharecoin-wallet"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="my-shared-items"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="transactions"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="achievements"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="games"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="score-history"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="dispute-evidence"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="referrals"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="settings"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="help"
        options={{ header: pageBanner, title: "Help & FAQ" }}
      />
      <Stack.Screen
        name="edit-profile"
        options={{
          header: pageBanner,
          title: "Edit Profile",
          headerBackButtonDisplayMode: "minimal",
        }}
      />
      <Stack.Screen
        name="blocked-users"
        options={{
          header: pageBanner,
          title: "Blocked users",
          headerBackButtonDisplayMode: "minimal",
        }}
      />
      <Stack.Screen
        name="payment-methods"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="subscription"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="verification"
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="email-verified"
        options={{ headerShown: false, gestureEnabled: false }}
      />
      <Stack.Screen
        name="verify-email-prompt"
        options={{
          headerShown: false,
          gestureEnabled: false,
        }}
      />
    </Stack>
    </View>
    </OnboardingProvider>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_300Light,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setTimedOut(true), 3000);
    return () => clearTimeout(timer);
  }, []);

  const ready = Platform.OS === "web" || fontsLoaded || !!fontError || timedOut;

  useEffect(() => {
    if (ready && Platform.OS !== "web") {
      SplashScreen.hideAsync();
    }
  }, [ready]);

  if (!ready) return null;

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <SessionGuard />
            <AiConsentProvider>
              <GestureHandlerRootView style={{ flex: 1 }}>
                <KeyboardProvider>
                  <RootLayoutNav />
                </KeyboardProvider>
              </GestureHandlerRootView>
            </AiConsentProvider>
          </AuthProvider>
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
