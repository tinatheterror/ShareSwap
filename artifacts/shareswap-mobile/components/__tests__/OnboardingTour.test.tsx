import React, { act } from "react";
import renderer from "react-test-renderer";

let mockUser: Record<string, unknown> | null = null;
const mockRefetchUser = jest.fn().mockResolvedValue(1);
const mockRouter = { navigate: jest.fn(), push: jest.fn(), back: jest.fn(), replace: jest.fn() };

jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("expo-glass-effect", () => ({ isLiquidGlassAvailable: () => false }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const mockReact = require("react");
  const { View } = require("react-native");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0d9488", primaryForeground: "#fff", foreground: "#111", mutedForeground: "#666", background: "#fff", card: "#fff", border: "#ddd" }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser, refetchUser: mockRefetchUser }) }));
jest.mock("@/lib/api", () => ({ apiPost: jest.fn() }));

import { OnboardingTour } from "@/components/OnboardingTour";
import { OnboardingProvider, useOnboarding } from "@/context/OnboardingContext";
import { apiPost } from "@/lib/api";
import { reportAnchor } from "@/lib/tourAnchors";

const READY = { id: 1, hasCompletedLocationSetup: true, defaultLatitude: "49.2788", onboardingTutorialCompletedAt: null };
const find = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findByProps({ testID });
const maybe = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findAllByProps({ testID });
const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const press = async (tree: renderer.ReactTestRenderer, testID: string) => { await act(async () => { find(tree, testID).props.onPress(); }); };
const posted = () => (apiPost as jest.Mock).mock.calls.filter((c) => c[0] === "/api/user/onboarding-tutorial").map((c) => c[1]);

let replay: () => Promise<void> = async () => {};
function Probe() {
  replay = useOnboarding().replay;
  return null;
}

async function mount() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <OnboardingProvider>
        <Probe />
        <OnboardingTour />
      </OnboardingProvider>,
    );
  });
  return tree;
}

beforeEach(() => {
  mockUser = { ...READY };
  (apiPost as jest.Mock).mockReset().mockResolvedValue({ success: true });
  mockRefetchUser.mockClear();
  Object.values(mockRouter).forEach((fn) => (fn as jest.Mock).mockClear());
});

describe("when the tour starts", () => {
  test("it starts for an account that has not seen it, once Terms, age and location are done", async () => {
    const tree = await mount();
    expect(maybe(tree, "tour-card").length).toBeGreaterThan(0);
    expect(textOf(find(tree, "tour-title"))).toBe("Welcome to ShareSwap!");
    expect(textOf(find(tree, "tour-step-count"))).toBe("Step 1 of 8");
  });

  test.each([
    ["Terms still to accept", { termsAcceptanceRequired: true }],
    ["the age check still to do", { ageConfirmationRequired: true }],
    ["the location step not done", { hasCompletedLocationSetup: false }],
    ["a saved location without a centre point", { defaultLatitude: null }],
    ["the tour already seen, on any device", { onboardingTutorialCompletedAt: "2026-11-30T00:00:00.000Z" }],
  ])("it does not start with %s", async (_why, change) => {
    mockUser = { ...READY, ...change };
    expect(maybe(await mount(), "tour-card")).toHaveLength(0);
  });

  test("it does not start for someone signed out", async () => {
    mockUser = null;
    expect(maybe(await mount(), "tour-card")).toHaveLength(0);
  });

  test("it starts the moment the location step is saved, with nothing to wire up", async () => {
    mockUser = { ...READY, hasCompletedLocationSetup: false, defaultLatitude: null };
    const tree = await mount();
    expect(maybe(tree, "tour-card")).toHaveLength(0);
    mockUser = { ...READY };
    await act(async () => { tree.update(<OnboardingProvider><Probe /><OnboardingTour /></OnboardingProvider>); });
    expect(maybe(tree, "tour-card").length).toBeGreaterThan(0);
  });
});

describe("walking the seven steps", () => {
  test("Next opens the tab each step is about, rings it, and counts N of 8", async () => {
    const tree = await mount();
    const seen: { title: string; ring: boolean; route: string | undefined }[] = [];
    for (let n = 1; n <= 8; n++) {
      expect(textOf(find(tree, "tour-step-count"))).toBe(`Step ${n} of 8`);
      seen.push({ title: textOf(find(tree, "tour-title")), ring: maybe(tree, "tour-ring").length > 0, route: mockRouter.navigate.mock.calls.at(-1)?.[0] });
      if (n < 8) await press(tree, "tour-next");
    }
    expect(seen).toEqual([
      { title: "Welcome to ShareSwap!", ring: false, route: undefined },
      { title: "Browse nearby", ring: true, route: "/(tabs)" },
      { title: "ShareCoin Wallet", ring: false, route: "/(tabs)" },
      { title: "List your items", ring: true, route: "/(tabs)/share" },
      { title: "Requests and chats", ring: true, route: "/(tabs)/inbox" },
      { title: "How borrowing works", ring: false, route: "/(tabs)/inbox" },
      { title: "Can't find what you're looking for?", ring: true, route: "/(tabs)/wishlist" },
      { title: "Your profile", ring: true, route: "/(tabs)/profile" },
    ]);
  });

  test("the ShareCoins step rings the balance badge once Home has said where it is, and shows a plain card until then", async () => {
    const tree = await mount();
    await press(tree, "tour-next");
    await press(tree, "tour-next");
    expect(textOf(find(tree, "tour-title"))).toBe("ShareCoin Wallet");
    expect(maybe(tree, "tour-ring")).toHaveLength(0);
    await act(async () => { reportAnchor("wallet", { x: 200, y: 120, width: 150, height: 44 }); });
    const ring = find(tree, "tour-ring");
    expect(ring.props.style).toEqual(expect.arrayContaining([expect.objectContaining({ left: 196, top: 116, width: 158, height: 52 })]));
    await act(async () => { reportAnchor("wallet", null); });
  });

  test("Back goes a step back, and is off on the first step", async () => {
    const tree = await mount();
    expect(find(tree, "tour-back").props.disabled).toBe(true);
    await press(tree, "tour-next");
    await press(tree, "tour-next");
    await press(tree, "tour-back");
    expect(textOf(find(tree, "tour-step-count"))).toBe("Step 2 of 8");
  });

  test("the last step has only Back and Start browsing, in place of Next and Skip", async () => {
    const tree = await mount();
    for (let n = 1; n < 8; n++) await press(tree, "tour-next");
    expect(maybe(tree, "tour-next")).toHaveLength(0);
    expect(maybe(tree, "tour-skip")).toHaveLength(0);
    expect(maybe(tree, "tour-finish-list")).toHaveLength(0);
    expect(find(tree, "tour-back").props.disabled).toBeFalsy();
    expect(textOf(find(tree, "tour-finish-browse"))).toBe("Start browsing");
  });
});

describe("skipping and finishing never leave it stuck", () => {
  test("Skip closes it at once, saves it on the account and refreshes the member", async () => {
    const tree = await mount();
    await press(tree, "tour-next");
    await press(tree, "tour-skip");
    expect(maybe(tree, "tour-card")).toHaveLength(0);
    expect(posted()).toEqual([{ completed: true }]);
    expect(mockRefetchUser).toHaveBeenCalled();
  });

  test("it stays closed when saving fails, and when the refresh still says it was not seen", async () => {
    (apiPost as jest.Mock).mockRejectedValue(new Error("offline"));
    const tree = await mount();
    await press(tree, "tour-skip");
    expect(maybe(tree, "tour-card")).toHaveLength(0);
    await act(async () => { tree.update(<OnboardingProvider><Probe /><OnboardingTour /></OnboardingProvider>); });
    expect(maybe(tree, "tour-card")).toHaveLength(0);
  });

  test("Skip works even if a tab cannot be opened", async () => {
    mockRouter.navigate.mockImplementation(() => { throw new Error("no such route"); });
    const tree = await mount();
    await press(tree, "tour-next");
    expect(textOf(find(tree, "tour-title"))).toBe("Browse nearby");
    await press(tree, "tour-skip");
    expect(maybe(tree, "tour-card")).toHaveLength(0);
    mockRouter.navigate.mockReset();
  });

  test("the hardware back button skips it", async () => {
    const { BackHandler } = require("react-native");
    let handler: (() => boolean) | undefined;
    const spy = jest.spyOn(BackHandler, "addEventListener").mockImplementation((_event: unknown, listener: unknown) => { handler = listener as () => boolean; return { remove: () => {} }; });
    const tree = await mount();
    await act(async () => { handler?.(); });
    expect(maybe(tree, "tour-card")).toHaveLength(0);
    expect(posted()).toEqual([{ completed: true }]);
    spy.mockRestore();
  });

  test("Start browsing finishes it, saves it and opens Home", async () => {
    const tree = await mount();
    for (let n = 1; n < 8; n++) await press(tree, "tour-next");
    mockRouter.navigate.mockClear();
    await press(tree, "tour-finish-browse");
    expect(mockRouter.navigate).toHaveBeenCalledWith("/(tabs)");
    expect(maybe(tree, "tour-card")).toHaveLength(0);
    expect(posted()).toEqual([{ completed: true }]);
  });
});

describe("taking the tour again from Help & FAQ", () => {
  test("clears the account's flag, then starts again from step 1", async () => {
    const tree = await mount();
    for (let n = 1; n < 4; n++) await press(tree, "tour-next");
    await press(tree, "tour-skip");
    expect(maybe(tree, "tour-card")).toHaveLength(0);
    await act(async () => { await replay(); });
    expect(posted()).toEqual([{ completed: true }, { completed: false }]);
    expect(maybe(tree, "tour-card").length).toBeGreaterThan(0);
    expect(textOf(find(tree, "tour-step-count"))).toBe("Step 1 of 8");
  });

  test("says so when the flag could not be cleared", async () => {
    (apiPost as jest.Mock).mockRejectedValue(new Error("offline"));
    await mount();
    await expect(replay()).rejects.toThrow("offline");
  });
});

test("signing in as someone else does not inherit a closed tour", async () => {
  const tree = await mount();
  await press(tree, "tour-skip");
  expect(maybe(tree, "tour-card")).toHaveLength(0);
  mockUser = { ...READY, id: 2 };
  await act(async () => { tree.update(<OnboardingProvider><Probe /><OnboardingTour /></OnboardingProvider>); });
  expect(maybe(tree, "tour-card").length).toBeGreaterThan(0);
});
