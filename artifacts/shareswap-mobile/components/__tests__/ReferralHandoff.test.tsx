import React, { act } from "react";
import renderer from "react-test-renderer";

// A referral code typed on the first screen has to reach the email sign-up page, not get lost on the way.

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({
    primary: "#0d9488", primaryForeground: "#ffffff", foreground: "#0f172a",
    mutedForeground: "#64748b", muted: "#f1f5f9", background: "#ffffff", card: "#ffffff", border: "#e2e8f0",
  }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: null, register: jest.fn(), login: jest.fn() }) }));
// The callback the screen gives sign-in for "the server refused the referral code", so a test can fire it.
let mockOnReferralNotFound: (() => void) | undefined;
jest.mock("@/hooks/useSocialSignIn", () => ({
  useSocialSignIn: (_code?: string, onReferralNotFound?: () => void) => {
    mockOnReferralNotFound = onReferralNotFound;
    return { loading: false, appleAvailable: false, lastAuthMethod: null, handleAppleLogin: jest.fn(), handleGoogleLogin: jest.fn() };
  },
}));
jest.mock("@/components/SocialSignInButtons", () => ({ SocialSignInButtons: () => null }));
jest.mock("@/components/ApiEnvironmentLabel", () => ({ ApiEnvironmentLabel: () => null }));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
const mockApiGet = jest.fn();
jest.mock("@/lib/api", () => ({
  apiGet: (...args: unknown[]) => mockApiGet(...args),
  apiPost: jest.fn().mockResolvedValue({ exists: false, hasPassword: false, providers: [] }),
}));
jest.mock("@/lib/legalLinks", () => ({ openLegalLink: jest.fn(), PRIVACY_URL: "p", TERMS_URL: "t", GUIDELINES_URL: "g" }));

import LoginScreen from "../../app/login";
import RegisterScreen from "../../app/register";

const find = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findByProps({ testID });
const maybe = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findAllByProps({ testID });
const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const inputs = (tree: renderer.ReactTestRenderer) => tree.root.findAll((n) => typeof n.type === "string" && typeof n.props.onChangeText === "function");

const REGIONS = { regions: [{ code: "CA-ON", country: "CA", name: "Ontario", ageOfMajority: 18 }] };
const lookups = () => mockApiGet.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith("/api/referrals/invite"));

beforeEach(() => {
  mockPush.mockClear();
  mockParams = {};
  mockApiGet.mockReset();
  // Regions for the age fields; a code is "found" unless it is NOPE.
  mockApiGet.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/referrals/invite")) return { found: !url.includes("NOPE") };
    return REGIONS;
  });
});

describe("first screen -> Continue with Email", () => {
  async function openFirstScreen() {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<LoginScreen />); });
    return tree;
  }

  it("takes a code typed under 'Joining with a referral code?' to the email page", async () => {
    const tree = await openFirstScreen();
    await act(async () => { find(tree, "login-referral-toggle").props.onPress(); });
    await act(async () => { find(tree, "login-referral-input").props.onChangeText("  ab12cd "); });
    await act(async () => { find(tree, "login-continue-email").props.onPress(); });
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/register", params: { ref: "ab12cd" } });
  });

  it("goes to the plain email page when no code was typed", async () => {
    const tree = await openFirstScreen();
    await act(async () => { find(tree, "login-continue-email").props.onPress(); });
    expect(mockPush).toHaveBeenCalledWith("/register");
  });
});

describe("first screen: Apple or Google sign-in refused the referral code", () => {
  it("says 'Referral code not found' under the field (opening it if it was closed), and clears it when the code is edited", async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<LoginScreen />); });
    expect(maybe(tree, "login-referral-input")).toHaveLength(0);
    expect(maybe(tree, "login-referral-error")).toHaveLength(0);

    await act(async () => { mockOnReferralNotFound!(); });
    expect(maybe(tree, "login-referral-input").length).toBeGreaterThan(0);
    expect(textOf(find(tree, "login-referral-error"))).toBe("Referral code not found");

    await act(async () => { find(tree, "login-referral-input").props.onChangeText("AB12CD"); });
    expect(maybe(tree, "login-referral-error")).toHaveLength(0);
  });

  describe("the typed code is checked before Apple or Google is used", () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });
    const settle = async (ms: number) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };
    async function openWithCode(code: string) {
      let tree!: renderer.ReactTestRenderer;
      await act(async () => { tree = renderer.create(<LoginScreen />); });
      await act(async () => { find(tree, "login-referral-toggle").props.onPress(); });
      await act(async () => { find(tree, "login-referral-input").props.onChangeText(code); });
      return tree;
    }

    it("says nothing for a valid code, or while the typing has not paused", async () => {
      const tree = await openWithCode("AB12CD");
      expect(maybe(tree, "login-referral-error")).toHaveLength(0);
      await settle(650);
      expect(lookups()).toEqual(["/api/referrals/invite?code=AB12CD"]);
      expect(maybe(tree, "login-referral-error")).toHaveLength(0);
    });

    it("shows 'Referral code not found' under the field once the pause is over, without anyone tapping Apple or Google, and clears it when the code changes", async () => {
      const tree = await openWithCode("NOPE99");
      expect(maybe(tree, "login-referral-error")).toHaveLength(0);
      await settle(650);
      expect(textOf(find(tree, "login-referral-error"))).toBe("Referral code not found");

      await act(async () => { find(tree, "login-referral-input").props.onChangeText("AB12CD"); });
      expect(maybe(tree, "login-referral-error")).toHaveLength(0);
    });

    it("says nothing when the check itself fails: Apple and Google sign-in are never stopped by it", async () => {
      mockApiGet.mockImplementation(async () => { throw new Error("offline"); });
      const tree = await openWithCode("NOPE99");
      await settle(650);
      expect(maybe(tree, "login-referral-error")).toHaveLength(0);
    });
  });
});

describe("the email page", () => {
  const FAST = 600;

  async function openSignUpStep() {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<RegisterScreen />); });
    const [email, password] = inputs(tree);
    await act(async () => {
      email.props.onChangeText("avery@example.com");
      password.props.onChangeText("a-good-password");
    });
    await act(async () => { find(tree, "continue-button").props.onPress(); });
    return tree;
  }
  const settle = async (ms: number) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };
  const type = async (tree: renderer.ReactTestRenderer, code: string) => { await act(async () => { find(tree, "referral-code-input").props.onChangeText(code); }); };

  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it("shows the code that came from the first screen, filled in, with no note and no error when it is valid", async () => {
    mockParams = { ref: "AB12CD" };
    const tree = await openSignUpStep();
    expect(find(tree, "referral-code-input").props.value).toBe("AB12CD");
    await settle(FAST + 50);
    expect(lookups()).toEqual(["/api/referrals/invite?code=AB12CD"]);
    expect(maybe(tree, "referral-error")).toHaveLength(0);
    expect(maybe(tree, "referral-applied")).toHaveLength(0);
  });

  it("checks a typed code once the typing pauses, not on every keystroke, and says nothing when it is valid", async () => {
    const tree = await openSignUpStep();
    await type(tree, "A");
    await settle(200);
    await type(tree, "AB");
    await settle(200);
    await type(tree, "AB12CD");
    expect(lookups()).toEqual([]);
    await settle(FAST + 50);
    expect(lookups()).toEqual(["/api/referrals/invite?code=AB12CD"]);
    expect(maybe(tree, "referral-error")).toHaveLength(0);
  });

  it("shows 'Referral code not found' right after the pause when the code belongs to nobody, and clears it when the code changes", async () => {
    const tree = await openSignUpStep();
    await type(tree, "NOPE99");
    await settle(FAST + 50);
    expect(textOf(find(tree, "referral-error"))).toBe("Referral code not found");

    await type(tree, "AB12CD");
    expect(maybe(tree, "referral-error")).toHaveLength(0);
    await settle(FAST + 50);
    expect(maybe(tree, "referral-error")).toHaveLength(0);

    await type(tree, "");
    await settle(FAST + 50);
    expect(maybe(tree, "referral-error")).toHaveLength(0);
  });

  it("says nothing when the check itself fails (offline, rate limited): sign-up still checks the code", async () => {
    mockApiGet.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/referrals/invite")) throw new Error("429");
      return REGIONS;
    });
    const tree = await openSignUpStep();
    await type(tree, "AB12CD");
    await settle(FAST + 50);
    expect(maybe(tree, "referral-error")).toHaveLength(0);
  });

  it("makes no lookup when there is no code", async () => {
    await openSignUpStep();
    await settle(FAST + 50);
    expect(lookups()).toEqual([]);
  });
});
