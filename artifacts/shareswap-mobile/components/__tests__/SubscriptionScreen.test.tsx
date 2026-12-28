import React, { act } from "react";
import { Alert, Platform } from "react-native";
import renderer from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockApiGet = jest.fn();
const mockApiPost = jest.fn();
const mockPurchaseMember = jest.fn();
const mockRestore = jest.fn();
const mockOpenURL = jest.fn();
let mockOffering: { priceString: string; currencyCode: string | null } | null = { priceString: "$4.99", currencyCode: "CAD" };
const mockAlert = jest.spyOn(Alert, "alert");

jest.mock("@/lib/api", () => ({ apiGet: (...a: unknown[]) => mockApiGet(...a), apiPost: (...a: unknown[]) => mockApiPost(...a), BASE_URL: "https://shareswap.test" }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0d9488", primaryForeground: "#fff", foreground: "#0f172a", mutedForeground: "#64748b", muted: "#f1f5f9", background: "#fff", card: "#fff", border: "#e2e8f0" }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-router", () => ({ useFocusEffect: () => {}, useLocalSearchParams: () => ({}), useRouter: () => ({ push: jest.fn() }) }));
jest.mock("expo-haptics", () => ({ impactAsync: jest.fn(), ImpactFeedbackStyle: { Light: "light" } }));
jest.mock("expo-linking", () => ({ openURL: (...a: unknown[]) => mockOpenURL(...a), addEventListener: () => ({ remove: jest.fn() }), createURL: (p: string) => `shareswap:/${p}` }));
jest.mock("@/components/PageHeader", () => ({ PageHeader: () => null }));
jest.mock("@/components/PendingPlanBanner", () => ({ PendingPlanBanner: () => null }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("@/lib/purchases", () => ({
  purchasesAvailable: () => true,
  getMemberOffering: async () => mockOffering,
  purchaseMember: (...a: unknown[]) => mockPurchaseMember(...a),
  restoreMemberPurchases: (...a: unknown[]) => mockRestore(...a),
}));

import SubscriptionScreen from "../../app/subscription";
import { APPLE_MANAGE_URL } from "@/lib/subscriptionSource";

const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const mounted: renderer.ReactTestRenderer[] = [];
const clients: QueryClient[] = [];
const pressables = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll((n) => typeof n.props.onPress === "function" && textOf(n).includes(label));

const FREE = { subscriptionTier: "free", stripeSubscriptionId: null, stripeSubscriptionStatus: null, monthlyBorrowCount: 1, monthlyBorrowResetAt: null, source: null, proAvailable: false, rentalFeeNote: "No rental fees until June 2027" };
const MEMBER = (source: "apple" | "google" | "stripe") => ({
  ...FREE, subscriptionTier: "member", source,
  stripeSubscriptionStatus: source === "stripe" ? "active" : null, stripeSubscriptionId: source === "stripe" ? "sub_1" : null,
  currentPeriodEnd: "2027-01-05T00:00:00.000Z", storeExpiresAt: source === "stripe" ? null : "2027-01-05T00:00:00.000Z", storeWillRenew: true, storeBillingIssue: false,
});

async function mount(status: object, os: "ios" | "android" = "ios") {
  (Platform as { OS: string }).OS = os;
  mockApiGet.mockImplementation(async (path: string) => (path === "/api/subscription/status" ? status : { hasPaymentMethod: false, paymentMethod: null }));
  // Mutations are kept for 5 minutes by default: that timer would keep Jest from exiting.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  clients.push(client);
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<QueryClientProvider client={client}><SubscriptionScreen /></QueryClientProvider>); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  mounted.push(tree);
  return tree;
}

afterEach(() => {
  while (mounted.length) { const tree = mounted.pop()!; act(() => { tree.unmount(); }); }
  while (clients.length) clients.pop()!.clear();
});
beforeEach(() => {
  mockOffering = { priceString: "$4.99", currencyCode: "CAD" }; mockAlert.mockReset().mockImplementation(() => {});
  mockApiGet.mockReset(); mockApiPost.mockReset().mockResolvedValue({}); mockPurchaseMember.mockReset(); mockRestore.mockReset(); mockOpenURL.mockReset().mockResolvedValue(undefined);
});
afterAll(() => { (Platform as { OS: string }).OS = "ios"; });

describe("the Subscription screen in the iOS and Android apps", () => {
  test("a Free member buys Member through the store at the store's price, never through Stripe", async () => {
    mockPurchaseMember.mockResolvedValue({ status: "purchased" });
    const tree = await mount(FREE);
    const buy = pressables(tree, "Subscribe — $4.99 CAD/mo");
    expect(buy.length).toBeGreaterThan(0);
    await act(async () => { await buy[0].props.onPress(); });
    expect(mockPurchaseMember).toHaveBeenCalledTimes(1);
    expect(mockApiPost).toHaveBeenCalledWith("/api/subscription/iap/sync", {});
    expect(mockApiPost.mock.calls.map((c) => c[0])).not.toContain("/api/subscription/subscribe");
    expect(mockApiPost.mock.calls.map((c) => c[0])).not.toContain("/api/subscription/checkout");
  });

  test("cancelling the store sheet is silent: no sync, no error", async () => {
    mockPurchaseMember.mockResolvedValue({ status: "cancelled" });
    const tree = await mount(FREE);
    await act(async () => { await pressables(tree, "Subscribe — $4.99 CAD/mo")[0].props.onPress(); });
    expect(mockApiPost).not.toHaveBeenCalled();
  });

  test("shows the store's renewal terms, Restore purchases, Terms and Privacy; and Restore asks the store then the server", async () => {
    mockRestore.mockResolvedValue(true);
    const tree = await mount(FREE);
    const text = textOf(tree.root);
    expect(text).toContain("charged to your Apple ID");
    expect(text).toContain("$4.99 CAD per month");
    expect(text).toContain("Terms of Use");
    expect(text).toContain("Privacy Policy");
    await act(async () => { await pressables(tree, "Restore purchases")[0].props.onPress(); });
    expect(mockRestore).toHaveBeenCalledTimes(1);
    expect(mockApiPost).toHaveBeenCalledWith("/api/subscription/iap/sync", {});
  });

  test("Android shows Google's terms", async () => {
    const text = textOf((await mount(FREE, "android")).root);
    expect(text).toContain("Google Play account");
    expect(text).not.toContain("Apple ID");
  });

  test("an Apple member manages in the App Store and sees no Stripe billing button", async () => {
    const tree = await mount(MEMBER("apple"));
    expect(textOf(tree.root)).not.toContain("Manage billing");
    const manage = pressables(tree, "Manage in App Store");
    expect(manage.length).toBeGreaterThan(0);
    await act(async () => { manage[0].props.onPress(); });
    expect(mockOpenURL).toHaveBeenCalledWith(APPLE_MANAGE_URL);
    expect(textOf(tree.root)).toContain("Renews on");
  });

  test("a Google member manages in Google Play", async () => {
    const tree = await mount(MEMBER("google"), "android");
    expect(pressables(tree, "Manage in Google Play").length).toBeGreaterThan(0);
    expect(textOf(tree.root)).not.toContain("Manage billing");
  });

  test("on iOS a web subscriber gets words only: no button and no link to manage or buy", async () => {
    const tree = await mount(MEMBER("stripe"), "ios");
    const text = textOf(tree.root);
    expect(text).toContain("You subscribed on the web. Manage your plan at shareswap.app.");
    expect(text).not.toContain("Manage billing");
    expect(pressables(tree, "shareswap.app")).toHaveLength(0);
    expect(mockOpenURL).not.toHaveBeenCalled();
  });

  test("on Android a web subscriber also gets words only: no Stripe button, no link", async () => {
    const tree = await mount(MEMBER("stripe"), "android");
    expect(textOf(tree.root)).toContain("You subscribed on the web. Manage your plan at shareswap.app.");
    expect(textOf(tree.root)).not.toContain("Manage billing");
    expect(pressables(tree, "shareswap.app")).toHaveLength(0);
    expect(mockOpenURL).not.toHaveBeenCalled();
    expect(mockApiPost).not.toHaveBeenCalledWith("/api/subscription/portal", expect.anything());
  });

  test("a cancelled store plan says it ends rather than renews", async () => {
    const tree = await mount({ ...MEMBER("apple"), storeWillRenew: false });
    const text = textOf(tree.root);
    expect(text).toContain("Ends on");
    expect(text).toContain("won't renew");
  });

  test("Pro stays out of the screen while it is hidden", async () => {
    const text = textOf((await mount(FREE)).root);
    expect(text).not.toContain("Pro");
    expect(text).not.toContain("4%");
  });

  // ── Prices: only the store's own, with its currency ──
  test("every price on the screen is the store's, with its currency; nothing is hardcoded", async () => {
    mockOffering = { priceString: "$3.99", currencyCode: "USD" };
    const text = textOf((await mount(FREE)).root);
    expect(text).toContain("Subscribe — $3.99 USD/mo");
    expect(text).toContain("$3.99 USD / month");
    expect(text).toContain("$3.99 USD per month");
    expect(text).not.toContain("$4.99");
  });

  test("a Member's header and Amount row show the store's price too", async () => {
    mockOffering = { priceString: "$3.99", currencyCode: "USD" };
    const text = textOf((await mount(MEMBER("apple"))).root);
    expect(text).toContain("$3.99 USD/mo");
    expect(text).not.toContain("$4.99");
  });

  test("until the store's price has loaded, or when the store has none, no price is shown anywhere", async () => {
    mockOffering = null;
    const text = textOf((await mount(FREE)).root);
    expect(text).not.toMatch(/\$[1-9]/);
    expect(text).not.toContain("$4.99");
    expect(text).not.toContain("Member costs $");
    expect(pressables(await mount(FREE), "Subscribe — ")).toHaveLength(0);
    const member = textOf((await mount(MEMBER("apple"))).root);
    expect(member).not.toContain("Amount");
    expect(member).not.toContain("$4.99");
  });

  test("a web subscriber on iPhone sees no hardcoded Member price either", async () => {
    mockOffering = null;
    expect(textOf((await mount(MEMBER("stripe"))).root)).not.toContain("$4.99");
  });

  // ── Restore purchases ──
  test("Free: a short line above Restore purchases, and the restore link is not inside a plan card", async () => {
    const text = textOf((await mount(FREE)).root);
    expect(text).toContain("Already paid for Member? Restore it here.");
    expect(text).toContain("Restore purchases");
  });

  test("Member: Restore purchases is a small link under Manage in App Store, once, without the Free hint", async () => {
    const tree = await mount(MEMBER("apple"));
    const text = textOf(tree.root);
    expect(text).not.toContain("Already paid for Member?");
    expect(pressables(tree, "Restore purchases").length).toBeGreaterThan(0);
    expect(text.indexOf("Manage in App Store")).toBeGreaterThan(-1);
    expect(text.indexOf("Restore purchases")).toBeGreaterThan(text.indexOf("Manage in App Store"));
    expect(text.match(/Restore purchases/g)).toHaveLength(1);
  });

  test("Restore, plan found for a Free member: 'Your Member plan is back.'", async () => {
    mockRestore.mockResolvedValue(true);
    const tree = await mount(FREE);
    await act(async () => { await pressables(tree, "Restore purchases")[0].props.onPress(); });
    expect(mockAlert).toHaveBeenCalledWith("Purchases restored", "Your Member plan is back.");
  });

  test("Restore, Member already active: 'You're all set. Your Member plan is active.'", async () => {
    mockRestore.mockResolvedValue(true);
    const tree = await mount(MEMBER("apple"));
    await act(async () => { await pressables(tree, "Restore purchases")[0].props.onPress(); });
    expect(mockAlert).toHaveBeenCalledWith("All set", "You're all set. Your Member plan is active.");
  });

  test("Restore, nothing found: names the Apple account on iPhone and the Google account on Android", async () => {
    mockRestore.mockResolvedValue(false);
    let tree = await mount(FREE, "ios");
    await act(async () => { await pressables(tree, "Restore purchases")[0].props.onPress(); });
    expect(mockAlert).toHaveBeenLastCalledWith("Nothing to restore", "We couldn't find a Member plan on this Apple account.");
    tree = await mount(FREE, "android");
    await act(async () => { await pressables(tree, "Restore purchases")[0].props.onPress(); });
    expect(mockAlert).toHaveBeenLastCalledWith("Nothing to restore", "We couldn't find a Member plan on this Google account.");
  });
});
