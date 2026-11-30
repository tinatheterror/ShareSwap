import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ user: null as any, apiRequest: vi.fn() }));

vi.mock("wouter", () => ({ useLocation: () => ["/", vi.fn()], useSearch: () => "" }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...args: unknown[]) => mocks.apiRequest(...args) }));
vi.mock("@/components/shared/navbar", () => ({ Navbar: () => null }));
vi.mock("@/components/list-item-modal", () => ({ ListItemModal: () => null }));
vi.mock("@/components/import-listing-modal", () => ({ ImportListingModal: () => null }));
vi.mock("@/components/wishlist-fulfillment-popup", () => ({ WishlistFulfillmentPopup: () => null }));
// The tour itself is tested on its own; here only when the home page shows it and what it saves.
vi.mock("@/components/onboarding-tutorial", () => ({
  OnboardingTutorial: ({ onComplete }: { onComplete: () => void }) => (
    <div data-testid="tour">
      <button data-testid="tour-finish" onClick={onComplete}>finish</button>
    </div>
  ),
}));

import HomePage from "../home-page";

const READY = { id: 7, hasCompletedLocationSetup: true, defaultLatitude: "49.2788", onboardingTutorialCompletedAt: null };
let client: QueryClient;

function mount() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <HomePage />
    </QueryClientProvider>,
  );
  return view;
}
const postedFlag = () => mocks.apiRequest.mock.calls.filter((c) => c[1] === "/api/user/onboarding-tutorial").map((c) => c[2]);

beforeEach(() => {
  mocks.user = { ...READY };
  mocks.apiRequest.mockReset().mockResolvedValue({ json: async () => ({}) });
  localStorage.clear();
});
afterEach(cleanup);

describe("when the home page starts the tour", () => {
  it("shows it to an account that has not seen it, once the location step is done", () => {
    mount();
    expect(screen.getByTestId("tour")).toBeTruthy();
  });

  it("waits for the location step: not before it, and straight after it", () => {
    mocks.user = { ...READY, hasCompletedLocationSetup: false, defaultLatitude: null };
    mount();
    expect(screen.queryByTestId("tour")).toBeNull();
    act(() => { window.dispatchEvent(new Event("location-setup-complete")); });
    expect(screen.getByTestId("tour")).toBeTruthy();
  });

  it("does not show it when the account's flag says it was seen, on this or any other device, and drops the old browser mark", () => {
    mocks.user = { ...READY, onboardingTutorialCompletedAt: "2026-11-30T00:00:00.000Z" };
    localStorage.setItem("hasSeenTutorial_7", "true");
    mount();
    expect(screen.queryByTestId("tour")).toBeNull();
    expect(localStorage.getItem("hasSeenTutorial_7")).toBeNull();
    expect(postedFlag()).toEqual([]);
  });

  it("carries a completion this browser remembered over to the account once, without showing the tour again", async () => {
    localStorage.setItem("hasSeenTutorial_7", "true");
    mount();
    expect(screen.queryByTestId("tour")).toBeNull();
    await waitFor(() => expect(postedFlag()).toEqual([{ completed: true }]));
    await waitFor(() => expect(localStorage.getItem("hasSeenTutorial_7")).toBeNull());
  });
});

describe("finishing or skipping", () => {
  it("saves it on the account, closes the tour and tells the verification nudge", async () => {
    const heard = vi.fn();
    window.addEventListener("tutorial-complete", heard);
    mount();
    fireEvent.click(screen.getByTestId("tour-finish"));
    expect(screen.queryByTestId("tour")).toBeNull();
    expect(heard).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(postedFlag()).toEqual([{ completed: true }]));
    window.removeEventListener("tutorial-complete", heard);
  });

  it("closes the tour and keeps it closed even when saving fails", async () => {
    mocks.apiRequest.mockRejectedValue(new Error("offline"));
    mount();
    fireEvent.click(screen.getByTestId("tour-finish"));
    expect(screen.queryByTestId("tour")).toBeNull();
    await waitFor(() => expect(postedFlag()).toEqual([{ completed: true }]));
    await act(async () => { await client.invalidateQueries({ queryKey: ["/api/user"] }); });
    expect(screen.queryByTestId("tour")).toBeNull();
  });
});
