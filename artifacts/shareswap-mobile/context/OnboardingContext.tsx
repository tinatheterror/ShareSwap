import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { apiPost } from "@/lib/api";
import { needsLocationSetup } from "@/lib/location";

/**
 * The first-run tour. Whether someone has seen it is one flag on the account (the same one the web uses), so the tour is `active`
 * when the account has not seen it and the screens that come first are out of the way: the Terms and age check, then the required
 * location step. The location step finishing is what starts it, with nothing to wire up: its saved area is what makes this true.
 *
 * Nothing here can leave the tour stuck: finishing or skipping closes it at once for this session whatever the network does, and a
 * save that failed just means it is offered again next launch.
 */
type OnboardingValue = {
  /** The tour is on screen. */
  active: boolean;
  step: number;
  setStep: (step: number) => void;
  /** Finish or skip: closes the tour now and saves it on the account. */
  finish: () => Promise<void>;
  /** Take the app tour: clears the account's flag and starts again from step 1. Throws if that could not be saved. */
  replay: () => Promise<void>;
};

const OnboardingContext = createContext<OnboardingValue>({
  active: false,
  step: 0,
  setStep: () => {},
  finish: async () => {},
  replay: async () => {},
});

export function useOnboarding() {
  return useContext(OnboardingContext);
}

export function OnboardingProvider({ children }: { children: React.ReactNode }) {
  const { user, refetchUser } = useAuth();
  const [step, setStep] = useState(0);
  // Who it was closed for in this session, so signing in as someone else does not inherit it.
  const [closedFor, setClosedFor] = useState<number | null>(null);

  const eligible =
    !!user &&
    user.termsAcceptanceRequired !== true &&
    user.ageConfirmationRequired !== true &&
    !needsLocationSetup(user) &&
    !user.onboardingTutorialCompletedAt;
  const active = eligible && closedFor !== user?.id;

  const finish = useCallback(async () => {
    setClosedFor(user?.id ?? null);
    try {
      await apiPost("/api/user/onboarding-tutorial", { completed: true });
      await refetchUser();
    } catch {
      // Closed for this session anyway; the account still says it has not been seen, so the next launch offers it again.
    }
  }, [user?.id, refetchUser]);

  const replay = useCallback(async () => {
    await apiPost("/api/user/onboarding-tutorial", { completed: false });
    setStep(0);
    setClosedFor(null);
    await refetchUser();
  }, [refetchUser]);

  const value = useMemo(() => ({ active, step, setStep, finish, replay }), [active, step, finish, replay]);
  return <OnboardingContext.Provider value={value}>{children}</OnboardingContext.Provider>;
}
