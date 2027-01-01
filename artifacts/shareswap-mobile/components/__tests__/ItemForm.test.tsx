// The Edit item screen is the List an item form, pre-filled: same fields, with the edit-mode differences.
import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { Alert, AppState } from "react-native";
import EditItemScreen from "../../app/edit-item/[id]";
import { ItemForm, useItemForm } from "../ItemForm";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-image-picker", () => ({}));
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };
const mockSetOptions = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({ id: "7" }), useFocusEffect: () => {}, useNavigation: () => ({ setOptions: mockSetOptions }) }));
jest.mock("@expo/vector-icons", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => React.createElement(View, props) };
});
let mockConnected = true;
jest.mock("expo-network", () => ({ getNetworkStateAsync: async () => ({ isConnected: mockConnected, isInternetReachable: mockConnected }) }));
jest.mock("lucide-react-native", () => ({ Sparkles: () => null }));
jest.mock("react-native-svg", () => ({ __esModule: true, default: "Svg", Path: "Path", Circle: "Circle", Rect: "Rect" }));
jest.mock("@/components/ShareCoinIcon", () => ({ ShareCoinIcon: () => null }));
jest.mock("@/components/ShareCoinValueCard", () => ({ ShareCoinValueCard: () => null }));
jest.mock("@/components/PhotoEditorModal", () => ({ PhotoEditorModal: () => null }));
jest.mock("@/components/ReorderablePhotoGrid", () => ({ ReorderablePhotoGrid: () => null }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0DCEA1", primaryForeground: "#000", foreground: "#111", mutedForeground: "#666", card: "#fff", muted: "#f5f5f5", border: "#ddd", background: "#fff" }),
}));
let mockUser: Record<string, unknown> = { id: 1, defaultPostalCode: null, emailVerified: true, aiConsents: ["ai_listings"] };
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/lib/verificationCapabilities", () => ({ isLocked: () => false }));
jest.mock("@/components/NotificationBell", () => ({ NotificationBell: () => null }));
const mockEnsureAiConsent = jest.fn(async (_feature: string) => true);
jest.mock("@/components/AiConsent", () => ({ useAiConsent: () => ({ ensureAiConsent: mockEnsureAiConsent }) }));
const mockApiRequest = jest.fn();
jest.mock("@/lib/api", () => ({
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
  apiGet: jest.fn(),
  photoUrl: (key: string) => `https://cdn.test/${key}`,
}));
jest.mock("@/lib/pricing-bands", () => {
  const core = jest.requireActual("@/lib/pricing-bands-core");
  const { BANDS } = require("../../lib/testing/pricingBandsFixture");
  return { ...core, usePricingBands: () => BANDS };
});
let mockItem: Record<string, unknown> | undefined;
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useQuery: () => ({ data: mockItem, isLoading: false, isError: false }),
  useMutation: (config: { mutationFn: () => Promise<unknown> }) => ({ mutate: () => void config.mutationFn(), isPending: false }),
}));

const baseItem = {
  id: 7,
  name: "Cordless drill",
  description: "An 18 volt cordless drill with two batteries.",
  itemType: "Tools & Equipment",
  condition: "Good",
  originalValue: "$50–$199",
  brand: "Makita",
  photos: ["drill.jpg"],
  isLendable: true,
  isRentable: false,
  isSwappable: false,
  isGift: false,
  isAvailable: true,
  postalCode: "M5V 2T6",
  replacementValue: 100,
  maxCharge: 100,
};

const texts = (t: renderer.ReactTestRenderer) => t.root.findAll((n) => (n.type as any) === "Text").map((n) => [].concat(n.props.children).join(""));
const all = (t: renderer.ReactTestRenderer) => texts(t).join("|");
// The innermost pressable holding that label (a modal's overlay also contains its rows).
const byLabel = (t: renderer.ReactTestRenderer, label: string) =>
  t.root.findAll((n) => typeof n.props.onPress === "function" && n.findAll((c) => (c.type as any) === "Text" && [].concat(c.props.children).join("") === label).length > 0).pop()!;

async function mountEdit(item: Record<string, unknown> = {}) {
  mockItem = { ...baseItem, ...item };
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<EditItemScreen />); });
  return tree;
}
const previewCalls = () => mockApiRequest.mock.calls.filter((c) => c[1] === "/api/valuation/preview");

beforeEach(() => {
  mockApiRequest.mockReset();
  mockEnsureAiConsent.mockClear();
  mockUser = { id: 1, defaultPostalCode: null, emailVerified: true, aiConsents: ["ai_listings"] };
});

describe("Edit item screen", () => {
  it("is the list form, pre-filled, with the save button and no ShareScan, and no header of its own (the navigation header says Edit item)", async () => {
    const tree = await mountEdit();
    const t = all(tree);
    for (const s of ["Save changes", "What are you sharing?", "Features and Details", "Original Price", "Condition", "Neighbours can", "Availability Period", "Borrow It", "Rent It"]) expect(t).toContain(s);
    expect(t).not.toContain("Edit item");
    expect(t).not.toContain("ShareScan");
    expect(t).not.toContain("List Item");
    const name = tree.root.findAll((n) => n.props.value === "Cordless drill")[0];
    expect(name).toBeTruthy();
    expect(tree.root.findAll((n) => n.props.value === "An 18 volt cordless drill with two batteries.").length).toBeGreaterThan(0);
  });

  it("the header's back button goes back, and goes to my items when there is no screen to go back to", async () => {
    mockRouter.back.mockClear(); mockRouter.replace.mockClear();
    await mountEdit();
    const options = mockSetOptions.mock.calls[mockSetOptions.mock.calls.length - 1][0] as { headerLeft: () => { props: { onPress: () => void; accessibilityLabel: string } } };
    const back = options.headerLeft();
    expect(back.props.accessibilityLabel).toBe("Back");
    mockRouter.canGoBack.mockReturnValue(true);
    back.props.onPress();
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
    mockRouter.canGoBack.mockReturnValue(false);
    back.props.onPress();
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledWith("/my-shared-items");
    mockRouter.canGoBack.mockReturnValue(true);
  });

  it("shows Delete item only when editing, and no Pause or Resume", async () => {
    const tree = await mountEdit();
    expect(tree.root.findByProps({ testID: "delete-item" })).toBeTruthy();
    expect(tree.root.findAllByProps({ testID: "pause-listing" })).toHaveLength(0);
    expect(all(tree)).not.toContain("Pause listing");

    function CreateHarness() {
      const form = useItemForm({ mode: "create" });
      return <ItemForm form={form} mode="create" submitLabel="List Item" submitting={false} showShareScan onSubmit={() => {}} />;
    }
    let create!: renderer.ReactTestRenderer;
    await act(async () => { create = renderer.create(<CreateHarness />); });
    expect(create.root.findAllByProps({ testID: "pause-listing" })).toHaveLength(0);
    expect(create.root.findAllByProps({ testID: "delete-item" })).toHaveLength(0);
    expect(all(create)).toContain("ShareScan");
    expect(all(create)).toContain("List Item");
  });

  describe("a locked item (a request was accepted, or the swap or gift is done)", () => {
    it("shows the whole form read-only with the banner, and no Save", async () => {
      const tree = await mountEdit({ editLocked: true, isRentable: true, isSwappable: true });
      expect(tree.root.findByProps({ testID: "edit-locked-banner" })).toBeTruthy();
      expect(all(tree)).toContain("This item can't be edited while it has an active request.");
      expect(tree.root.findAllByProps({ testID: "item-form-submit" })).toHaveLength(0);
      expect(all(tree)).not.toContain("Save changes");
      expect(all(tree)).not.toContain("ShareScan");
      // Every field is disabled: price range, condition, listing types, text inputs, rental inputs, category, location, availability.
      for (const label of ["$50–$199", "Good", "Borrow It", "Rent It", "Swap It", "Have It", "Indefinitely", "Custom dates"]) expect(byLabel(tree, label).props.disabled).toBe(true);
      const inputs = tree.root.findAll((n) => (n.type as any) === "TextInput" || n.props.editable !== undefined);
      expect(inputs.length).toBeGreaterThan(3);
      expect(inputs.every((n) => n.props.editable === false)).toBe(true);
      expect(byLabel(tree, "Tools & Equipment").props.disabled).toBe(true);
      expect(tree.root.findByProps({ testID: "readonly-photos" })).toBeTruthy();
    });

    it("keeps Delete item", async () => {
      const tree = await mountEdit({ editLocked: true });
      expect(tree.root.findByProps({ testID: "delete-item" })).toBeTruthy();
    });

    it("does not re-estimate and does not toggle a listing type", async () => {
      jest.useFakeTimers();
      try {
        const tree = await mountEdit({ editLocked: true, isLendable: false });
        await act(async () => { await byLabel(tree, "Rent It").props.onPress(); });
        await act(async () => { jest.advanceTimersByTime(2000); });
        expect(previewCalls()).toHaveLength(0);
        expect(mockEnsureAiConsent).not.toHaveBeenCalled();
      } finally { jest.useRealTimers(); }
    });
  });

  it("is fully editable when the item is not locked, even with an older hasActiveRequest flag", async () => {
    const tree = await mountEdit({ hasActiveRequest: true });
    expect(tree.root.findAllByProps({ testID: "edit-locked-banner" })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: "locked-note" })).toHaveLength(0);
    expect(byLabel(tree, "Good").props.disabled).toBeFalsy();
    expect(tree.root.findByProps({ testID: "item-form-submit" })).toBeTruthy();
  });

  it("does not ask for AI consent again when it was already given", async () => {
    const tree = await mountEdit({ isLendable: false });
    await act(async () => { await byLabel(tree, "Rent It").props.onPress(); });
    expect(mockEnsureAiConsent).not.toHaveBeenCalled();
  });

  it("asks only when consent has not been given", async () => {
    mockUser = { id: 1, defaultPostalCode: null, emailVerified: true, aiConsents: [] };
    const tree = await mountEdit({ isLendable: false });
    await act(async () => { await byLabel(tree, "Rent It").props.onPress(); });
    expect(mockEnsureAiConsent).toHaveBeenCalledWith("ai_listings");
  });

  describe("valuation", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    const preview = (maxCharge: number) => ({
      valuationToken: "tok-new", currency: "CAD", valuationSource: "ai", replacementValue: maxCharge, maxCharge, borrowDepositBase: 20,
      rentalDeposit: 30, rentalWeeklyRate: 12, borrowRentCap: 2000, borrowRentBlocked: false, borrowRentMessage: null, reestimatesRemaining: 3, reestimateLimitReached: false,
    });

    it("shows the stored maximum charge and does not re-estimate an unchanged item", async () => {
      const tree = await mountEdit();
      await act(async () => { jest.advanceTimersByTime(2000); });
      expect(previewCalls()).toHaveLength(0);
      expect(tree.root.findByProps({ testID: "max-charge" }).props.children).toBe("$100");
    });

    it("re-runs the estimate when the condition changes and shows the new maximum charge before saving", async () => {
      mockApiRequest.mockResolvedValue({ ok: true, json: async () => preview(250) });
      const tree = await mountEdit();
      await act(async () => { byLabel(tree, "Fair").props.onPress(); });
      await act(async () => { jest.advanceTimersByTime(900); });
      expect(previewCalls()).toHaveLength(1);
      expect(previewCalls()[0][2]).toMatchObject({ condition: "Fair", isLendable: true, name: "Cordless drill" });
      expect(tree.root.findByProps({ testID: "max-charge" }).props.children).toBe("$250");
    });

    it("re-runs it for a borrow/rent item that has no value yet", async () => {
      mockApiRequest.mockResolvedValue({ ok: true, json: async () => preview(300) });
      const noValue = await mountEdit({ replacementValue: null, maxCharge: null });
      await act(async () => { jest.advanceTimersByTime(900); });
      expect(previewCalls()).toHaveLength(1);
      expect(noValue.root.findByProps({ testID: "max-charge" }).props.children).toBe("$300");
    });

    it("re-runs the estimate when the category changes", async () => {
      mockApiRequest.mockResolvedValue({ ok: true, json: async () => preview(180) });
      const tree = await mountEdit();
      await act(async () => { byLabel(tree, "Tools & Equipment").props.onPress(); });
      await act(async () => { byLabel(tree, "Electronics").props.onPress(); });
      await act(async () => { jest.advanceTimersByTime(900); });
      expect(previewCalls()).toHaveLength(1);
      expect(previewCalls()[0][2]).toMatchObject({ itemType: "Electronics", category: "Electronics" });
      expect(tree.root.findByProps({ testID: "max-charge" }).props.children).toBe("$180");
    });

    describe("the deposit the owner typed", () => {
      const rentable = { isLendable: false, isRentable: true, dollarsPrice: "12", rentalSecurityDeposit: "40" };
      const depositBox = (tree: renderer.ReactTestRenderer) => tree.root.findAll((n) => typeof n.props.onChangeText === "function" && n.props.keyboardType === "number-pad" && ["40", "25"].includes(String(n.props.value)));
      it("is kept when the new estimate is higher: the new suggestion does not replace it, and nothing is said", async () => {
        mockApiRequest.mockResolvedValue({ ok: true, json: async () => preview(250) });
        const tree = await mountEdit(rentable);
        await act(async () => { byLabel(tree, "Fair").props.onPress(); });
        await act(async () => { jest.advanceTimersByTime(900); });
        expect(tree.root.findByProps({ testID: "max-charge" }).props.children).toBe("$250");
        expect(tree.root.findAllByProps({ testID: "deposit-lowered-notice" })).toHaveLength(0);
        expect(all(tree)).not.toContain("We lowered your deposit");
        expect(tree.root.findAll((n) => typeof n.props.onChangeText === "function" && n.props.value === "40").length).toBeGreaterThan(0);
      });

      it("is lowered, with a notice, only when the item is now worth less than that", async () => {
        mockApiRequest.mockResolvedValue({ ok: true, json: async () => preview(25) });
        const tree = await mountEdit(rentable);
        await act(async () => { byLabel(tree, "Fair").props.onPress(); });
        await act(async () => { jest.advanceTimersByTime(900); });
        expect(tree.root.findByProps({ testID: "max-charge" }).props.children).toBe("$25");
        expect(tree.root.findByProps({ testID: "deposit-lowered-notice" }).props.children).toBe("We lowered your deposit to $25: the item is now valued at $25, and a deposit can't be more than that.");
        expect(tree.root.findAll((n) => typeof n.props.onChangeText === "function" && n.props.value === "25").length).toBeGreaterThan(0);
        expect(depositBox(tree).length).toBeGreaterThan(0);
      });
    });

    it("never estimates a swap-only or gift item", async () => {
      const tree = await mountEdit({ isLendable: false, isSwappable: true });
      await act(async () => { byLabel(tree, "Fair").props.onPress(); });
      await act(async () => { jest.advanceTimersByTime(2000); });
      expect(previewCalls()).toHaveLength(0);
    });
  });

  it("saves with PATCH, sending the kept photos and no valuation token when nothing it depends on changed", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, json: async () => ({}) });
    const tree = await mountEdit();
    await act(async () => { tree.root.findByProps({ testID: "item-form-submit" }).props.onPress(); });
    const patch = mockApiRequest.mock.calls.find((c) => c[0] === "PATCH");
    expect(patch?.[1]).toBe("/api/items/7");
    const sent = patch?.[2] as { get?: (key: string) => unknown; _parts?: [string, unknown][] };
    const field = (key: string) => (typeof sent?.get === "function" ? sent.get(key) : Object.fromEntries(sent?._parts ?? [])[key]);
    expect(field("existingPhotos")).toBe(JSON.stringify(["drill.jpg"]));
    expect(field("valuationToken") ?? undefined).toBeUndefined();
    expect(field("name")).toBe("Cordless drill");
  });

  describe("pending requests and the maximum charge", () => {
    const patches = () => mockApiRequest.mock.calls.filter((c) => c[0] === "PATCH");
    const field = (call: unknown[], key: string) => {
      const sent = call[2] as { get?: (key: string) => unknown; _parts?: [string, unknown][] };
      return typeof sent?.get === "function" ? sent.get(key) : Object.fromEntries(sent?._parts ?? [])[key];
    };
    const submit = async (tree: renderer.ReactTestRenderer) => { await act(async () => { tree.root.findByProps({ testID: "item-form-submit" }).props.onPress(); }); };
    const typeInto = async (tree: renderer.ReactTestRenderer, current: string, next: string) => {
      const input = tree.root.findAll((n) => n.props.value === current && typeof n.props.onChangeText === "function")[0];
      await act(async () => { input.props.onChangeText(next); });
    };
    const alertButton = (spy: jest.SpyInstance, label: string) => (spy.mock.calls[spy.mock.calls.length - 1][2] as { text: string; onPress?: () => void }[]).find((b) => b.text === label)!;
    let alertSpy: jest.SpyInstance;
    // The warning only; a finished save also shows a "Saved!" alert.
    const declineAlerts = () => alertSpy.mock.calls.filter((c) => c[0] === "Decline pending requests?");
    beforeEach(() => { alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {}); mockApiRequest.mockResolvedValue({ ok: true, json: async () => ({}) }); });
    afterEach(() => alertSpy.mockRestore());

    it("warns with the count before saving a change that declines pending requests, and sends the confirmation", async () => {
      const tree = await mountEdit({ pendingRequestCount: 2 });
      await typeInto(tree, "An 18 volt cordless drill with two batteries.", "An 18 volt cordless drill with three batteries and a case.");
      await submit(tree);
      expect(alertSpy).toHaveBeenLastCalledWith("Decline pending requests?", "Saving these changes will decline 2 pending requests.", expect.any(Array));
      expect(patches()).toHaveLength(0);
      await act(async () => { alertButton(alertSpy, "Save changes").onPress!(); });
      expect(patches()).toHaveLength(1);
      expect(field(patches()[0], "confirmDeclinePending")).toBe("true");
    });

    it("uses the singular for one pending request", async () => {
      const tree = await mountEdit({ pendingRequestCount: 1 });
      await typeInto(tree, "An 18 volt cordless drill with two batteries.", "A different description of the cordless drill.");
      await submit(tree);
      expect(alertSpy.mock.calls[0][1]).toBe("Saving these changes will decline 1 pending request.");
    });

    it("cancelling the warning saves nothing", async () => {
      const tree = await mountEdit({ pendingRequestCount: 2 });
      await act(async () => { byLabel(tree, "Fair").props.onPress(); });
      await submit(tree);
      expect(alertButton(alertSpy, "Cancel").onPress).toBeUndefined();
      expect(patches()).toHaveLength(0);
    });

    it("does not warn for a name change alone", async () => {
      const tree = await mountEdit({ pendingRequestCount: 3 });
      await typeInto(tree, "Cordless drill", "Cordless drill 18V");
      await submit(tree);
      expect(declineAlerts()).toHaveLength(0);
      expect(patches()).toHaveLength(1);
      expect(field(patches()[0], "confirmDeclinePending") ?? undefined).toBeUndefined();
    });

    it("does not warn for a category change alone", async () => {
      const tree = await mountEdit({ pendingRequestCount: 3, isLendable: false, isSwappable: true });
      await act(async () => { byLabel(tree, "Tools & Equipment").props.onPress(); });
      await act(async () => { byLabel(tree, "Electronics").props.onPress(); });
      await submit(tree);
      expect(declineAlerts()).toHaveLength(0);
      expect(patches()).toHaveLength(1);
    });

    it("does not warn when nothing was changed, or when no request is pending", async () => {
      const unchanged = await mountEdit({ pendingRequestCount: 3 });
      await submit(unchanged);
      expect(declineAlerts()).toHaveLength(0);
      expect(patches()).toHaveLength(1);
      const none = await mountEdit({ pendingRequestCount: 0 });
      await act(async () => { byLabel(none, "Fair").props.onPress(); });
      mockApiRequest.mockResolvedValue({ ok: true, json: async () => ({ valuationToken: "t", maxCharge: 100, replacementValue: 100, borrowRentBlocked: false }) });
      await act(async () => { none.root.findByProps({ testID: "item-form-submit" }).props.onPress(); });
      expect(declineAlerts()).toHaveLength(0);
    });

    it("warns for a changed listing type or price range too", async () => {
      const types = await mountEdit({ pendingRequestCount: 2, isLendable: true, isSwappable: false });
      await act(async () => { await byLabel(types, "Swap It").props.onPress(); });
      await submit(types);
      expect(declineAlerts()).toHaveLength(1);
      const price = await mountEdit({ pendingRequestCount: 2, isLendable: false, isSwappable: true });
      await act(async () => { byLabel(price, "Under $50").props.onPress(); });
      await submit(price);
      expect(declineAlerts()).toHaveLength(2);
    });

    it("when the server says requests will be declined, asks with the server's count and retries with the confirmation", async () => {
      const tree = await mountEdit({ pendingRequestCount: 0 });
      mockApiRequest.mockRejectedValueOnce(Object.assign(new Error("Pending requests will be declined"), { code: "PENDING_REQUESTS_WILL_BE_DECLINED", count: 3 }));
      await submit(tree);
      expect(alertSpy).toHaveBeenLastCalledWith("Decline pending requests?", "Saving these changes will decline 3 pending requests.", expect.any(Array));
      await act(async () => { alertButton(alertSpy, "Save changes").onPress!(); });
      expect(patches()).toHaveLength(2);
      expect(field(patches()[1], "confirmDeclinePending")).toBe("true");
    });

    it("shows the server's message when it refuses a locked item", async () => {
      const tree = await mountEdit();
      mockApiRequest.mockRejectedValueOnce(Object.assign(new Error("This item can't be edited while it has an active request."), { code: "ITEM_LOCKED_ACTIVE_REQUEST" }));
      await submit(tree);
      expect(alertSpy).toHaveBeenLastCalledWith("Couldn't save changes", "This item can't be edited while it has an active request.");
    });

    describe("when the server's valuation differs from the preview", () => {
      beforeEach(() => jest.useFakeTimers());
      afterEach(() => jest.useRealTimers());
      const preview = { valuationToken: "tok", currency: "CAD", valuationSource: "ai", replacementValue: 100, maxCharge: 100, borrowDepositBase: 20, rentalDeposit: 30, rentalWeeklyRate: 12, borrowRentCap: 2000, borrowRentBlocked: false, borrowRentMessage: null, reestimatesRemaining: 3, reestimateLimitReached: false };

      it("sends the expected maximum charge, and on VALUATION_CHANGED asks, shows the new value and resubmits with it", async () => {
        const tree = await mountEdit();
        mockApiRequest.mockImplementation(async (method: string, url: string) => {
          if (url === "/api/valuation/preview") return { ok: true, json: async () => preview };
          if (method === "PATCH" && patches().length === 1) throw Object.assign(new Error("changed"), { code: "VALUATION_CHANGED", maxCharge: 250, previousMaxCharge: 100 });
          return { ok: true, json: async () => ({}) };
        });
        await act(async () => { byLabel(tree, "Fair").props.onPress(); });
        await act(async () => { jest.advanceTimersByTime(900); });
        expect(tree.root.findByProps({ testID: "max-charge" }).props.children).toBe("$100");
        await submit(tree);
        expect(patches()).toHaveLength(1);
        expect(field(patches()[0], "expectedMaxCharge")).toBe("100");
        expect(alertSpy).toHaveBeenLastCalledWith("Maximum charge changed", "The maximum charge is now $250 (it was $100). Save with the new value?", expect.any(Array));
        expect(patches()).toHaveLength(1);
        await act(async () => { alertButton(alertSpy, "Save").onPress!(); });
        expect(patches()).toHaveLength(2);
        expect(field(patches()[1], "expectedMaxCharge")).toBe("250");
        expect(tree.root.findByProps({ testID: "max-charge" }).props.children).toBe("$250");
      });

      it("cancelling leaves the owner on the form with nothing more saved", async () => {
        const tree = await mountEdit();
        mockApiRequest.mockImplementation(async (method: string, url: string) => {
          if (url === "/api/valuation/preview") return { ok: true, json: async () => preview };
          throw Object.assign(new Error("changed"), { code: "VALUATION_CHANGED", maxCharge: 250, previousMaxCharge: 100 });
        });
        await act(async () => { byLabel(tree, "Fair").props.onPress(); });
        await act(async () => { jest.advanceTimersByTime(900); });
        await submit(tree);
        expect(alertButton(alertSpy, "Cancel").onPress).toBeUndefined();
        expect(patches()).toHaveLength(1);
      });
    });
  });
});

describe("rental deposit minimum", () => {
  const patches = () => mockApiRequest.mock.calls.filter((c) => c[0] === "PATCH");
  const submit = async (tree: renderer.ReactTestRenderer) => { await act(async () => { tree.root.findByProps({ testID: "item-form-submit" }).props.onPress(); }); };
  const typeInto = async (tree: renderer.ReactTestRenderer, current: string, next: string) => {
    const input = tree.root.findAll((n) => n.props.value === current && typeof n.props.onChangeText === "function")[0];
    await act(async () => { input.props.onChangeText(next); });
  };
  let alertSpy: jest.SpyInstance;
  beforeEach(() => { alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {}); mockApiRequest.mockResolvedValue({ ok: true, json: async () => ({}) }); });
  afterEach(() => alertSpy.mockRestore());
  const rentable = { isLendable: false, isRentable: true, dollarsPrice: "12", rentalSecurityDeposit: "40" };

  it("a deposit typed below $5, including $0, shows 'Minimum deposit is $5' and is not saved", async () => {
    const tree = await mountEdit(rentable);
    expect(all(tree)).not.toContain("Minimum deposit is $5");
    await typeInto(tree, "40", "0");
    expect(all(tree)).toContain("Minimum deposit is $5");
    await submit(tree);
    expect(patches()).toHaveLength(0);
    await typeInto(tree, "0", "4");
    expect(all(tree)).toContain("Minimum deposit is $5");
    await submit(tree);
    expect(patches()).toHaveLength(0);
  });

  it("$5 or more saves, and the amount sent is never below $5", async () => {
    const tree = await mountEdit(rentable);
    await typeInto(tree, "40", "5");
    expect(all(tree)).not.toContain("Minimum deposit is $5");
    await submit(tree);
    const sent = patches()[0]?.[2] as { get?: (key: string) => unknown; _parts?: [string, unknown][] };
    const field = (key: string) => (typeof sent?.get === "function" ? sent.get(key) : Object.fromEntries(sent?._parts ?? [])[key]);
    expect(field("rentalSecurityDeposit")).toBe("5");
  });

  it("a listing saved with no deposit (0) starts on the suggestion and is not flagged", async () => {
    const tree = await mountEdit({ ...rentable, rentalSecurityDeposit: "0" });
    expect(all(tree)).not.toContain("Minimum deposit is $5");
  });
});

describe("item type detection from the name", () => {
  function CreateHarness() {
    const form = useItemForm({ mode: "create" });
    return <ItemForm form={form} mode="create" submitLabel="List Item" submitting={false} onSubmit={() => {}} />;
  }
  const detectCalls = () => mockApiRequest.mock.calls.filter((c) => c[1] === "/api/detect-category");
  const leaveName = async (tree: renderer.ReactTestRenderer, name: string) => {
    const input = tree.root.findByProps({ placeholder: "e.g., Baby Stroller, Power Drill..." });
    await act(async () => { input.props.onChangeText(name); });
    await act(async () => { tree.root.findByProps({ placeholder: "e.g., Baby Stroller, Power Drill..." }).props.onBlur(); });
  };
  const mountCreate = async () => { let tree!: renderer.ReactTestRenderer; await act(async () => { tree = renderer.create(<CreateHarness />); }); return tree; };

  it("after a 'Not now' the same name is tried again once the permission is given, and is not asked twice after an answer", async () => {
    mockApiRequest.mockResolvedValue({ ok: true, json: async () => ({ category: "Tools & Equipment" }) });
    mockEnsureAiConsent.mockResolvedValueOnce(false);
    const tree = await mountCreate();
    await leaveName(tree, "Cordless drill");
    expect(detectCalls()).toHaveLength(0);
    await leaveName(tree, "Cordless drill");
    expect(detectCalls()).toHaveLength(1);
    await leaveName(tree, "Cordless drill");
    expect(detectCalls()).toHaveLength(1);
  });

  it("a failed answer (an error, or a refusal) does not use up the name", async () => {
    mockApiRequest.mockRejectedValueOnce(new Error("AI is down")).mockResolvedValueOnce({ ok: false, json: async () => ({}) }).mockResolvedValue({ ok: true, json: async () => ({ category: "Tools & Equipment" }) });
    const tree = await mountCreate();
    await leaveName(tree, "Cordless drill");
    await leaveName(tree, "Cordless drill");
    await leaveName(tree, "Cordless drill");
    await leaveName(tree, "Cordless drill");
    expect(detectCalls()).toHaveLength(3);
  });
});

describe("waiting for the value", () => {
  let appState: (state: string) => void;
  beforeEach(() => {
    jest.useFakeTimers();
    mockConnected = true;
    jest.spyOn(AppState, "addEventListener").mockImplementation(((_type: string, listener: (state: string) => void) => {
      appState = listener;
      return { remove: () => {} };
    }) as never);
  });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  const value = (maxCharge: number) => ({
    ok: true,
    json: async () => ({
      valuationToken: "tok", currency: "CAD", valuationSource: "ai", replacementValue: maxCharge, maxCharge, borrowDepositBase: 20,
      rentalDeposit: 30, rentalWeeklyRate: 12, borrowRentCap: 2000, borrowRentBlocked: false, borrowRentMessage: null,
    }),
  });
  const slow = () => {
    let answer!: (maxCharge: number) => void;
    mockApiRequest.mockImplementationOnce(() => new Promise((resolve) => { answer = (maxCharge) => resolve(value(maxCharge)); }));
    return (maxCharge: number) => act(async () => { answer(maxCharge); });
  };
  const dropped = () => new TypeError("Network request failed");
  const wait = (ms = 900) => act(async () => { jest.advanceTimersByTime(ms); });
  const has = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findAll((n) => n.props.testID === testID).length > 0;
  const maxCharge = (tree: renderer.ReactTestRenderer) => tree.root.findByProps({ testID: "max-charge" }).props.children;
  const unvalued = () => mountEdit({ replacementValue: null, maxCharge: null });

  it("says it is still working through a slow answer, then shows the value", async () => {
    const answer = slow();
    const tree = await unvalued();
    await wait();
    await wait(90_000);
    expect(all(tree)).toContain("Still working out the value…");
    expect(previewCalls()).toHaveLength(1);
    await answer(600);
    expect(maxCharge(tree)).toBe("$600");
    expect(all(tree)).not.toContain("Still working out the value…");
  });

  it("recovers from a dropped connection by itself", async () => {
    mockApiRequest.mockRejectedValueOnce(dropped()).mockResolvedValue(value(600));
    const tree = await unvalued();
    await wait();
    expect(previewCalls()).toHaveLength(2);
    expect(maxCharge(tree)).toBe("$600");
    expect(has(tree, "valuation-failed")).toBe(false);
  });

  it("offers 'Try again' when the retry fails too, without blaming the connection, and the button works", async () => {
    mockApiRequest.mockRejectedValue(dropped());
    const tree = await unvalued();
    await wait();
    expect(previewCalls()).toHaveLength(2);
    expect(all(tree)).toContain("We couldn't get the value. Try again.");
    expect(all(tree)).not.toMatch(/connection/i);
    mockApiRequest.mockResolvedValue(value(600));
    await act(async () => { tree.root.findByProps({ testID: "valuation-retry" }).props.onPress(); });
    expect(maxCharge(tree)).toBe("$600");
    expect(has(tree, "valuation-failed")).toBe(false);
  });

  it("mentions the connection only when the phone is offline", async () => {
    mockConnected = false;
    mockApiRequest.mockRejectedValue(dropped());
    const tree = await unvalued();
    await wait();
    expect(all(tree)).toContain("We couldn't get the value. Check your connection and try again.");
  });

  it("asks again when the app reopens after being away while waiting", async () => {
    slow(); // never answers: the phone dropped it
    const tree = await unvalued();
    await wait();
    mockApiRequest.mockResolvedValue(value(600));
    await act(async () => { appState("background"); });
    await act(async () => { appState("active"); });
    expect(previewCalls()).toHaveLength(2);
    expect(maxCharge(tree)).toBe("$600");
  });

  it("does not ask again on reopening once the value has arrived", async () => {
    mockApiRequest.mockResolvedValue(value(600));
    await unvalued();
    await wait();
    await act(async () => { appState("background"); appState("active"); });
    expect(previewCalls()).toHaveLength(1);
  });

  it("ignores an old answer after the owner changed the item", async () => {
    const old = slow();
    const tree = await unvalued();
    await wait();
    mockApiRequest.mockResolvedValue(value(250));
    await act(async () => { byLabel(tree, "Fair").props.onPress(); });
    await wait();
    await old(600);
    expect(maxCharge(tree)).toBe("$250");
  });
});
