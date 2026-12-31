import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_BANDS } from "@/lib/test-bands";

// Edit item is the List an Item form, filled in. What differs: the title and button, no ShareScan, the whole form is read-only from the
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

function mount(item: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  client.setQueryData(["/api/items/7"], item);
  client.setQueryData(["/api/all-wishlists"], []);
  return render(
    <QueryClientProvider client={client}>
      <LendPage />
    </QueryClientProvider>,
  );
}

const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // jsdom loads no images: a picture "loads" at once, and the canvas hands back a small data URL.
  vi.stubGlobal("Image", class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    width = 800;
    height = 600;
    set src(_value: string) { setTimeout(() => this.onload?.(), 0); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,AAAA");
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
  mocks.search = "?edit=7";
  mocks.apiRequest.mockImplementation(async () => jsonResponse({}));
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob(["x"], { type: "image/jpeg" }), json: async () => ({}) })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe("Edit item", () => {
  it("is the list form, pre-filled, titled Edit item with a Save changes button and no ShareScan", async () => {
    mount(savedItem());
    expect(await screen.findByText("Edit item")).toBeTruthy();
    expect(screen.queryByText("List Your Item")).toBeNull();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
    expect(screen.queryByText("ShareScan")).toBeNull();
    await waitFor(() => expect((screen.getByDisplayValue("Camping stove") as HTMLInputElement).value).toBe("Camping stove"));
    expect(screen.getByDisplayValue("A two burner stove, works perfectly")).toBeTruthy();
  });

  it("the list form still says List Your Item, shows ShareScan, and has no delete", async () => {
    mocks.search = "";
    mount(savedItem());
    expect(await screen.findByText("List Your Item")).toBeTruthy();
    expect(screen.getAllByText("ShareScan").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("button-delete-item")).toBeNull();
  });

  it("has Delete item at the bottom of the edit form, and no Pause listing", async () => {
    mount(savedItem());
    expect((await screen.findByTestId("button-delete-item")).textContent).toBe("Delete item");
    expect(screen.queryByTestId("button-pause-listing")).toBeNull();
    expect(screen.queryByText(/pause/i)).toBeNull();
  });

  it("deleting asks first, then removes the item", async () => {
    mount(savedItem());
    fireEvent.click(await screen.findByTestId("button-delete-item"));
    expect(await screen.findByTestId("delete-item-dialog")).toBeTruthy();
    expect(mocks.apiRequest).not.toHaveBeenCalledWith("DELETE", "/api/items/7");
    fireEvent.click(screen.getByTestId("button-confirm-delete-item"));
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("DELETE", "/api/items/7"));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith("/my-items"));
  });

  it("shows the server's refusal when the item cannot be deleted", async () => {
    mocks.apiRequest.mockImplementation(async (method: string) => {
      if (method === "DELETE") throw new Error("This item has a pending or accepted request. Please complete or decline it first.");
      return jsonResponse({});
    });
    mount(savedItem());
    fireEvent.click(await screen.findByTestId("button-delete-item"));
    fireEvent.click(await screen.findByTestId("button-confirm-delete-item"));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not delete the item", description: expect.stringMatching(/pending or accepted request/) })));
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("once a request is accepted the whole form is read-only, with the reason, and there is no Save", async () => {
    mount(savedItem({ editLocked: true }));
    expect(await screen.findByText("Edit item")).toBeTruthy();
    expect((await screen.findByTestId("locked-banner")).textContent).toBe("This item can't be edited while it has an active request.");
    // Every field sits inside a disabled fieldset, so none of them can be changed.
    expect(screen.getByTestId("edit-fields").hasAttribute("disabled")).toBe(true);
    expect(screen.getByDisplayValue("Camping stove").closest("fieldset[disabled]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.queryByText("ShareScan")).toBeNull();
    // Delete follows the server's live-request rules and stays at the bottom.
    expect(screen.getByTestId("button-delete-item")).toBeTruthy();
    // The old per-field messages are gone.
    expect(screen.queryAllByTestId("locked-message")).toHaveLength(0);
  });

  it("with only pending requests (or none) the form is editable and has no banner", async () => {
    mount(savedItem({ pendingRequestCount: 2 }));
    await screen.findByText("Edit item");
    expect(screen.queryByTestId("locked-banner")).toBeNull();
    expect(screen.getByTestId("edit-fields").hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
    const rent = screen.getAllByText("Rent It").map((node) => node.closest("button")).find(Boolean) as HTMLButtonElement;
    expect(rent.disabled).toBe(false);
  });

  const edit = async (label: string, value: string) => {
    const field = await screen.findByDisplayValue(label);
    // The saved item is copied into the form in two steps (the second a moment later): let both finish before changing a field.
    await new Promise((resolve) => setTimeout(resolve, 400));
    fireEvent.change(field, { target: { value } });
  };
  const patches = () => mocks.apiRequest.mock.calls.filter((call) => call[0] === "PATCH");

  it("changing what pending requests were made against warns first: Cancel saves nothing, Save changes sends the confirmation", async () => {
    mount(savedItem({ pendingRequestCount: 2 }));
    await screen.findByText("Edit item");
    await edit("A two burner stove, works perfectly", "A two burner stove with a brand new regulator");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect((await screen.findByTestId("decline-pending-message", {}, { timeout: 8000 })).textContent).toBe("Saving these changes will decline 2 pending requests.");
    expect(patches()).toHaveLength(0);

    fireEvent.click(screen.getByTestId("button-cancel-decline"));
    await waitFor(() => expect(screen.queryByTestId("decline-pending-dialog")).toBeNull());
    expect(patches()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    fireEvent.click(await screen.findByTestId("button-confirm-decline", {}, { timeout: 8000 }));
    await waitFor(() => expect(patches()).toHaveLength(1), { timeout: 8000 });
    expect((patches()[0][2] as FormData).get("confirmDeclinePending")).toBe("true");
  }, 20_000);

  it("a rental deposit under $5, including $0, shows 'Minimum deposit is $5' and can't be saved; $5 saves and is what is sent", async () => {
    mount(savedItem());
    await screen.findByText("Edit item");
    expect(screen.queryByTestId("deposit-under-minimum")).toBeNull();
    for (const bad of ["0", "4"]) {
      await edit("30", bad);
      expect((await screen.findByTestId("deposit-under-minimum")).textContent).toBe("Minimum deposit is $5");
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(patches()).toHaveLength(0);
      await edit(bad, "30");
      await waitFor(() => expect(screen.queryByTestId("deposit-under-minimum")).toBeNull());
    }
    await edit("30", "5");
    expect(screen.queryByTestId("deposit-under-minimum")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(patches()).toHaveLength(1), { timeout: 8000 });
    expect((patches()[0][2] as FormData).get("rentalSecurityDeposit")).toBe("5");
  }, 30_000);

  it("after a save the item's own cached copy is refreshed, so the next Edit shows the new details", async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    try {
      mount(savedItem());
      await screen.findByText("Edit item");
      await edit("Camping stove", "Camping stove, two burner");
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await waitFor(() => expect(patches()).toHaveLength(1), { timeout: 8000 });
      await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["/api/items/7"] }), { timeout: 8000 });
    } finally { invalidate.mockRestore(); }
  }, 20_000);

  it("a name or category change alone does not warn, and neither does a form with no pending requests", async () => {
    mount(savedItem({ pendingRequestCount: 2 }));
    await screen.findByText("Edit item");
    await edit("Camping stove", "Camping stove, two burner");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(patches()).toHaveLength(1), { timeout: 8000 });
    expect(screen.queryByTestId("decline-pending-dialog")).toBeNull();
    expect((patches()[0][2] as FormData).get("confirmDeclinePending")).toBeNull();
    cleanup();
    mocks.apiRequest.mockClear();
    mount(savedItem());
    await edit("A two burner stove, works perfectly", "A two burner stove with a brand new regulator");
    fireEvent.click(await screen.findByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(patches()).toHaveLength(1), { timeout: 8000 });
    expect(screen.queryByTestId("decline-pending-dialog")).toBeNull();
  }, 20_000);

  it("the server's PENDING_REQUESTS_WILL_BE_DECLINED answer opens the same warning", async () => {
    mocks.apiRequest.mockImplementation(async (method: string) => {
      if (method === "PATCH") throw Object.assign(new Error("Saving these changes will decline 3 pending requests."), { code: "PENDING_REQUESTS_WILL_BE_DECLINED", count: 3 });
      return jsonResponse({});
    });
    mount(savedItem());
    await screen.findByText("Edit item");
    await edit("Camping stove", "Camping stove, two burner");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect((await screen.findByTestId("decline-pending-message", {}, { timeout: 8000 })).textContent).toBe("Saving these changes will decline 3 pending requests.");
    expect(mocks.toast).not.toHaveBeenCalled();
  }, 20_000);

  it("saving sends the maximum charge the owner saw; when the server's came out different the owner is asked, and confirming resends with the new one", async () => {
    let attempt = 0;
    mocks.apiRequest.mockImplementation(async (method: string) => {
      if (method === "PATCH") {
        attempt += 1;
        if (attempt === 1) throw Object.assign(new Error("The maximum charge changed to $300."), { code: "VALUATION_CHANGED", maxCharge: 300, previousMaxCharge: 120 });
      }
      return jsonResponse({});
    });
    mount(savedItem());
    await screen.findByText("Edit item");
    await edit("Camping stove", "Camping stove, two burner");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect((await screen.findByTestId("valuation-changed-message", {}, { timeout: 8000 })).textContent).toBe("The maximum charge is now $300 (it was $120). Save with the new value?");
    expect((patches()[0][2] as FormData).get("expectedMaxCharge")).toBe("120");
    expect(mocks.toast).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("button-confirm-valuation"));
    await waitFor(() => expect(patches()).toHaveLength(2), { timeout: 8000 });
    expect((patches()[1][2] as FormData).get("expectedMaxCharge")).toBe("300");
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith("/my-items"));
  }, 20_000);

  it("Cancel on the changed-value question saves nothing", async () => {
    mocks.apiRequest.mockImplementation(async (method: string) => {
      if (method === "PATCH") throw Object.assign(new Error("changed"), { code: "VALUATION_CHANGED", maxCharge: 300, previousMaxCharge: 120 });
      return jsonResponse({});
    });
    mount(savedItem());
    await screen.findByText("Edit item");
    await edit("Camping stove", "Camping stove, two burner");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    fireEvent.click(await screen.findByTestId("button-cancel-valuation", {}, { timeout: 8000 }));
    await waitFor(() => expect(screen.queryByTestId("valuation-changed-dialog")).toBeNull());
    expect(patches()).toHaveLength(1);
    expect(mocks.navigate).not.toHaveBeenCalled();
  }, 20_000);

  it("when a photo is added on a borrow/rent item the value is worked out again and shown before saving", async () => {
    mocks.apiRequest.mockImplementation(async (_method: string, url: string) => {
      if (url === "/api/valuation/preview") {
        return jsonResponse({
          valuationToken: "token-1", currency: "CAD", valuationSource: "ai", maxCharge: 240, replacementValue: 240, borrowDepositBase: 48,
          rentalDeposit: 60, rentalWeeklyRate: 16, borrowRentBlocked: false,
        });
      }
      return jsonResponse({});
    });
    mount(savedItem());
    await screen.findByText("Edit item");
    // Nothing the AI looks at has changed yet: the saved value is shown and no estimate is asked for.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(mocks.apiRequest.mock.calls.filter((call) => call[1] === "/api/valuation/preview")).toHaveLength(0);

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["x"], "new.jpg", { type: "image/jpeg" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(mocks.apiRequest.mock.calls.filter((call) => call[1] === "/api/valuation/preview").length).toBeGreaterThan(0), { timeout: 5000 });
    expect(await screen.findAllByText(/\$240/, {}, { timeout: 5000 })).not.toHaveLength(0);
  }, 15_000);

  describe("a new estimate and the deposit the owner typed", () => {
    const estimate = (maxCharge: number) => ({
      valuationToken: "token-d", currency: "CAD", valuationSource: "ai", maxCharge, replacementValue: maxCharge, borrowDepositBase: 48,
      rentalDeposit: 60, rentalWeeklyRate: 16, borrowRentBlocked: false,
    });
    const addPhoto = async (maxCharge: number) => {
      mocks.apiRequest.mockImplementation(async (_method: string, url: string) => jsonResponse(url === "/api/valuation/preview" ? estimate(maxCharge) : {}));
      mount(savedItem()); // an owner's own deposit of $30 on an item valued at $120
      await screen.findByText("Edit item");
      await new Promise((resolve) => setTimeout(resolve, 500));
      fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File(["x"], "new.jpg", { type: "image/jpeg" })] } });
      await waitFor(() => expect(mocks.apiRequest.mock.calls.filter((call) => call[1] === "/api/valuation/preview").length).toBeGreaterThan(0), { timeout: 5000 });
      await screen.findAllByText(new RegExp(`\\$${maxCharge}\\b`), {}, { timeout: 5000 });
      await new Promise((resolve) => setTimeout(resolve, 300));
    };

    it("is kept when the new value is higher: the new suggestion does not replace it", async () => {
      await addPhoto(240);
      expect(screen.getByDisplayValue("30")).toBeTruthy();
      expect(screen.queryByDisplayValue("60")).toBeNull();
      expect(screen.queryByTestId("deposit-lowered-notice")).toBeNull();
    }, 20_000);

    it("is lowered, with a notice, only when it is now more than the item is worth", async () => {
      await addPhoto(20);
      expect(screen.getByDisplayValue("20")).toBeTruthy();
      expect(screen.getByTestId("deposit-lowered-notice").textContent).toBe("We lowered your deposit to $20: the item is now valued at $20, and a deposit can't be more than that.");
    }, 20_000);
  });

  it("a locked item is never re-valued: no estimate is asked for after a change", async () => {
    mount(savedItem({ editLocked: true }));
    await screen.findByText("Edit item");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "new.jpg", { type: "image/jpeg" })] } });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(mocks.apiRequest.mock.calls.filter((call) => call[1] === "/api/valuation/preview")).toHaveLength(0);
  }, 10_000);

  it("never asks for AI consent again when it was already given", async () => {
    mount(savedItem());
    await screen.findByText("Edit item");
    expect(mocks.ensureAiConsent).not.toHaveBeenCalled();
  });

  it("saving sends the kept photos and the new ones together, and an over-cap value blocks the save", async () => {
    const preview = { valuationToken: "token-2", currency: "CAD", valuationSource: "ai", maxCharge: 240, replacementValue: 240, borrowDepositBase: 48, rentalDeposit: 60, rentalWeeklyRate: 16, borrowRentBlocked: false };
    mocks.apiRequest.mockImplementation(async (_method: string, url: string) => jsonResponse(url === "/api/valuation/preview" ? preview : {}));
    mount(savedItem());
    await screen.findByText("Edit item");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "new.jpg", { type: "image/jpeg" })] } });
    // The owner sees the new maximum charge before saving.
    await waitFor(() => expect(mocks.apiRequest.mock.calls.some((call) => call[1] === "/api/valuation/preview")).toBe(true), { timeout: 8000 });
    expect((await screen.findAllByText(/\$240/, {}, { timeout: 5000 })).length).toBeGreaterThan(0);
    fireEvent.click(await screen.findByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.apiRequest.mock.calls.some((call) => call[0] === "PATCH")).toBe(true), { timeout: 8000 });
    const body = mocks.apiRequest.mock.calls.find((call) => call[0] === "PATCH")![2] as FormData;
    expect(JSON.parse(body.get("existingPhotos") as string)).toEqual(["https://img.test/stove.jpg"]);
    expect(body.getAll("photos")).toHaveLength(1);
  }, 15_000);

  it("a value over the cap blocks the save and says why", async () => {
    mocks.apiRequest.mockImplementation(async (_method: string, url: string) => jsonResponse(url === "/api/valuation/preview"
      ? { valuationToken: "token-3", currency: "CAD", valuationSource: "ai", maxCharge: 5000, replacementValue: 5000, borrowDepositBase: 0, rentalDeposit: 0, rentalWeeklyRate: 0, borrowRentBlocked: true, borrowRentCap: 2000 }
      : {}));
    mount(savedItem());
    await screen.findByText("Edit item");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "new.jpg", { type: "image/jpeg" })] } });
    await waitFor(() => expect(mocks.apiRequest.mock.calls.some((call) => call[1] === "/api/valuation/preview")).toBe(true), { timeout: 8000 });
    expect(await screen.findByTestId("over-cap-message", {}, { timeout: 5000 })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Failed to update item", description: expect.stringMatching(/can't be borrowed or rented/) })), { timeout: 8000 });
    expect(mocks.apiRequest.mock.calls.some((call) => call[0] === "PATCH")).toBe(false);
  }, 15_000);
});
