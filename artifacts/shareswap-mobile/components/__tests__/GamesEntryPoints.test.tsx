import React, { act } from "react";
import renderer from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockPush = jest.fn();
const mockApiGet = jest.fn();

jest.mock("@/lib/api", () => ({ apiGet: (...args: unknown[]) => mockApiGet(...args) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({
    primary: "#0d9488", primaryForeground: "#ffffff", foreground: "#0f172a",
    mutedForeground: "#64748b", muted: "#f1f5f9", background: "#ffffff", card: "#ffffff", border: "#e2e8f0",
  }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1, shareCoins: 4 } }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@/components/PageHeader", () => ({ PageHeader: () => null }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("lucide-react-native", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  const icon = (props: object) => mockReact.createElement(View, props);
  return new Proxy({}, { get: (_t, name) => (name === "__esModule" ? false : icon) });
});

import ShareCoinWalletScreen from "../../app/sharecoin-wallet";
import { InsufficientShareCoinsModal } from "../InsufficientShareCoinsModal";

const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const allText = (tree: renderer.ReactTestRenderer) => textOf(tree.root);

// The one launch switch for every games entry point (lib/gamesFlags.ts). On here so the rules below are tested; the block at the end turns it off.
const mockFlag = { on: true };
jest.mock("@/lib/gamesFlags", () => ({ gamesEnabled: () => mockFlag.on }));

const mounted: renderer.ReactTestRenderer[] = [];

async function mount(element: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
  });
  // let the games list resolve
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  mounted.push(tree);
  return tree;
}

const wallet = <ShareCoinWalletScreen />;
const modal = <InsufficientShareCoinsModal isOpen onClose={() => {}} currentBalance={1} required={5} />;

afterEach(() => {
  while (mounted.length) { const tree = mounted.pop()!; act(() => { tree.unmount(); }); }
});

beforeEach(() => {
  mockPush.mockReset();
  mockApiGet.mockReset().mockImplementation(async (path: string) => (path === "/api/games" ? [] : { shareCoins: 4 }));
});

describe("with no sponsored game active, Games is hidden", () => {
  test("the ShareCoin wallet has no Play Games row, and keeps the others", async () => {
    const tree = await mount(wallet);
    const text = allText(tree);
    expect(text).not.toMatch(/games/i);
    expect(text).not.toMatch(/coming soon/i);
    expect(text).toContain("Invite Friends");
    expect(text).toContain("Help Neighbours");
    expect(text).toContain("View Transactions");
  });

  test("the 'Not enough ShareCoins' sheet has no Play games route, and keeps the others", async () => {
    const tree = await mount(modal);
    const text = allText(tree);
    expect(text).not.toMatch(/games/i);
    expect(text).toContain("Invite friends");
    expect(text).toContain("Help neighbours");
  });
});

describe("once a sponsored game is active, the normal entries come back by themselves", () => {
  beforeEach(() => {
    mockApiGet.mockImplementation(async (path: string) => (path === "/api/games" ? [{ id: 1, title: "Memory Match" }] : { shareCoins: 4 }));
  });

  test("the ShareCoin wallet shows Play Games, which opens /games", async () => {
    const tree = await mount(wallet);
    expect(allText(tree)).toContain("Play Games");
    const row = tree.root.findAll((n) => typeof n.props.onPress === "function" && textOf(n).includes("Play Games"))[0];
    act(() => { row.props.onPress(); });
    expect(mockPush).toHaveBeenCalledWith("/games");
  });

  test("the 'Not enough ShareCoins' sheet offers Play games", async () => {
    const tree = await mount(modal);
    expect(allText(tree)).toContain("Play games");
  });
});

describe("with the launch switch off, every games entry point is hidden even while a game is active", () => {
  beforeEach(() => {
    mockFlag.on = false;
    mockApiGet.mockImplementation(async (path: string) => (path === "/api/games" ? [{ id: 1, title: "Memory Match" }] : { shareCoins: 4 }));
  });
  afterEach(() => { mockFlag.on = true; });

  test("the ShareCoin wallet has no Play Games row, and keeps the others", async () => {
    const text = allText(await mount(wallet));
    expect(text).not.toMatch(/games/i);
    expect(text).toContain("Invite Friends");
    expect(text).toContain("Help Neighbours");
  });

  test("the 'Not enough ShareCoins' sheet has no Play games route, and keeps the others", async () => {
    const text = allText(await mount(modal));
    expect(text).not.toMatch(/games/i);
    expect(text).toContain("Invite friends");
    expect(text).toContain("Help neighbours");
  });

  test("the games list is not even requested", async () => {
    await mount(wallet);
    await mount(modal);
    expect(mockApiGet.mock.calls.map((c) => c[0])).not.toContain("/api/games");
  });
});

test("if the games list cannot be read, the entries stay hidden", async () => {
  mockApiGet.mockImplementation(async (path: string) => {
    if (path === "/api/games") throw new Error("offline");
    return { shareCoins: 4 };
  });
  const walletTree = await mount(wallet);
  expect(allText(walletTree)).not.toMatch(/games/i);
  expect(allText(walletTree)).toContain("Invite Friends");
  const modalTree = await mount(modal);
  expect(allText(modalTree)).not.toMatch(/games/i);
  expect(allText(modalTree)).toContain("Invite friends");
});
