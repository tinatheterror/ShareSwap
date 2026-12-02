import React, { act } from "react";
import renderer from "react-test-renderer";

// The order a new member meets things in: location, then the tour, with the email banner up throughout, then (only once the email is
// verified) the ID nudge. These tests run the real OnboardingProvider, LocationGate and VerificationNudge against one changing user.

let mockUser: Record<string, unknown> | null = null;
let mockSegments: string[] = ["(tabs)"];
const mockRefetchUser = jest.fn().mockResolvedValue(1);

jest.mock("@expo/vector-icons", () => {
  const mockReact = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("lucide-react-native", () => ({ BadgeCheck: () => null }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), useSegments: () => mockSegments }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { hasSeenNudge: false, isVerified: false }, isLoading: false }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQueryClient: () => ({ setQueryData: jest.fn(), invalidateQueries: jest.fn() }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser, refetchUser: mockRefetchUser }) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0d9488", primaryForeground: "#fff", foreground: "#111", mutedForeground: "#666", background: "#fff", card: "#fff", border: "#ddd", secondary: "#eee" }),
}));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), apiPost: jest.fn().mockResolvedValue({ success: true }) }));

import { LocationGate } from "@/components/LocationStep";
import { VerificationNudge } from "@/components/VerificationNudge";
import { OnboardingProvider, useOnboarding } from "@/context/OnboardingContext";
import { AUTH_SHEET_CLOSE_MS, onAuthSheet, verificationNudgeReady } from "@/lib/firstRun";
import { needsEmailVerification } from "@/lib/verificationCapabilities";

// What the server sends for a member who has just signed up with an email address.
const NEW_MEMBER = {
  id: 1,
  termsAcceptanceRequired: false,
  ageConfirmationRequired: false,
  hasCompletedLocationSetup: false,
  defaultLatitude: null,
  onboardingTutorialCompletedAt: null,
  canSwap: false,
  missing: ["email", "id", "card"],
};
const LOCATION_SAVED = { hasCompletedLocationSetup: true, defaultLatitude: "49.2788" };
const EMAIL_VERIFIED = { missing: ["id", "card"] };

let finishTour: () => Promise<void> = async () => {};
function Probe() {
  const { active, finish } = useOnboarding();
  finishTour = finish;
  return null;
}
let tourActive = false;
function TourProbe() {
  tourActive = useOnboarding().active;
  return null;
}

function App() {
  return (
    <OnboardingProvider>
      <Probe />
      <TourProbe />
      <LocationGate />
      <VerificationNudge />
    </OnboardingProvider>
  );
}

let tree!: renderer.ReactTestRenderer;
async function render() {
  await act(async () => {
    if (!tree) tree = renderer.create(<App />);
    else tree.update(<App />);
  });
}
const locationShown = () => tree.root.findAllByProps({ testID: "location-continue" }).length > 0;
const nudgeShown = () => JSON.stringify(tree.toJSON()).includes("Verify your account");
const emailBannerShown = () => needsEmailVerification(mockUser);

beforeEach(() => {
  jest.useFakeTimers();
  mockSegments = ["(tabs)"];
  mockUser = { ...NEW_MEMBER };
  tree = undefined as unknown as renderer.ReactTestRenderer;
});
afterEach(() => {
  act(() => { tree?.unmount(); });
  jest.useRealTimers();
});

test("a new member meets location, then the tour, then (once the email is verified) the ID nudge; the email banner stays up until then", async () => {
  // 1. Straight after Create Account: the location step, nothing else.
  await render();
  expect(locationShown()).toBe(true);
  expect(tourActive).toBe(false);
  expect(nudgeShown()).toBe(false);
  expect(emailBannerShown()).toBe(true);

  // 2. Location saved: the tour starts. The email banner is still there; the nudge is not.
  mockUser = { ...mockUser, ...LOCATION_SAVED };
  await render();
  expect(locationShown()).toBe(false);
  expect(tourActive).toBe(true);
  expect(nudgeShown()).toBe(false);
  expect(emailBannerShown()).toBe(true);

  // 3. Tour finished: the email is still unverified, so still no nudge, and the banner is still there.
  await act(async () => { await finishTour(); });
  mockUser = { ...mockUser, onboardingTutorialCompletedAt: "2026-12-02T20:30:00.000Z" };
  await render();
  expect(tourActive).toBe(false);
  expect(nudgeShown()).toBe(false);
  expect(emailBannerShown()).toBe(true);

  // 4. Email verified: the banner goes and the nudge takes its place, never both at once.
  mockUser = { ...mockUser, ...EMAIL_VERIFIED };
  await render();
  expect(emailBannerShown()).toBe(false);
  expect(nudgeShown()).toBe(true);
});

test("the ID nudge is never on screen at the same time as the email banner, whatever else is done", () => {
  for (const location of [false, true]) {
    for (const tourSeen of [false, true]) {
      for (const emailVerified of [false, true]) {
        for (const tourActiveNow of [false, true]) {
          const user = {
            ...NEW_MEMBER,
            ...(location ? LOCATION_SAVED : {}),
            ...(emailVerified ? EMAIL_VERIFIED : {}),
            onboardingTutorialCompletedAt: tourSeen ? "2026-12-02T20:30:00.000Z" : null,
          };
          const ready = verificationNudgeReady(user, tourActiveNow);
          if (ready) {
            expect(needsEmailVerification(user)).toBe(false);
            expect(location).toBe(true);
            expect(tourActiveNow).toBe(false);
          }
        }
      }
    }
  }
});

test("a verified email does not bring the nudge in front of the location step or the tour", async () => {
  mockUser = { ...NEW_MEMBER, ...EMAIL_VERIFIED };
  await render();
  expect(locationShown()).toBe(true);
  expect(nudgeShown()).toBe(false);

  mockUser = { ...mockUser, ...LOCATION_SAVED };
  await render();
  expect(tourActive).toBe(true);
  expect(nudgeShown()).toBe(false);
});

test("the location step waits for the sign-up sheet to finish closing, then appears", async () => {
  mockSegments = ["register"];
  await render();
  expect(locationShown()).toBe(false);

  // Sign-up done: the app is on the home tabs, but the sheet is still animating away.
  mockSegments = ["(tabs)"];
  await render();
  expect(locationShown()).toBe(false);

  await act(async () => { jest.advanceTimersByTime(AUTH_SHEET_CLOSE_MS + 50); });
  expect(locationShown()).toBe(true);
});

test("on a cold launch there is no sheet to wait for: the location step is there at once", async () => {
  mockSegments = ["(tabs)"];
  await render();
  expect(locationShown()).toBe(true);
});

test("onAuthSheet recognises the sign-in and sign-up sheets only", () => {
  expect(onAuthSheet(["register"])).toBe(true);
  expect(onAuthSheet(["login"])).toBe(true);
  expect(onAuthSheet(["(tabs)"])).toBe(false);
  expect(onAuthSheet([])).toBe(false);
});
