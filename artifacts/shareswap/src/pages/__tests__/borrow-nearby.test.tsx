import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("wouter", () => ({ useLocation: () => ["/borrow", vi.fn()], Link: ({ children, ...props }: any) => <a {...props}>{children}</a> }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: 1, defaultCity: "Vancouver", defaultPostalCode: "V6B", defaultLatitude: "49.2788", defaultLongitude: "-123.1139", locationRadius: 25, hasCompletedLocationSetup: true } }),
}));
vi.mock("@/components/shared/navbar", () => ({ Navbar: () => null }));
vi.mock("@/components/recommendations", () => ({ Recommendations: () => null }));
vi.mock("@/components/seasonal-recommendations", () => ({ SeasonalRecommendations: () => null }));
vi.mock("@/components/wishlist-fulfillment-popup", () => ({ WishlistFulfillmentPopup: () => null }));
vi.mock("@/components/tutorial-tooltip", () => ({ TutorialTooltip: () => null }));
vi.mock("@/components/user-badges", () => ({ UserBadges: () => null }));
vi.mock("@/components/wishlist-form-dialog", () => ({ WishlistFormDialog: () => null }));
vi.mock("@/components/location-setup-modal", () => ({ LocationSetupModal: () => null }));

import BorrowPage from "../borrow-page";

const LADDER = { id: 1, name: "Ladder", description: "A tall ladder", city: "Vancouver", distance: 3.2, photos: [], isLendable: true, isAvailable: true, ownerId: 9, shareCoinsReward: "1", shareCoinPrice: "1", category: "Tools" };
let requested: string[] = [];

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <BorrowPage />
    </QueryClientProvider>,
  );
}
const search = (text: string) => fireEvent.change(screen.getByPlaceholderText("Search items..."), { target: { value: text } });

beforeEach(() => {
  requested = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    requested.push(url);
    const nearby = url.startsWith("/api/items/nearby") && !url.includes("type=gift");
    return { ok: true, json: async () => (nearby ? [LADDER] : []) };
  }));
  localStorage.setItem("hasSeenWishlistTutorial", "true");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the web browse page stays within the member's radius", () => {
  it("asks for nearby items only, and never for every item, even when searching", async () => {
    mount();
    await waitFor(() => expect(requested).toContain("/api/items/nearby?latitude=49.2788&longitude=-123.1139&radius=25"));
    search("ladder");
    await waitFor(() => expect(screen.getAllByText("Ladder").length).toBeGreaterThan(0));
    search("zebra");
    await waitFor(() => expect(screen.getByTestId("nothing-nearby-search").textContent).toBe("Nothing within 25 km"));
    expect(requested.some((url) => url === "/api/items" || url.startsWith("/api/items?"))).toBe(false);
  });

  it("Search a wider area widens the radius for the search and for browsing", async () => {
    mount();
    search("zebra");
    await waitFor(() => expect(screen.getByTestId("search-wider")).toBeTruthy());
    fireEvent.click(screen.getByTestId("search-wider"));
    await waitFor(() => expect(requested.some((url) => url.endsWith("radius=50"))).toBe(true));
    await waitFor(() => expect(screen.getByTestId("nothing-nearby-search").textContent).toBe("Nothing within 50 km"));
  });

  it("shows the same Nothing within X km, with the wider search, when browsing finds nothing", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      requested.push(url);
      return { ok: true, json: async () => [] };
    }));
    mount();
    await waitFor(() => expect(screen.getByTestId("nothing-nearby").textContent).toContain("Nothing within 25 km"));
    expect(screen.getByTestId("search-wider")).toBeTruthy();
    expect(requested.some((url) => url === "/api/items")).toBe(false);
  });

  it("shows approximate distances", async () => {
    mount();
    await waitFor(() => expect(screen.getAllByText(/~3 km/).length).toBeGreaterThan(0));
  });
});
