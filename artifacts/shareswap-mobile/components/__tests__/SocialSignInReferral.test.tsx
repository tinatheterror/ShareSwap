import React, { act } from "react";
import { Alert, Platform } from "react-native";
import renderer from "react-test-renderer";

const mockSetUserData = jest.fn();
const mockApiRequest = jest.fn();
const mockRequestCredential = jest.fn();
const mockOpenAuthSession = jest.fn();

class MockCancelled extends Error {}

jest.mock("@/lib/api", () => ({ BASE_URL: "https://ref-test.example", apiRequest: (...args: unknown[]) => mockApiRequest(...args) }));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ setUserData: mockSetUserData }), LAST_AUTH_METHOD_KEY: "last-auth-method" }));
jest.mock("@/hooks/usePushNotifications", () => ({ registerPushToken: jest.fn().mockResolvedValue(undefined) }));
jest.mock("expo-linking", () => ({ createURL: () => "shareswap://login" }));
jest.mock("expo-web-browser", () => ({ openAuthSessionAsync: (...args: unknown[]) => mockOpenAuthSession(...args) }));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: { getItem: jest.fn().mockResolvedValue(null), setItem: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock("@/lib/appleSignIn", () => ({
  appleSignInAvailable: async () => true,
  requestAppleCredential: () => mockRequestCredential(),
  get AppleSignInCancelled() { return MockCancelled; },
}));

import { useSocialSignIn } from "@/hooks/useSocialSignIn";

let api!: ReturnType<typeof useSocialSignIn>;
function Harness({ code, onNotFound }: { code: string; onNotFound?: () => void }) {
  api = useSocialSignIn(code, onNotFound);
  return null;
}

async function mount(code: string, onNotFound?: () => void) {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<Harness code={code} onNotFound={onNotFound} />); });
  return tree;
}

const payload = { identityToken: "id-token", authorizationCode: "code", nonce: "raw-nonce", fullName: null };

describe("Apple and Google sign-in carry the referral code, and report one that belongs to nobody", () => {
  let alertSpy: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    mockRequestCredential.mockResolvedValue(payload);
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });
  afterEach(() => alertSpy.mockRestore());

  test("iOS: the code goes with Apple's credential; without a code the payload is unchanged", async () => {
    (Platform as { OS: string }).OS = "ios";
    mockApiRequest.mockResolvedValue({ json: async () => ({ id: 7 }) });
    await mount("  TINA42 ");
    await act(async () => { await api.handleAppleLogin(); });
    expect(mockApiRequest).toHaveBeenCalledWith("POST", "/api/auth/apple/native", { ...payload, ref: "TINA42" });
    mockApiRequest.mockClear();
    await mount("");
    await act(async () => { await api.handleAppleLogin(); });
    expect(mockApiRequest).toHaveBeenCalledWith("POST", "/api/auth/apple/native", payload);
  });

  test("iOS: the server saying the code is unknown calls the field's message, not an alert", async () => {
    (Platform as { OS: string }).OS = "ios";
    mockApiRequest.mockRejectedValue(Object.assign(new Error("Referral code not found"), { code: "REFERRAL_CODE_NOT_FOUND" }));
    const onNotFound = jest.fn();
    await mount("NOSUCH", onNotFound);
    await act(async () => { await api.handleAppleLogin(); });
    expect(onNotFound).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockSetUserData).not.toHaveBeenCalled();
  });

  test("without a field to show it in, an alert says Referral code not found", async () => {
    (Platform as { OS: string }).OS = "ios";
    mockApiRequest.mockRejectedValue(Object.assign(new Error("x"), { code: "REFERRAL_CODE_NOT_FOUND" }));
    await mount("NOSUCH");
    await act(async () => { await api.handleAppleLogin(); });
    expect(alertSpy).toHaveBeenCalledWith("Sign-in failed", "Referral code not found");
  });

  test("Google: the code goes in the sign-in address, and ?referral=not_found coming back is reported", async () => {
    (Platform as { OS: string }).OS = "android";
    mockOpenAuthSession.mockResolvedValue({ type: "success", url: "shareswap://login?referral=not_found" });
    const onNotFound = jest.fn();
    await mount("TINA42", onNotFound);
    await act(async () => { await api.handleGoogleLogin(); });
    expect(mockOpenAuthSession).toHaveBeenCalledWith(
      "https://ref-test.example/api/auth/google?platform=native&redirect_uri=shareswap%3A%2F%2Flogin&ref=TINA42",
      "shareswap://login",
    );
    expect(onNotFound).toHaveBeenCalledTimes(1);
    expect(mockApiRequest).not.toHaveBeenCalled();
    expect(mockSetUserData).not.toHaveBeenCalled();
  });

  test("Apple on Android: ?referral=not_found coming back from the browser flow is reported", async () => {
    (Platform as { OS: string }).OS = "android";
    mockOpenAuthSession.mockResolvedValue({ type: "success", url: "shareswap://login?referral=not_found" });
    const onNotFound = jest.fn();
    await mount("NOSUCH", onNotFound);
    await act(async () => { await api.handleAppleLogin(); });
    expect(mockOpenAuthSession.mock.calls[0][0]).toContain("/api/auth/apple/start?platform=native");
    expect(mockOpenAuthSession.mock.calls[0][0]).toContain("&ref=NOSUCH");
    expect(onNotFound).toHaveBeenCalledTimes(1);
    expect(mockApiRequest).not.toHaveBeenCalled();
  });
});

describe("Apple gave no name: the person is asked for one instead of becoming 'Member'", () => {
  let alertSpy: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    (Platform as { OS: string }).OS = "ios";
    mockRequestCredential.mockResolvedValue(payload);
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });
  afterEach(() => alertSpy.mockRestore());

  const askForName = () => Object.assign(new Error("Tell us your name to finish signing up."), { code: "APPLE_NAME_REQUIRED" });

  test("the server asking for a name opens the form, with no alert and nobody signed in yet", async () => {
    mockApiRequest.mockRejectedValue(askForName());
    await mount("");
    expect(api.appleName.visible).toBe(false);
    await act(async () => { await api.handleAppleLogin(); });
    expect(api.appleName.visible).toBe(true);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockSetUserData).not.toHaveBeenCalled();
  });

  test("sending the name finishes the sign-up: the person is signed in and the form closes", async () => {
    mockApiRequest.mockRejectedValueOnce(askForName());
    await mount("");
    await act(async () => { await api.handleAppleLogin(); });
    mockApiRequest.mockResolvedValueOnce({ json: async () => ({ id: 9 }) });
    let problem: string | null = "unset";
    await act(async () => { problem = await api.appleName.submit("  Rae ", "Park"); });
    expect(problem).toBeNull();
    expect(mockApiRequest).toHaveBeenLastCalledWith("POST", "/api/auth/apple/complete-name", { firstName: "Rae", lastName: "Park" });
    expect(mockSetUserData).toHaveBeenCalledWith({ id: 9 });
    expect(api.appleName.visible).toBe(false);
  });

  test("a refusal from the form comes back as a sentence for the form, and the form stays open", async () => {
    mockApiRequest.mockRejectedValueOnce(askForName());
    await mount("");
    await act(async () => { await api.handleAppleLogin(); });
    mockApiRequest.mockRejectedValueOnce(new Error("Please enter your first and last name."));
    let problem: string | null = null;
    await act(async () => { problem = await api.appleName.submit("Rae", ""); });
    expect(problem).toBe("Please enter your first and last name.");
    expect(api.appleName.visible).toBe(true);
    expect(mockSetUserData).not.toHaveBeenCalled();
  });

  test("when the held sign-in has run out the form closes and an alert says to try again; a code found unknown goes to the field", async () => {
    mockApiRequest.mockRejectedValueOnce(askForName());
    const onNotFound = jest.fn();
    await mount("NOSUCH", onNotFound);
    await act(async () => { await api.handleAppleLogin(); });
    mockApiRequest.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "APPLE_SIGN_IN_EXPIRED" }));
    await act(async () => { await api.appleName.submit("Rae", "Park"); });
    expect(api.appleName.visible).toBe(false);
    expect(alertSpy).toHaveBeenCalledWith("Sign-in expired", expect.stringContaining("Continue with Apple"));

    mockApiRequest.mockRejectedValueOnce(askForName());
    await act(async () => { await api.handleAppleLogin(); });
    mockApiRequest.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "REFERRAL_CODE_NOT_FOUND" }));
    await act(async () => { await api.appleName.submit("Rae", "Park"); });
    expect(onNotFound).toHaveBeenCalledTimes(1);
    expect(api.appleName.visible).toBe(false);
  });

  test("cancelling closes the form", async () => {
    mockApiRequest.mockRejectedValueOnce(askForName());
    await mount("");
    await act(async () => { await api.handleAppleLogin(); });
    act(() => { api.appleName.cancel(); });
    expect(api.appleName.visible).toBe(false);
  });
});
