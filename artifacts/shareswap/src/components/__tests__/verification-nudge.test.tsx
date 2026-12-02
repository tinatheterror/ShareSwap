import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The order a new member meets things in on the web: location, then the tour, then (only once the email is verified) the ID nudge.
// The "Verify your email" banner is up until the email is verified, and the nudge is never shown together with it.

const mocks = vi.hoisted(() => ({ user: null as any, location: "/" }));

vi.mock("wouter", () => ({ useLocation: () => [mocks.location, vi.fn()] }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: vi.fn().mockResolvedValue({ json: async () => ({}) }) }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { hasSeenNudge: false, isVerified: false } }),
  useMutation: () => ({ mutate: vi.fn() }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

import { VerificationNudge } from "../verification-nudge";
import { needsEmailVerification } from "@/lib/verification-capabilities";

const NEW_MEMBER = {
  id: 7,
  hasCompletedLocationSetup: false,
  defaultLatitude: null,
  onboardingTutorialCompletedAt: null,
  canSwap: false,
  missing: ["email", "id", "card"],
};
const LOCATION_SAVED = { hasCompletedLocationSetup: true, defaultLatitude: "49.2788" };
const EMAIL_VERIFIED = { missing: ["id", "card"] };

const nudgeShown = () => screen.queryByText("Verify your account") !== null;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

let view: ReturnType<typeof render>;
const show = () => { view.rerender(<VerificationNudge />); };

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  mocks.user = { ...NEW_MEMBER };
  view = render(<VerificationNudge />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the ID verification nudge on the web", () => {
  it("follows location, then the tour, then a verified email, and is never shown with the email banner", async () => {
    // Straight after Create Account: location step pending.
    await wait(5000);
    expect(nudgeShown()).toBe(false);
    expect(needsEmailVerification(mocks.user)).toBe(true);

    // Location saved: the tour is next, so still no nudge.
    mocks.user = { ...mocks.user, ...LOCATION_SAVED };
    show();
    await wait(5000);
    expect(nudgeShown()).toBe(false);

    // Tour finished: the email is still unverified (banner still up), so still no nudge.
    await act(async () => { window.dispatchEvent(new Event("tutorial-complete")); });
    await wait(5000);
    expect(nudgeShown()).toBe(false);
    expect(needsEmailVerification(mocks.user)).toBe(true);

    // Email verified: the banner goes and the nudge takes its place.
    mocks.user = { ...mocks.user, ...EMAIL_VERIFIED, onboardingTutorialCompletedAt: "2026-12-02T20:30:00.000Z" };
    show();
    await wait(2000);
    expect(needsEmailVerification(mocks.user)).toBe(false);
    expect(nudgeShown()).toBe(true);
  });

  it("does not appear for a verified email while the location step or the tour is still to do", async () => {
    mocks.user = { ...NEW_MEMBER, ...EMAIL_VERIFIED };
    show();
    await wait(5000);
    expect(nudgeShown()).toBe(false);

    mocks.user = { ...mocks.user, ...LOCATION_SAVED };
    show();
    await wait(5000);
    expect(nudgeShown()).toBe(false);
  });

  it("appears for a member who has done everything and verified their email", async () => {
    mocks.user = { ...NEW_MEMBER, ...LOCATION_SAVED, ...EMAIL_VERIFIED, onboardingTutorialCompletedAt: "2026-11-30T00:00:00.000Z" };
    show();
    await wait(2000);
    expect(nudgeShown()).toBe(true);
  });

  it("an old browser-only tour mark still counts as the tour being done", async () => {
    localStorage.setItem("hasSeenTutorial_7", "true");
    mocks.user = { ...NEW_MEMBER, ...LOCATION_SAVED, ...EMAIL_VERIFIED };
    show();
    await wait(2000);
    expect(nudgeShown()).toBe(true);
  });
});
