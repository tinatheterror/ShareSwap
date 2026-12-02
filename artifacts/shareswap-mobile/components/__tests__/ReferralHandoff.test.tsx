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
jest.mock("@/hooks/useSocialSignIn", () => ({
  useSocialSignIn: () => ({ loading: false, appleAvailable: false, lastAuthMethod: null, handleAppleLogin: jest.fn(), handleGoogleLogin: jest.fn() }),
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
jest.mock("@/lib/api", () => ({
  apiGet: jest.fn().mockResolvedValue({ regions: [{ code: "CA-ON", country: "CA", name: "Ontario", ageOfMajority: 18 }] }),
  apiPost: jest.fn().mockResolvedValue({ exists: false, hasPassword: false, providers: [] }),
}));
jest.mock("@/lib/legalLinks", () => ({ openLegalLink: jest.fn(), PRIVACY_URL: "p", TERMS_URL: "t", GUIDELINES_URL: "g" }));

import LoginScreen from "../../app/login";
import RegisterScreen from "../../app/register";

const find = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findByProps({ testID });
const maybe = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findAllByProps({ testID });
const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const inputs = (tree: renderer.ReactTestRenderer) => tree.root.findAll((n) => typeof n.type === "string" && typeof n.props.onChangeText === "function");

beforeEach(() => {
  mockPush.mockClear();
  mockParams = {};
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

describe("the email page", () => {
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

  it("shows the code that came from the first screen, filled in and marked as applied", async () => {
    mockParams = { ref: "AB12CD" };
    const tree = await openSignUpStep();
    expect(find(tree, "referral-code-input").props.value).toBe("AB12CD");
    expect(textOf(find(tree, "referral-applied"))).toContain("AB12CD");
  });

  it("a code typed on the email page itself is shown the same way, and no note appears without a code", async () => {
    const tree = await openSignUpStep();
    expect(maybe(tree, "referral-applied")).toHaveLength(0);
    await act(async () => { find(tree, "referral-code-input").props.onChangeText("zz99yy"); });
    expect(textOf(find(tree, "referral-applied"))).toContain("ZZ99YY");
  });
});
