import React, { act } from "react";
import { Share } from "react-native";
import renderer from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockApiGet = jest.fn();

jest.mock("@/lib/api", () => ({ apiGet: (...args: unknown[]) => mockApiGet(...args), BASE_URL: "https://shareswap.test" }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({
    primary: "#0d9488", primaryForeground: "#ffffff", foreground: "#0f172a",
    mutedForeground: "#64748b", muted: "#f1f5f9", background: "#ffffff", card: "#ffffff", border: "#e2e8f0",
  }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@/components/ScreenHeader", () => ({ ScreenHeader: () => null }));
jest.mock("lucide-react-native", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  const icon = (props: object) => mockReact.createElement(View, props);
  return new Proxy({}, { get: (_t, name) => (name === "__esModule" ? false : icon) });
});

import ReferralsScreen from "../../app/referrals";
import { REFERRAL_REWARD_COPY, referralInviteLink, referralShareText } from "@/lib/referralCopy";

const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const mounted: renderer.ReactTestRenderer[] = [];

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<QueryClientProvider client={client}><ReferralsScreen /></QueryClientProvider>); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  mounted.push(tree);
  return tree;
}

afterEach(() => { while (mounted.length) { const tree = mounted.pop()!; act(() => { tree.unmount(); }); } });
beforeEach(() => { mockApiGet.mockReset().mockResolvedValue({ referralCode: "TINA42" }); });

describe("the Referrals screen", () => {
  test("states the reward in the agreed words and shows the fixed code, with nothing to generate", async () => {
    const tree = await mount();
    expect(textOf(tree.root.findByProps({ testID: "referral-reward-copy" }))).toBe("You get 10 ShareCoins and your friend gets 5 when they join with your link and get verified.");
    expect(REFERRAL_REWARD_COPY).toBe("You get 10 ShareCoins and your friend gets 5 when they join with your link and get verified.");
    const text = textOf(tree.root);
    expect(text).toContain("TINA42");
    expect(text).not.toMatch(/generate/i);
    expect(text).not.toMatch(/first transaction/i);
  });

  test("an account with no code is told to contact support, not offered a button", async () => {
    mockApiGet.mockResolvedValue({ referralCode: null });
    const tree = await mount();
    expect(textOf(tree.root.findByProps({ testID: "referral-no-code" }))).toContain("contact support");
    expect(textOf(tree.root)).not.toMatch(/generate/i);
  });

  test("Share sends the invite page link (not the web sign-up) with a message to a friend", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as never);
    const tree = await mount();
    const button = tree.root.findAll((n) => typeof n.props.onPress === "function" && textOf(n) === "Share")[0];
    await act(async () => { await button.props.onPress(); });
    const link = referralInviteLink("https://shareswap.test", "TINA42");
    expect(link).toBe("https://shareswap.test/register?ref=TINA42");
    expect(share).toHaveBeenCalledWith({ title: "Join ShareSwap", message: `${referralShareText("TINA42")}\n${link}`, url: link });
    expect(referralShareText("TINA42")).toContain("verified");
    share.mockRestore();
  });
});
