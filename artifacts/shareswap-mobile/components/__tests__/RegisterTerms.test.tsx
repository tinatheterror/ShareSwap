import React, { act } from "react";
import renderer from "react-test-renderer";
import { Alert } from "react-native";

const mockRegister = jest.fn().mockResolvedValue(undefined);
const mockReplace = jest.fn();
const mockDismissTo = jest.fn();
let mockParams: Record<string, string> = {};
const mockLogin = jest.fn();
const mockPush = jest.fn();

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({
    primary: "#0d9488", primaryForeground: "#ffffff", foreground: "#0f172a",
    mutedForeground: "#64748b", muted: "#f1f5f9", background: "#ffffff", card: "#ffffff", border: "#e2e8f0",
  }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ register: mockRegister, login: mockLogin }) }));
const mockApple = jest.fn();
const mockGoogle = jest.fn();
jest.mock("@/hooks/useSocialSignIn", () => ({
  useSocialSignIn: () => ({ loading: false, appleAvailable: true, lastAuthMethod: null, handleAppleLogin: mockApple, handleGoogleLogin: mockGoogle }),
}));
jest.mock("@/components/AppleSignInButton", () => {
  const { Pressable, Text } = require("react-native");
  const mockReact = require("react");
  return { AppleSignInButton: ({ onPress }: { onPress: () => void }) => mockReact.createElement(Pressable, { testID: "apple-button", onPress }, mockReact.createElement(Text, null, "Continue with Apple")) };
});
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: mockReplace, dismissTo: mockDismissTo }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
const mockApiPost = jest.fn();
jest.mock("@/lib/api", () => ({ apiGet: jest.fn().mockResolvedValue({ regions: [{ code: "CA-ON", country: "CA", name: "Ontario", ageOfMajority: 18 }] }), apiPost: (...args: unknown[]) => mockApiPost(...args) }));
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
    mockDismissTo.mockClear();
    (openLegalLink as jest.Mock).mockClear();
    alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockLogin.mockReset();
    mockApiPost.mockReset();
    mockApiPost.mockResolvedValue({ exists: false, hasPassword: false, providers: [] });
    await act(async () => { tree = renderer.create(<RegisterScreen />); });
    const [email, password] = inputs(tree);
    await act(async () => {
      email.props.onChangeText("avery@example.com");
      password.props.onChangeText("a-good-password");
    });
    // Step one: no account with that pair, so the sign-up fields open.
    await act(async () => { find(tree, "continue-button").props.onPress(); });
    const [, , first, last] = inputs(tree);
    await act(async () => {
      first.props.onChangeText("Avery");
      last.props.onChangeText("Smith");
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
    // Afterwards the sign-up sheets are dismissed so home is the root screen (not replaced inside the sheet, over the location step).
    expect(mockDismissTo).toHaveBeenCalledWith("/(tabs)");
    expect(mockReplace).not.toHaveBeenCalled();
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
    const [, password, first, last] = inputs(tree);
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

  test("says what the last name is for and the age note, with no Apple or Google buttons", () => {
    const text = (testID: string) => find(tree, testID).props.children;
    expect(text("last-name-helper")).toBe("Neighbours only see your last initial.");
    const rendered = JSON.stringify(tree.toJSON());
    expect(rendered).not.toContain("Verify your email to list, message or request items");
    expect(tree.root.findAllByProps({ testID: "register-verify-copy" })).toHaveLength(0);
    expect(rendered).toContain("We only use your birth date to check this and don't keep it.");
    expect(rendered).toContain("New here? Sign up. Already a member? Log in.");
    expect(rendered).not.toContain("Continue with Google");
    expect(tree.root.findAllByProps({ testID: "apple-button" })).toHaveLength(0);
    expect(rendered).not.toContain("or sign up with email");
    expect(rendered).not.toContain("Already have an account?");
    expect(rendered).not.toContain("Your identity helps keep ShareSwap safe and honest.");
  });

  test("an address that already has an account goes back to step one with a password message", async () => {
    mockRegister.mockRejectedValueOnce(Object.assign(new Error("An account with this email already exists. Sign in instead."), { code: "EMAIL_ALREADY_REGISTERED" }));
    await tickAndFillAge();
    await act(async () => { find(tree, "create-account-button").props.onPress(); });
    expect(alert).not.toHaveBeenCalled();
    expect(textOf(find(tree, "login-error"))).toContain("already has an account");
    expect(tree.root.findAllByProps({ testID: "create-account-button" })).toHaveLength(0);
    expect(find(tree, "continue-button")).toBeTruthy();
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
});

describe("step one: email and password only", () => {
  let tree: renderer.ReactTestRenderer;
  beforeEach(async () => {
    mockLogin.mockReset(); mockApiPost.mockReset(); mockReplace.mockClear(); mockDismissTo.mockClear();
    await act(async () => { tree = renderer.create(<RegisterScreen />); });
    const [email, password] = inputs(tree);
    await act(async () => { email.props.onChangeText("avery@example.com"); password.props.onChangeText("a-good-password"); });
  });
  afterEach(() => { act(() => { tree.unmount(); }); });

  test("shows only email and password, and none of the sign-up fields", () => {
    expect(inputs(tree)).toHaveLength(2);
    expect(tree.root.findAllByProps({ testID: "create-account-button" })).toHaveLength(0);
  });

  test("an existing member is logged in and the sign-up fields never open", async () => {
    mockApiPost.mockResolvedValueOnce({ exists: true, hasPassword: true, providers: [] });
    mockLogin.mockResolvedValueOnce(undefined);
    await act(async () => { find(tree, "continue-button").props.onPress(); });
    expect(mockApiPost).toHaveBeenCalledWith("/api/auth/email-exists", { email: "avery@example.com" });
    expect(mockLogin).toHaveBeenCalledWith("avery@example.com", "a-good-password");
    // The sign-in sheets are dismissed so home is the root screen, not replaced inside the sheet.
    expect(mockDismissTo).toHaveBeenCalledWith("/(tabs)");
    expect(mockReplace).not.toHaveBeenCalled();
    expect(inputs(tree)).toHaveLength(2);
  });

  test("a failure that is not 'no such account' shows its message instead of opening sign-up", async () => {
    mockApiPost.mockResolvedValueOnce({ exists: true, hasPassword: true, providers: [] });
    mockLogin.mockRejectedValueOnce(Object.assign(new Error("Account banned"), { status: 403 }));
    await act(async () => { find(tree, "continue-button").props.onPress(); });
    expect(textOf(find(tree, "login-error"))).toBe("Account banned");
    expect(inputs(tree)).toHaveLength(2);
  });

  test("a wrong password for an existing account says so and never opens sign-up", async () => {
    mockApiPost.mockResolvedValueOnce({ exists: true, hasPassword: true, providers: [] });
    mockLogin.mockRejectedValueOnce(Object.assign(new Error("Invalid username or password"), { status: 401 }));
    await act(async () => { find(tree, "continue-button").props.onPress(); });
    expect(textOf(find(tree, "login-error"))).toContain("password is not right");
    expect(inputs(tree)).toHaveLength(2);
  });

  test.each([
    ["a 404 from the server", Object.assign(new Error("We couldn't find that."), { status: 404 })],
    ["a 500 from the server", Object.assign(new Error("Something went wrong on our side."), { status: 500 })],
    ["no network", new Error("We couldn't reach ShareSwap. Check your connection and try again.")],
  ])("when the email check fails with %s it says 'Something went wrong. Try again.' and neither opens sign-up nor logs in", async (_label, failure) => {
    mockApiPost.mockRejectedValueOnce(failure);
    await act(async () => { find(tree, "continue-button").props.onPress(); });
    expect(textOf(find(tree, "login-error"))).toBe("Something went wrong. Try again.");
    expect(JSON.stringify(tree.toJSON())).not.toContain("We couldn't find that");
    expect(mockLogin).not.toHaveBeenCalled();
    expect(inputs(tree)).toHaveLength(2);
    expect(tree.root.findAllByProps({ testID: "create-account-button" })).toHaveLength(0);
    // Trying again after the server recovers works.
    mockApiPost.mockResolvedValueOnce({ exists: false, hasPassword: false, providers: [] });
    await act(async () => { find(tree, "continue-button").props.onPress(); });
    expect(find(tree, "create-account-button")).toBeTruthy();
  });

  test("an address with no account opens the sign-up fields without trying to log in", async () => {
    mockApiPost.mockResolvedValueOnce({ exists: false, hasPassword: false, providers: [] });
    await act(async () => { find(tree, "continue-button").props.onPress(); });
    expect(mockLogin).not.toHaveBeenCalled();
    expect(inputs(tree).length).toBeGreaterThan(2);
    expect(find(tree, "create-account-button")).toBeTruthy();
  });
});

describe("Apple and Google accounts on the email page", () => {
  let tree: renderer.ReactTestRenderer;
  const lookup = async (reply: object, withPassword = true) => {
    mockLogin.mockReset(); mockApiPost.mockReset(); mockApple.mockClear(); mockGoogle.mockClear();
    mockApiPost.mockResolvedValueOnce(reply);
    await act(async () => { tree = renderer.create(<RegisterScreen />); });
    const [email, password] = inputs(tree);
    await act(async () => { email.props.onChangeText("avery@example.com"); if (withPassword) password.props.onChangeText("a-good-password"); });
    await act(async () => { find(tree, "continue-button").props.onPress(); });
  };
  afterEach(() => { act(() => { tree.unmount(); }); });

  test("a password account that also has Apple keeps the password field and adds an 'Or continue with Apple' link", async () => {
    mockLoginOk();
    await lookup({ exists: true, hasPassword: true, providers: ["apple"] });
    expect(mockLogin).toHaveBeenCalled();
    expect(textOf(find(tree, "or-continue-apple"))).toBe("Or continue with Apple");
    expect(tree.root.findAllByProps({ testID: "or-continue-google" })).toHaveLength(0);
    await act(async () => { find(tree, "or-continue-apple").props.onPress(); });
    expect(mockApple).toHaveBeenCalledTimes(1);
  });

  test("an Apple-only account hides the password field and shows 'You signed up with Apple' and the Apple button", async () => {
    await lookup({ exists: true, hasPassword: false, providers: ["apple"] }, false);
    expect(mockLogin).not.toHaveBeenCalled();
    expect(inputs(tree)).toHaveLength(1); // only the email field is left
    expect(textOf(find(tree, "provider-only"))).toContain("You signed up with Apple");
    expect(tree.root.findAllByProps({ testID: "apple-button" }).length).toBeGreaterThan(0);
    expect(JSON.stringify(tree.toJSON())).not.toContain("Continue with Google");
    expect(tree.root.findAllByProps({ testID: "continue-button" })).toHaveLength(0);
  });

  test("a Google-only account shows the Google button and not Apple's", async () => {
    await lookup({ exists: true, hasPassword: false, providers: ["google"] }, false);
    expect(textOf(find(tree, "provider-only"))).toContain("You signed up with Google");
    expect(JSON.stringify(tree.toJSON())).toContain("Continue with Google");
    expect(tree.root.findAllByProps({ testID: "apple-button" })).toHaveLength(0);
  });

  test("no account opens sign-up without any hint about signing up with Apple before", async () => {
    await lookup({ exists: false, hasPassword: false, providers: [] });
    expect(tree.root.findAllByProps({ testID: "signed-up-with-apple-hint" })).toHaveLength(0);
  });
});

function mockLoginOk() { mockLogin.mockResolvedValue(undefined); }

describe("opening the app from an invite link (shareswap://register?ref=CODE)", () => {
  test("the code is already in the field once sign-up opens", async () => {
    mockParams = { ref: "TINA42" };
    mockLogin.mockReset();
    mockApiPost.mockReset();
    mockApiPost.mockResolvedValue({ exists: false, hasPassword: false, providers: [] });
    let opened!: renderer.ReactTestRenderer;
    await act(async () => { opened = renderer.create(<RegisterScreen />); });
    const [email, password] = inputs(opened);
    await act(async () => { email.props.onChangeText("avery@example.com"); password.props.onChangeText("a-good-password"); });
    await act(async () => { find(opened, "continue-button").props.onPress(); });
    expect(find(opened, "referral-code-input").props.value).toBe("TINA42");
    act(() => { opened.unmount(); });
    mockParams = {};
  });
});
