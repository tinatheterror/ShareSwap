import React, { act } from "react";
import { Alert, Platform } from "react-native";
import renderer from "react-test-renderer";

// "What's your name?" is for a new member Apple sent no name for. Apple sends a name only the first time, so a first attempt that is lost
// on the way must not turn the retry into that question: the app keeps the name Apple sent and sends it again.

const mockSetUserData = jest.fn();
const mockApiRequest = jest.fn();
const mockRequestCredential = jest.fn();
const mockStore = new Map<string, string>();

jest.mock("@/lib/api", () => ({ BASE_URL: "https://kept.example", apiRequest: (...args: unknown[]) => mockApiRequest(...args) }));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ setUserData: mockSetUserData }), LAST_AUTH_METHOD_KEY: "last-auth-method" }));
jest.mock("@/hooks/usePushNotifications", () => ({ registerPushToken: jest.fn().mockResolvedValue(undefined) }));
jest.mock("expo-linking", () => ({ createURL: () => "shareswap://login" }));
jest.mock("expo-web-browser", () => ({ openAuthSessionAsync: jest.fn() }));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: async (k: string) => mockStore.get(k) ?? null,
    setItem: async (k: string, v: string) => void mockStore.set(k, v),
    removeItem: async (k: string) => void mockStore.delete(k),
  },
}));
jest.mock("@/lib/appleSignIn", () => ({
  appleSignInAvailable: async () => true,
  requestAppleCredential: () => mockRequestCredential(),
  APPLE_USER_KEY: "appleUserId",
  AppleSignInCancelled: class extends Error {},
}));

import { useSocialSignIn } from "@/hooks/useSocialSignIn";
import { withKeptAppleName } from "@/lib/appleNameKeep";

let api!: ReturnType<typeof useSocialSignIn>;
function Harness() {
  api = useSocialSignIn("");
  return null;
}
async function mount() {
  await act(async () => { renderer.create(<Harness />); });
}

const rae = { givenName: "Rae", familyName: "Park" };
const credential = (appleUser: string, fullName: typeof rae | null) => ({ identityToken: "id", authorizationCode: "code", nonce: "n", appleUser, ...(fullName ? { fullName } : {}) });
const sent = () => mockApiRequest.mock.calls.map((c) => c[2] as Record<string, unknown>);
const askForName = () => Object.assign(new Error("Tell us your name to finish signing up."), { code: "APPLE_NAME_REQUIRED" });

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
  (Platform as { OS: string }).OS = "ios";
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
});
afterEach(() => alertSpy.mockRestore());

describe("a name Apple sent once is not lost with a failed first attempt", () => {
  test("a first sign-in that never reached the server: the retry sends the name Apple gave the first time, and nobody is asked for it", async () => {
    await mount();
    mockRequestCredential.mockResolvedValueOnce(credential("apple-user-1", rae));
    mockApiRequest.mockRejectedValueOnce(new Error("Network request failed"));
    await act(async () => { await api.handleAppleLogin(); });
    expect(api.appleName.visible).toBe(false);

    // Apple remembers the first authorization, so this time it sends no name.
    mockRequestCredential.mockResolvedValueOnce(credential("apple-user-1", null));
    mockApiRequest.mockResolvedValueOnce({ json: async () => ({ id: 7 }) });
    await act(async () => { await api.handleAppleLogin(); });
    expect(sent()[1].fullName).toEqual(rae);
    expect(api.appleName.visible).toBe(false);
    expect(mockSetUserData).toHaveBeenCalledWith({ id: 7 });
  });

  test("once signed in the kept name is forgotten", async () => {
    await mount();
    mockRequestCredential.mockResolvedValueOnce(credential("apple-user-1", rae));
    mockApiRequest.mockResolvedValueOnce({ json: async () => ({ id: 7 }) });
    await act(async () => { await api.handleAppleLogin(); });
    expect(mockStore.has("appleNameKept")).toBe(false);
    mockRequestCredential.mockResolvedValueOnce(credential("apple-user-1", null));
    mockApiRequest.mockResolvedValueOnce({ json: async () => ({ id: 7 }) });
    await act(async () => { await api.handleAppleLogin(); });
    expect(sent()[1]).not.toHaveProperty("fullName");
  });

  test("a kept name is never used for another Apple account", async () => {
    await mount();
    mockRequestCredential.mockResolvedValueOnce(credential("apple-user-1", rae));
    mockApiRequest.mockRejectedValueOnce(new Error("Network request failed"));
    await act(async () => { await api.handleAppleLogin(); });
    mockRequestCredential.mockResolvedValueOnce(credential("apple-user-2", null));
    mockApiRequest.mockRejectedValueOnce(askForName());
    await act(async () => { await api.handleAppleLogin(); });
    expect(sent()[1]).not.toHaveProperty("fullName");
    expect(api.appleName.visible).toBe(true);
  });

  test("when Apple never sent a name the form still opens (that is what it is for)", async () => {
    await mount();
    mockRequestCredential.mockResolvedValueOnce(credential("apple-user-3", null));
    mockApiRequest.mockRejectedValueOnce(askForName());
    await act(async () => { await api.handleAppleLogin(); });
    expect(api.appleName.visible).toBe(true);
  });

  test("a person who shares their name on the first try, and is signed in, never sees the form", async () => {
    await mount();
    mockRequestCredential.mockResolvedValueOnce(credential("apple-user-4", rae));
    mockApiRequest.mockResolvedValueOnce({ json: async () => ({ id: 11 }) });
    await act(async () => { await api.handleAppleLogin(); });
    expect(sent()[0].fullName).toEqual(rae);
    expect(api.appleName.visible).toBe(false);
  });

  test("withKeptAppleName: a name kept more than an hour ago is not sent", async () => {
    const t0 = 1_000_000_000_000;
    const noName: { fullName?: typeof rae } = {};
    await withKeptAppleName({ fullName: rae }, "apple-user-5", t0);
    expect((await withKeptAppleName(noName, "apple-user-5", t0 + 59 * 60_000)).fullName).toEqual(rae);
    expect((await withKeptAppleName(noName, "apple-user-5", t0 + 61 * 60_000)).fullName).toBeUndefined();
  });
});
