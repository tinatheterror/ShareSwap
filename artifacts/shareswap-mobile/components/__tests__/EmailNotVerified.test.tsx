import React, { act } from "react";
import { Alert } from "react-native";
import renderer from "react-test-renderer";

const mockResend = jest.fn();
const mockRefetch = jest.fn();
const mockReplace = jest.fn();

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({
    primary: "#0d9488", primaryForeground: "#ffffff", foreground: "#0f172a",
    mutedForeground: "#64748b", muted: "#f1f5f9", background: "#ffffff", card: "#ffffff", border: "#e2e8f0",
  }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ resendVerification: mockResend, refetchUser: mockRefetch }) }));
jest.mock("expo-router", () => ({
  router: { replace: (...args: unknown[]) => mockReplace(...args) },
  useRouter: () => ({ replace: (...args: unknown[]) => mockReplace(...args) }),
}));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});

import { EmailNotVerifiedSheet } from "@/components/EmailNotVerifiedSheet";
import EmailVerifiedScreen from "../../app/email-verified";
import VerifyEmailPromptScreen from "../../app/verify-email-prompt";
import { installAlertFilter } from "@/lib/alertFilter";
import {
  EMAIL_NOT_VERIFIED_TEXT,
  handleEmailNotVerified,
  resetEmailNotVerifiedForTests,
  wasJustHandled,
} from "@/lib/emailNotVerified";

const find = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findByProps({ testID });
const maybe = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findAllByProps({ testID });
const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");

beforeEach(() => {
  jest.useFakeTimers();
  resetEmailNotVerifiedForTests();
  mockResend.mockReset().mockResolvedValue(undefined);
  mockRefetch.mockReset().mockResolvedValue(1);
  mockReplace.mockReset();
});
afterEach(() => jest.useRealTimers());

describe("the 'verify your email' sheet", () => {
  test("opens with the friendly words when a request is refused, and offers Resend verification email", async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<EmailNotVerifiedSheet />); });
    expect(maybe(tree, "email-not-verified-sheet")).toHaveLength(0);
    await act(async () => { handleEmailNotVerified("Please verify your email address to access this feature"); });
    expect(textOf(find(tree, "email-not-verified-text"))).toBe("Verify your email to do this. Check your inbox for the link.");
    expect(EMAIL_NOT_VERIFIED_TEXT).toBe("Verify your email to do this. Check your inbox for the link.");
    expect(textOf(find(tree, "email-not-verified-resend"))).toBe("Resend verification email");
  });

  test("resends, then holds the button off for 60 seconds while it counts down", async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<EmailNotVerifiedSheet />); });
    await act(async () => { handleEmailNotVerified("Please verify"); });
    await act(async () => { find(tree, "email-not-verified-resend").props.onPress(); });
    expect(mockResend).toHaveBeenCalledTimes(1);
    expect(textOf(find(tree, "email-not-verified-resend"))).toBe("Resend in 60s");
    expect(find(tree, "email-not-verified-resend").props.disabled).toBe(true);
    await act(async () => { jest.advanceTimersByTime(10_000); });
    expect(textOf(find(tree, "email-not-verified-resend"))).toBe("Resend in 50s");
    await act(async () => { jest.advanceTimersByTime(50_000); });
    expect(textOf(find(tree, "email-not-verified-resend"))).toBe("Resend verification email");
    expect(find(tree, "email-not-verified-resend").props.disabled).toBe(false);
  });

  test("starts from the server's wait when it says the last email was only just sent", async () => {
    mockResend.mockRejectedValue(Object.assign(new Error("We just sent you an email."), { code: "VERIFICATION_RESEND_COOLDOWN", retryAfterSeconds: 42 }));
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<EmailNotVerifiedSheet />); });
    await act(async () => { handleEmailNotVerified("Please verify"); });
    await act(async () => { find(tree, "email-not-verified-resend").props.onPress(); });
    expect(textOf(find(tree, "email-not-verified-resend"))).toBe("Resend in 42s");
  });

  test("an alert showing the same words is dropped, so there is no second notice; other alerts still show", async () => {
    const original = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    installAlertFilter();
    handleEmailNotVerified("Please verify your email address to access this feature");
    expect(wasJustHandled("Please verify your email address to access this feature")).toBe(true);
    Alert.alert("Could not send", "Please verify your email address to access this feature");
    expect(original).not.toHaveBeenCalled();
    Alert.alert("Could not send", "Something else went wrong");
    expect(original).toHaveBeenCalledWith("Could not send", "Something else went wrong");
    original.mockRestore();
  });
});

describe("the post-sign-up prompt", () => {
  test("says what verification unlocks, and has a Resend button with a 60 second wait", async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<VerifyEmailPromptScreen />); });
    expect(textOf(find(tree, "verify-prompt-copy"))).toBe("Verify your email to list, message or request items. You can browse right away.");
    expect(textOf(find(tree, "verify-prompt-resend"))).toBe("Resend verification email");
    await act(async () => { find(tree, "verify-prompt-resend").props.onPress(); });
    expect(mockResend).toHaveBeenCalledTimes(1);
    expect(textOf(find(tree, "verify-prompt-resend"))).toBe("Resend in 60s");
    await act(async () => { find(tree, "verify-prompt-resend").props.onPress(); });
    expect(mockResend).toHaveBeenCalledTimes(1);
    await act(async () => { find(tree, "verify-prompt-continue").props.onPress(); });
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)");
  });
});

describe("opening the app from the emailed link", () => {
  test("re-reads the account, then goes Home", async () => {
    await act(async () => { renderer.create(<EmailVerifiedScreen />); });
    expect(mockRefetch).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)");
  });
});
