import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_BANDS } from "@/lib/test-bands";

// Opening the List an Item form must never loop. Edit item is the List an Item form, filled in. What differs: the title and button, no ShareScan, the whole form is read-only from the
// moment a request is accepted, pending requests are declined only after the owner confirms, the value is worked out again (and shown)
// when what the AI looks at changes, and delete sits at the bottom.

const mocks = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  toast: vi.fn(),
  navigate: vi.fn(),
  search: "?edit=7",
  ensureAiConsent: vi.fn(async () => true),
}));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest, queryClient: { invalidateQueries: vi.fn() } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("wouter", () => ({ useLocation: () => ["/lend", mocks.navigate], useSearch: () => mocks.search }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: 1, emailVerified: true, aiConsents: ["ai_listings"] } }) }));
vi.mock("@/hooks/use-verification", () => ({ useVerification: () => ({ requireCapability: (_c: string, run: () => void) => run() }) }));
vi.mock("@/components/ai-consent", () => ({ useAiConsent: () => ({ ensureAiConsent: mocks.ensureAiConsent }) }));
vi.mock("@/components/shared/navbar", () => ({ Navbar: () => null }));
vi.mock("@/components/wishlist-fulfillment-popup", () => ({ WishlistFulfillmentPopup: () => null }));
vi.mock("@/lib/pricing-bands", async () => ({ ...(await vi.importActual<object>("@/lib/pricing-bands")), usePricingBands: () => TEST_BANDS }));

import LendPage from "../lend-page";


const savedItem = (over: Record<string, unknown> = {}) => ({
  id: 7, name: "Camping stove", description: "A two burner stove, works perfectly", itemType: "Tools & Equipment", condition: "Good",
  originalValue: "$50–$199", brand: "Coleman", isLendable: true, isRentable: true, isSwappable: false, isGift: false, isAvailable: true,
  photos: ["https://img.test/stove.jpg"], replacementValue: 120, valuationSource: "ai", valuationCurrency: "CAD", dollarsPrice: "8.00",
  securityDeposit: "30.00", latitude: "49.28", longitude: "-123.12", address: "V6B 1A1", tier: 2, editLocked: false, pendingRequestCount: 0, ...over,
});

// `wishlists`: "loaded" has the list cached; "not loaded" leaves the query with no data (still loading, or it failed), which is what a first
// visit looks like. A new empty list on every render used to send the page into an endless update loop there.
function mount(opts: { wishlists: "loaded" | "not loaded"; item?: Record<string, unknown> }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  if (opts.wishlists === "loaded") client.setQueryData(["/api/all-wishlists"], []);
  if (opts.item) client.setQueryData(["/api/items/7"], opts.item);
  return render(<QueryClientProvider client={client}><LendPage /></QueryClientProvider>);
}
const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });
let errors: string[] = [];
const loops = () => errors.filter((e) => /Maximum update depth|Too many re-renders|#185/.test(e));

const preview = { valuationToken: "tok", currency: "CAD", valuationSource: "ai", maxCharge: 120, replacementValue: 120, borrowDepositBase: 24, rentalDeposit: 30, rentalWeeklyRate: 10, borrowRentBlocked: false };
let estimate: "fails" | "works" = "fails";
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  mocks.search = "";
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(String(a[0])); });
  mocks.apiRequest.mockImplementation(async (_method: string, url: string) => {
    if (String(url).includes("/api/valuation/preview")) {
      if (estimate === "works") return jsonResponse(preview);
      const error: any = new Error("We can't estimate the value right now");
      error.code = "VALUATION_UNAVAILABLE";
      throw error;
    }
    return jsonResponse({});
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); localStorage.clear(); });

const settle = (ms = 1500) => new Promise((resolve) => setTimeout(resolve, ms));
const chooseRent = () => {
  const rent = screen.getAllByText("Rent It").map((node) => node.closest("button")).find(Boolean) as HTMLButtonElement;
  fireEvent.click(rent);
};

describe("opening the list form", () => {
  it("opens when the wishlist list has not loaded", async () => {
    mount({ wishlists: "not loaded" });
    await screen.findByText(/List Your Item/i);
    await settle(300);
    expect(loops()).toEqual([]);
  });

  it("opens and stays steady with rent selected and the estimate failing", async () => {
    estimate = "fails";
    mount({ wishlists: "not loaded" });
    await screen.findByText(/List Your Item/i);
    chooseRent();
    await settle();
    expect(loops()).toEqual([]);
    expect(screen.getByText(/List Your Item/i)).toBeTruthy();
  });

  it("opens with rent selected and the estimate working", async () => {
    estimate = "works";
    mount({ wishlists: "not loaded" });
    await screen.findByText(/List Your Item/i);
    chooseRent();
    await settle();
    expect(loops()).toEqual([]);
  });

  it("opens with a saved draft in the browser", async () => {
    localStorage.setItem("lendDraft", JSON.stringify({ name: "Camping stove", description: "A two burner stove", isRentable: true }));
    localStorage.setItem("shareswap-lend-draft", JSON.stringify({ name: "Camping stove", description: "A two burner stove", isRentable: true }));
    estimate = "fails";
    mount({ wishlists: "not loaded" });
    await screen.findByText(/List Your Item/i);
    await settle(800);
    expect(loops()).toEqual([]);
  });

  it("editing a listing opens when the wishlist list has not loaded, with a $0 or blank deposit saved and the estimate failing", async () => {
    estimate = "fails";
    for (const securityDeposit of ["0.00", null, "30.00"]) {
      mocks.search = "?edit=7";
      mount({ wishlists: "not loaded", item: savedItem({ securityDeposit, replacementValue: null }) });
      await screen.findByText("Edit item");
      await settle(1200);
      expect(loops()).toEqual([]);
      cleanup();
    }
  });
});

describe("item type detection from the name", () => {
  const detectCalls = () => mocks.apiRequest.mock.calls.filter((call) => call[1] === "/api/detect-category");
  const leaveName = async (name: string) => {
    const input = (await screen.findByPlaceholderText(/Baby Stroller/i)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: name } });
    fireEvent.blur(input);
    await settle(300);
  };

  it("after a 'Not now' the same name is tried again once the permission is given", async () => {
    mocks.ensureAiConsent.mockResolvedValueOnce(false);
    mount({ wishlists: "loaded" });
    await leaveName("Cordless drill");
    expect(detectCalls()).toHaveLength(0);
    mocks.ensureAiConsent.mockResolvedValue(true);
    await leaveName("Cordless drill");
    expect(detectCalls()).toHaveLength(1);
    expect(detectCalls()[0][2]).toEqual({ itemName: "Cordless drill" });
    await leaveName("Cordless drill");
    expect(detectCalls()).toHaveLength(1); // answered: the same name is not asked twice
  });

  it("a failed answer does not use up the name: leaving the box again asks again", async () => {
    mocks.ensureAiConsent.mockResolvedValue(true);
    let calls = 0;
    mocks.apiRequest.mockImplementation(async (_method: string, url: string) => {
      if (url === "/api/detect-category") { calls += 1; if (calls === 1) throw new Error("AI is down"); return jsonResponse({ category: "Tools & Equipment" }); }
      return jsonResponse({});
    });
    mount({ wishlists: "loaded" });
    await leaveName("Cordless drill");
    await leaveName("Cordless drill");
    expect(detectCalls()).toHaveLength(2);
  });
});

describe("waiting for the value", () => {
  const previews = () => mocks.apiRequest.mock.calls.filter((call) => call[1] === "/api/valuation/preview");
  const dropped = () => new TypeError("Failed to fetch");
  const value = jsonResponse({ ...preview, maxCharge: 600 });
  const script = (next: () => Promise<unknown>) =>
    mocks.apiRequest.mockImplementation(async (_method: string, url: string) => (String(url).includes("/api/valuation/preview") ? next() : jsonResponse({})));
  const openUnvalued = async () => {
    mocks.search = "?edit=7";
    mount({ wishlists: "loaded", item: savedItem({ replacementValue: null }) });
    await waitFor(() => expect(previews().length).toBeGreaterThan(0), { timeout: 4000 });
  };
  const shown = () => screen.getAllByTestId("max-charge-value")[0].textContent;
  const visibility = (state: "hidden" | "visible") => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    fireEvent(document, new Event("visibilitychange"));
  };

  it("says it is still working through a slow answer, then shows the value", async () => {
    let answer!: (response: unknown) => void;
    script(() => new Promise((resolve) => { answer = resolve; }));
    await openUnvalued();
    await settle(500);
    expect(screen.getAllByText("Still working out the value…").length).toBeGreaterThan(0);
    expect(previews()).toHaveLength(1);
    answer(value);
    await waitFor(() => expect(shown()).toContain("600"));
  });

  it("recovers from a dropped connection by itself", async () => {
    let calls = 0;
    script(async () => { calls += 1; if (calls === 1) throw dropped(); return value; });
    await openUnvalued();
    await waitFor(() => expect(shown()).toContain("600"));
    expect(previews()).toHaveLength(2);
  });

  it("offers 'Try again' when the retry fails too, and the button works", async () => {
    let working = false;
    script(async () => { if (!working) throw dropped(); return value; });
    await openUnvalued();
    await waitFor(() => expect(screen.getAllByText("We couldn't get the value. Try again.").length).toBeGreaterThan(0));
    expect(previews()).toHaveLength(2);
    working = true;
    fireEvent.click(screen.getAllByTestId("max-charge-retry")[0]);
    await waitFor(() => expect(shown()).toContain("600"));
    expect(screen.queryByTestId("max-charge-failed")).toBeNull();
  });

  it("asks again when the tab comes back after being hidden while waiting", async () => {
    let calls = 0;
    script(() => { calls += 1; return calls === 1 ? new Promise(() => {}) : Promise.resolve(value); });
    await openUnvalued();
    visibility("hidden");
    visibility("visible");
    await waitFor(() => expect(shown()).toContain("600"));
    expect(previews()).toHaveLength(2);
  });
});
