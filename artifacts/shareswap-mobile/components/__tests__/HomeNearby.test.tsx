import React, { act } from "react";
import renderer from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

let mockUser: Record<string, unknown> | null = {};
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn() };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("@expo/vector-icons", () => {
  const mockReact = require("react");
  const { View } = require("react-native");
  const icon = (props: object) => mockReact.createElement(View, props);
  return { Feather: icon, MaterialCommunityIcons: icon };
});
jest.mock("lucide-react-native", () => ({ HandHeart: () => null, ArrowLeftRight: () => null, Coins: () => null }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0d9488", primaryForeground: "#fff", foreground: "#111", mutedForeground: "#666", background: "#fff", card: "#fff", border: "#ddd", secondary: "#eee", muted: "#f5f5f5" }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), photoUrl: (raw: string) => raw }));
jest.mock("@/components/NotificationBell", () => ({ NotificationBell: () => null }));
jest.mock("@/components/EmailVerificationBanner", () => ({ EmailVerificationBanner: () => null }));
jest.mock("@/components/DeletionPendingBanner", () => ({ DeletionPendingBanner: () => null }));
jest.mock("@/components/VerificationNudge", () => ({ VerificationNudge: () => null }));
jest.mock("@/components/LocationStep", () => ({ LocationStep: () => null }));

import HomeScreen from "../../app/(tabs)/index";
import { apiGet } from "@/lib/api";

const LADDER = { id: 1, name: "Ladder", city: "Vancouver", distance: 3.2, isLendable: true, photos: [], shareCoinsReward: "1", ownerId: 9 };
const nearbyCalls = () => (apiGet as jest.Mock).mock.calls.map((c) => c[0] as string).filter((u) => u.startsWith("/api/items/nearby"));
// Every piece of text on screen (the rendered tree itself has circular props, so it is walked by its children only).
const collect = (node: renderer.ReactTestRendererJSON | renderer.ReactTestRendererJSON[] | string | null): string[] =>
  node === null ? [] : typeof node === "string" ? [node] : Array.isArray(node) ? node.flatMap(collect) : (node.children ?? []).flatMap(collect);
const textOf = (tree: renderer.ReactTestRenderer) => collect(tree.toJSON()).join("");
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

const mounted: { tree: renderer.ReactTestRenderer; client: QueryClient }[] = [];
afterEach(() => {
  for (const { tree, client } of mounted.splice(0)) {
    tree.unmount();
    client.clear();
  }
});

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<QueryClientProvider client={client}><HomeScreen /></QueryClientProvider>); });
  await flush();
  mounted.push({ tree, client });
  return tree;
}
const searchFor = async (tree: renderer.ReactTestRenderer, text: string) => {
  const input = tree.root.findAll((n) => typeof n.props.placeholder === "string" && /search/i.test(n.props.placeholder) && typeof n.props.onChangeText === "function")[0];
  await act(async () => { input.props.onChangeText(text); });
  await flush();
};

beforeEach(() => {
  mockRouter.push.mockClear();
  mockUser = { id: 1, defaultCity: "Vancouver", defaultPostalCode: "V6B", defaultLatitude: "49.2788", defaultLongitude: "-123.1139", locationRadius: 25, hasCompletedLocationSetup: true };
  (apiGet as jest.Mock).mockReset().mockImplementation(async (url: string) => (url.startsWith("/api/items/nearby") && !url.includes("type=gift") ? [LADDER] : []));
});

test("browsing asks only for items within the saved radius, nearest first, and shows approximate distances", async () => {
  const tree = await mount();
  expect(nearbyCalls()[0]).toBe("/api/items/nearby?latitude=49.2788&longitude=-123.1139&radius=25");
  expect((apiGet as jest.Mock).mock.calls.some((c) => c[0] === "/api/items")).toBe(false);
  expect(textOf(tree)).toContain("Ladder");
  expect(textOf(tree)).toContain("~3 km");
});

test("Free Gifts excludes ordinary listings even if the gift endpoint returns them", async () => {
  const gift = { ...LADDER, id: 2, name: "Gift vase", isGift: true };
  const icePlant = { ...LADDER, id: 3, name: "ice plant", isGift: false, shareType: "gift" };
  (apiGet as jest.Mock).mockImplementation(async (url: string) =>
    url.startsWith("/api/items/nearby") ? [LADDER, icePlant, gift] : []);
  const tree = await mount();
  expect(textOf(tree)).toContain("Free Gifts1 available");
  expect(textOf(tree).match(/Claim Gift/g)).toHaveLength(1);
  expect(textOf(tree)).toContain("ice plant");
});

test("Free Gifts stays hidden when no listing has Gift enabled", async () => {
  const icePlant = { ...LADDER, name: "ice plant", isGift: false, shareType: "gift" };
  (apiGet as jest.Mock).mockImplementation(async (url: string) =>
    url.startsWith("/api/items/nearby") ? [icePlant] : []);
  const tree = await mount();
  expect(textOf(tree)).not.toContain("Free Gifts");
  expect(textOf(tree)).toContain("ice plant");
});

test("the nearby fallback includes only listings with Gift enabled", async () => {
  const gift = { ...LADDER, id: 2, name: "Gift vase", isGift: true };
  (apiGet as jest.Mock).mockImplementation(async (url: string) =>
    url.startsWith("/api/items/nearby") && !url.includes("type=gift") ? [LADDER, gift] : []);
  const tree = await mount();
  expect(textOf(tree)).toContain("Free Gifts1 available");
  expect(textOf(tree).match(/Claim Gift/g)).toHaveLength(1);
});

test("a search stays within the radius: it never asks for every item", async () => {
  const tree = await mount();
  await searchFor(tree, "ladder");
  expect(textOf(tree)).toContain("Ladder");
  await searchFor(tree, "zebra");
  expect((apiGet as jest.Mock).mock.calls.some((c) => c[0] === "/api/items")).toBe(false);
});

test("a search with nothing nearby says Nothing within X km, and Search a wider area widens the search for browsing too", async () => {
  const tree = await mount();
  await searchFor(tree, "zebra");
  expect(textOf(tree)).toContain("Nothing within 25 km");
  const wider = tree.root.findAllByProps({ testID: "search-wider" })[0];
  await act(async () => { wider.props.onPress(); });
  await flush();
  expect(nearbyCalls().some((u) => u.endsWith("radius=50"))).toBe(true);
  expect(textOf(tree)).toContain("Nothing within 50 km");
});

test("at the widest radius there is no wider search to offer", async () => {
  mockUser = { ...(mockUser as object), locationRadius: 200 };
  const tree = await mount();
  await searchFor(tree, "zebra");
  expect(textOf(tree)).toContain("Nothing within 200 km");
  expect(tree.root.findAllByProps({ testID: "search-wider" })).toHaveLength(0);
});

test("browsing with nothing nearby offers the same wider search, and never shows everything", async () => {
  (apiGet as jest.Mock).mockImplementation(async () => []);
  const tree = await mount();
  expect(textOf(tree)).toContain("Nothing within 25 km");
  expect(tree.root.findAllByProps({ testID: "search-wider" }).length).toBeGreaterThan(0);
  expect((apiGet as jest.Mock).mock.calls.some((c) => c[0] === "/api/items")).toBe(false);
});

describe("signed out", () => {
  test("Home says Sign in to browse, with a Sign In button, and never Nothing within X km or Search a wider area", async () => {
    mockUser = null;
    const tree = await mount();
    expect(textOf(tree)).toContain("Sign in to browse");
    expect(textOf(tree)).not.toContain("Nothing within");
    expect(textOf(tree)).not.toContain("Search a wider area");
    expect(tree.root.findAllByProps({ testID: "search-wider" })).toHaveLength(0);
    await act(async () => { tree.root.findByProps({ testID: "sign-in-button" }).props.onPress(); });
    expect(mockRouter.push).toHaveBeenCalledWith("/login");
    expect((apiGet as jest.Mock).mock.calls.some((c) => String(c[0]).startsWith("/api/items"))).toBe(false);
  });

  test("a search while signed out gets the same prompt", async () => {
    mockUser = null;
    const tree = await mount();
    await searchFor(tree, "ladder");
    expect(textOf(tree)).toContain("Sign in to browse");
    expect(textOf(tree)).not.toContain("Search a wider area");
  });
});
