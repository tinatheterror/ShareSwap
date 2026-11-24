import React, { act } from "react";
import renderer from "react-test-renderer";
import { Text } from "react-native";

const mockRefetchUser = jest.fn().mockResolvedValue(1);
let mockUser: Record<string, unknown> | null = null;

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0d9488", primaryForeground: "#fff", foreground: "#000", mutedForeground: "#666", background: "#fff" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@/lib/api", () => ({ apiPost: jest.fn(), apiGet: jest.fn() }));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser, refetchUser: mockRefetchUser }) }));
jest.mock("@/lib/legalLinks", () => ({ openLegalLink: jest.fn(), PRIVACY_URL: "https://shareswap.app/privacy" }));

import { AiConsentProvider, useAiConsent } from "@/components/AiConsent";
import { apiGet, apiPost } from "@/lib/api";

const FEATURES = {
  provider: "OpenAI",
  version: "v1",
  features: [{
    key: "ai_listings", title: "AI for listings", purpose: "Fills in a listing and estimates its replacement value.", shared: "Up to 3 item photos.", notShared: "Your name, email and account details are never sent.",
    withoutConsent: "ShareScan is off and borrowing and renting are unavailable. You can still list items for swap or gift yourself.", fallback: "unavailable",
    prompt: {
      title: "AI for listings",
      intro: "We use AI (OpenAI) to autofill listings with ShareScan and to estimate replacement values for borrowing and renting.",
      shared: "Up to 3 item photos are shared, with location data removed.",
      notShared: "Your name, email and account details are never sent.",
      avoid: "Avoid photos showing faces, addresses or personal documents.",
      withoutConsent: "If you say no, you can still list items for swap or gift yourself.",
    },
  }],
};

let ensure: (feature: string, options?: { askOnce?: boolean }) => Promise<boolean>;
function Probe() {
  ensure = useAiConsent().ensureAiConsent;
  return <Text>probe</Text>;
}
const find = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findByProps({ testID });
const maybe = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findAllByProps({ testID });
const text = (tree: renderer.ReactTestRenderer) => JSON.stringify(tree.toJSON());

async function mount() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<AiConsentProvider><Probe /></AiConsentProvider>); });
  return tree;
}

beforeEach(() => {
  mockUser = { id: 1, aiConsents: [] };
  (apiGet as jest.Mock).mockReset().mockResolvedValue(FEATURES);
  (apiPost as jest.Mock).mockReset().mockResolvedValue({});
  mockRefetchUser.mockClear();
});

test("someone who already agreed is not asked", async () => {
  mockUser = { id: 1, aiConsents: ["ai_listings"] };
  const tree = await mount();
  await expect(ensure("ai_listings")).resolves.toBe(true);
  expect(maybe(tree, "ai-consent")).toHaveLength(0);
});

test("the prompt names OpenAI, what is shared and what happens without it; Allow records it and reloads the user", async () => {
  const tree = await mount();
  let result: boolean | undefined;
  await act(async () => { ensure("ai_listings").then((v) => { result = v; }); });
  const sheet = text(tree);
  expect(sheet).toContain("AI for listings");
  expect(sheet).toContain("OpenAI");
  expect(sheet).toContain("Up to 3 item photos are shared, with location data removed.");
  expect(sheet).toContain("If you say no, you can still list items for swap or gift yourself.");
  expect(sheet).toContain("Continue");
  expect(sheet).toContain("Not now");
  expect(result).toBeUndefined();
  await act(async () => { find(tree, "ai-consent-allow").props.onPress(); });
  expect(apiPost).toHaveBeenCalledWith("/api/ai-consent", { feature: "ai_listings" });
  expect(mockRefetchUser).toHaveBeenCalled();
  expect(result).toBe(true);
});

test("Not now resolves false and sends nothing; an automatic feature is not asked twice", async () => {
  const tree = await mount();
  let result: boolean | undefined;
  await act(async () => { ensure("ai_listings", { askOnce: true }).then((v) => { result = v; }); });
  await act(async () => { find(tree, "ai-consent-decline").props.onPress(); });
  expect(result).toBe(false);
  expect(apiPost).not.toHaveBeenCalled();
  await expect(ensure("ai_listings", { askOnce: true })).resolves.toBe(false);
  expect(maybe(tree, "ai-consent")).toHaveLength(0);
});

test("if the wording cannot be loaded nothing is shared", async () => {
  (apiGet as jest.Mock).mockRejectedValue(new Error("offline"));
  await mount();
  await expect(ensure("ai_listings")).resolves.toBe(false);
});

test("one ai_listings agreement covers both ShareScan and borrow/rent: once agreed, neither asks again", async () => {
  mockUser = { id: 1, aiConsents: ["ai_listings"] };
  const tree = await mount();
  await expect(ensure("ai_listings")).resolves.toBe(true); // ShareScan
  await expect(ensure("ai_listings")).resolves.toBe(true); // borrow or rent
  expect(maybe(tree, "ai-consent")).toHaveLength(0);
});

test("the old per-feature keys are not a way in: only ai_listings counts", async () => {
  mockUser = { id: 1, aiConsents: ["smartscan", "item_valuation", "listing_autofill"] };
  const tree = await mount();
  let result: boolean | undefined;
  await act(async () => { ensure("ai_listings").then((v) => { result = v; }); });
  expect(maybe(tree, "ai-consent").length).toBeGreaterThan(0);
  await act(async () => { find(tree, "ai-consent-decline").props.onPress(); });
  expect(result).toBe(false);
});
