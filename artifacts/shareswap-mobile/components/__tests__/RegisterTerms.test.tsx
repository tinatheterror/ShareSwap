import React, { act } from "react";
import renderer from "react-test-renderer";
import { Alert } from "react-native";

const mockRegister = jest.fn().mockResolvedValue(undefined);
const mockReplace = jest.fn();
let mockParams: Record<string, string> = {};
let mockSocialCallback: (() => void) | undefined;

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({
    primary: "#0d9488", primaryForeground: "#ffffff", foreground: "#0f172a",
    mutedForeground: "#64748b", muted: "#f1f5f9", background: "#ffffff", card: "#ffffff", border: "#e2e8f0",
  }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ register: mockRegister }) }));
jest.mock("@/hooks/useSocialSignIn", () => ({
  useSocialSignIn: (_code: string, onReferralNotFound?: () => void) => {
    mockSocialCallback = onReferralNotFound;
    return { loading: false, appleAvailable: true, lastAuthMethod: null, handleAppleLogin: jest.fn(), handleGoogleLogin: jest.fn() };
  },
}));
jest.mock("@/components/AppleSignInButton", () => {
  const { Pressable, Text } = require("react-native");
  const mockReact = require("react");
  return { AppleSignInButton: () => mockReact.createElement(Pressable, { testID: "apple-button" }, mockReact.createElement(Text, null, "Continue with Apple")) };
});
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: mockReplace }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("@/lib/api", () => ({ apiGet: jest.fn().mockResolvedValue({ regions: [{ code: "CA-ON", country: "CA", name: "Ontario", ageOfMajority: 18 }] }), apiPost: jest.fn() }));
jest.mock("@/lib/legalLinks", () => ({
  openLegalLink: jest.fn(),
  PRIVACY_URL: "https://shareswap.app/privacy",
  TERMS_URL: "https://shareswap.app/terms",
  GUIDELINES_URL: "https://shareswap.app/community-guidelines",
}));

import RegisterScreen from "../../app/register";
import { openLegalLink } from "@/lib/legalLinks";

const find = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findByProps({ testID });
const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const inputs = (tree: renderer.ReactTestRenderer) => tree.root.findAll((n) => typeof n.type === "string" && typeof n.props.onChangeText === "function");

describe("Create account asks for explicit agreement", () => {
  let tree: renderer.ReactTestRenderer;
  let alert: jest.SpyInstance;

  beforeEach(async () => {
    mockRegister.mockClear();
    mockReplace.mockClear();
    (openLegalLink as jest.Mock).mockClear();
    alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await act(async () => { tree = renderer.create(<RegisterScreen />); });
    const [first, last, email, password] = inputs(tree);
    await act(async () => {
      first.props.onChangeText("Avery");
      last.props.onChangeText("Smith");
      email.props.onChangeText("avery@example.com");
      password.props.onChangeText("a-good-password");
    });
  });
  afterEach(() => {
    act(() => { tree.unmount(); });
    alert.mockRestore();
  });

  test("the button is disabled and nothing is sent until the box is ticked", async () => {
    expect(find(tree, "create-account-button").props.disabled).toBe(true);
    await act(async () => { find(tree, "create-account-button").props.onPress(); });
    expect(mockRegister).not.toHaveBeenCalled();
  });

  const fillAge = async () => {
    await act(async () => { find(tree, "age-dob").props.onChangeText("19900505"); });
    await act(async () => { find(tree, "age-region").props.onPress(); });
    await act(async () => { find(tree, "age-region-CA-ON").props.onPress(); });
  };

  test("without a date of birth and a place nothing is sent, even with the box ticked", async () => {
    await act(async () => { find(tree, "accept-terms-checkbox").props.onPress(); });
    await act(async () => { find(tree, "create-account-button").props.onPress(); });
    expect(mockRegister).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith("One more thing", expect.stringContaining("date of birth"));
  });

  test("the date of birth is typed as digits and shown as YYYY-MM-DD", async () => {
    await act(async () => { find(tree, "age-dob").props.onChangeText("19900505"); });
    expect(find(tree, "age-dob").props.value).toBe("1990-05-05");
  });

  test("ticking the box enables the button and the register call says the terms were accepted and carries the age answer", async () => {
    await fillAge();
    await act(async () => { find(tree, "accept-terms-checkbox").props.onPress(); });
    expect(find(tree, "accept-terms-checkbox").props.accessibilityState).toEqual({ checked: true });
    expect(find(tree, "create-account-button").props.disabled).toBe(false);
    await act(async () => { find(tree, "create-account-button").props.onPress(); });
    expect(mockRegister).toHaveBeenCalledTimes(1);
    expect(mockRegister.mock.calls[0][0]).toMatchObject({ acceptedTerms: true, email: "avery@example.com", firstName: "Avery", lastName: "Smith", dateOfBirth: "1990-05-05", region: "CA-ON" });
    expect(mockRegister.mock.calls[0][0]).not.toHaveProperty("fullName");
  });

  test("unticking it again blocks the sign-up again", async () => {
    await act(async () => { find(tree, "accept-terms-checkbox").props.onPress(); });
    await act(async () => { find(tree, "accept-terms-checkbox").props.onPress(); });
    expect(find(tree, "create-account-button").props.disabled).toBe(true);
  });

  test("the agreement links to the Terms and the Community Guidelines", async () => {
    const links = tree.root.findAll((n) => n.props.accessibilityRole === "link" && typeof n.props.onPress === "function");
    for (const link of links) act(() => { link.props.onPress(); });
    const opened = (openLegalLink as jest.Mock).mock.calls.map((c) => c[0]);
    expect(opened).toEqual(expect.arrayContaining(["https://shareswap.app/terms", "https://shareswap.app/community-guidelines", "https://shareswap.app/privacy"]));
  });

  const tickAndFillAge = async () => {
    await act(async () => { find(tree, "age-dob").props.onChangeText("19900505"); });
    await act(async () => { find(tree, "age-region").props.onPress(); });
    await act(async () => { find(tree, "age-region-CA-ON").props.onPress(); });
    await act(async () => { find(tree, "accept-terms-checkbox").props.onPress(); });
  };

  test("both names are required, and an 8-character password", async () => {
    await tickAndFillAge();
    const [first, last, , password] = inputs(tree);
    await act(async () => { last.props.onChangeText(""); });
    await act(async () => { find(tree, "create-account-button").props.onPress(); });
    expect(alert).toHaveBeenLastCalledWith("Missing fields", "Please enter your first and last name.");
    await act(async () => { last.props.onChangeText("Smith"); first.props.onChangeText("  "); });
    await act(async () => { find(tree, "create-account-button").props.onPress(); });
    expect(alert).toHaveBeenLastCalledWith("Missing fields", "Please enter your first and last name.");
    await act(async () => { first.props.onChangeText("Avery"); password.props.onChangeText("1234567"); });
    await act(async () => { find(tree, "create-account-button").props.onPress(); });
    expect(alert).toHaveBeenLastCalledWith("Weak password", "Password must be at least 8 characters.");
    expect(mockRegister).not.toHaveBeenCalled();
  });

  test("says what the last name is for and what verification unlocks, and offers Apple, Google and email", () => {
    const text = (testID: string) => find(tree, testID).props.children;
    expect(text("last-name-helper")).toBe("Only your last initial is shown to neighbours.");
    expect(text("register-verify-copy")).toBe("Verify your email to list, message or request items. You can browse right away.");
    expect(tree.root.findAll((n) => n.props.testID === "apple-button").length).toBeGreaterThan(0);
    expect(JSON.stringify(tree.toJSON())).toContain("Continue with Google");
    expect(JSON.stringify(tree.toJSON())).toContain("Create your account");
  });

  test("an address that already has an account says to sign in, with a Sign in button that opens sign-in with the address filled in", async () => {
    mockRegister.mockRejectedValueOnce(Object.assign(new Error("An account with this email already exists. Sign in instead."), { code: "EMAIL_ALREADY_REGISTERED" }));
    await tickAndFillAge();
    await act(async () => { find(tree, "create-account-button").props.onPress(); });
    expect(alert).not.toHaveBeenCalled();
    expect(textOf(find(tree, "duplicate-email"))).toContain("An account with this email already exists. Sign in instead.");
    await act(async () => { find(tree, "duplicate-email-sign-in").props.onPress(); });
    expect(mockReplace).toHaveBeenCalledWith({ pathname: "/login", params: { email: "avery@example.com" } });
  });

  test("the referral code is a visible, labelled optional field, empty by default", () => {
    expect(JSON.stringify(tree.toJSON())).toContain("Referral code (optional)");
    expect(find(tree, "referral-code-input").props.value).toBe("");
    expect(JSON.stringify(tree.toJSON())).not.toContain("Have a referral code?");
  });

  test("an unknown code is reported as 'Referral code not found' under the field, not as an alert", async () => {
    mockRegister.mockRejectedValueOnce(Object.assign(new Error("Referral code not found"), { code: "REFERRAL_CODE_NOT_FOUND" }));
    await tickAndFillAge();
    await act(async () => { find(tree, "referral-code-input").props.onChangeText("NOSUCH"); });
    await act(async () => { find(tree, "create-account-button").props.onPress(); });
    expect(mockRegister.mock.calls.at(-1)?.[0]).toMatchObject({ referralCode: "NOSUCH" });
    expect(alert).not.toHaveBeenCalled();
    expect(textOf(find(tree, "referral-error"))).toBe("Referral code not found");
    await act(async () => { find(tree, "referral-code-input").props.onChangeText("GOOD1"); });
    expect(tree.root.findAllByProps({ testID: "referral-error" })).toHaveLength(0);
  });

  test("an unknown code found by Google or Apple sign-in shows the same message under the field", async () => {
    await act(async () => { mockSocialCallback?.(); });
    expect(textOf(find(tree, "referral-error"))).toBe("Referral code not found");
  });
});

describe("opening the app from an invite link (shareswap://register?ref=CODE)", () => {
  test("the code is already in the field", async () => {
    mockParams = { ref: "TINA42" };
    let opened!: renderer.ReactTestRenderer;
    await act(async () => { opened = renderer.create(<RegisterScreen />); });
    expect(find(opened, "referral-code-input").props.value).toBe("TINA42");
    act(() => { opened.unmount(); });
    mockParams = {};
  });
});
