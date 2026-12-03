import React, { act } from "react";
import renderer from "react-test-renderer";

// After signing in or signing up the login/register sheets (modals over the tabs) must be dismissed so home is the root screen and the
// location step is the top screen. `replace` left home INSIDE the sheet: a card sliding over the location step.

let mockUser: Record<string, unknown> | null = null;
const mockRouter = { replace: jest.fn(), push: jest.fn(), dismissTo: jest.fn(), back: jest.fn() };
let mockParams: Record<string, string> = {};

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams }));
jest.mock("@/context/AuthContext", () => ({
  LAST_AUTH_METHOD_KEY: "lastAuthMethod",
  useAuth: () => ({ user: mockUser, register: jest.fn(), login: jest.fn(), refetchUser: jest.fn(), sessionExpired: false, clearSessionExpired: jest.fn() }),
}));
jest.mock("@/hooks/useSocialSignIn", () => ({
  useSocialSignIn: () => ({ loading: false, appleAvailable: false, lastAuthMethod: null, handleAppleLogin: jest.fn(), handleGoogleLogin: jest.fn() }),
}));
jest.mock("@/components/SocialSignInButtons", () => ({ SocialSignInButtons: () => null }));
jest.mock("@/components/ApiEnvironmentLabel", () => ({ ApiEnvironmentLabel: () => null }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0d9488", primaryForeground: "#fff", foreground: "#111", mutedForeground: "#666", muted: "#eee", background: "#fff", card: "#fff", border: "#ddd" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useQuery: () => ({ data: undefined, isLoading: false }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
}));
jest.mock("@/lib/api", () => ({
  BASE_URL: "https://example.test",
  apiGet: jest.fn().mockResolvedValue({ regions: [] }),
  apiPost: jest.fn().mockResolvedValue({}),
  apiRequest: jest.fn(),
}));
jest.mock("@/lib/legalLinks", () => ({ openLegalLink: jest.fn(), PRIVACY_URL: "p", TERMS_URL: "t", GUIDELINES_URL: "g" }));

import LoginScreen from "../../app/login";
import RegisterScreen from "../../app/register";
import { LocationGate } from "@/components/LocationStep";
import { leaveAuthSheets } from "@/lib/sessionNavigation";

// A small model of the root stack, following expo-router / React Navigation: `replace` swaps the TOP route in place (keeping the
// modal presentation of the sheet it replaced), `dismissTo` pops back to a route already in the stack, `push` adds one.
type Route = { name: string; modal: boolean };
function fakeStack(initial: Route[]) {
  const stack: Route[] = [...initial];
  const norm = (href: string) => href.replace(/^\//, "");
  const isModal = (name: string) => name === "login" || name === "register";
  return {
    stack,
    replace(name: string) { stack[stack.length - 1] = { name, modal: stack[stack.length - 1].modal }; },
    dismissTo(href: string) {
      const name = norm(href);
      const at = stack.map((r) => r.name).lastIndexOf(name);
      if (at >= 0) stack.length = at + 1;
      else stack.push({ name, modal: isModal(name) });
    },
    push(href: string) { const name = norm(href); stack.push({ name, modal: isModal(name) }); },
    anyModal: () => stack.some((r) => r.modal),
    top: () => stack[stack.length - 1].name,
  };
}
const SIGN_UP_STACK: Route[] = [{ name: "(tabs)", modal: false }, { name: "login", modal: true }, { name: "register", modal: true }];

describe("leaving the sign-in and sign-up sheets", () => {
  it("(the old way, for contrast) replace leaves home inside the sheet, over the location step", () => {
    const nav = fakeStack(SIGN_UP_STACK);
    nav.replace("(tabs)");
    expect(nav.top()).toBe("(tabs)");
    expect(nav.anyModal()).toBe(true);
  });

  it("dismisses both sheets so home is the root screen and nothing modal is left above the location step", () => {
    const nav = fakeStack(SIGN_UP_STACK);
    const router = { dismissTo: (href: string) => nav.dismissTo(href as string), push: (href: string) => nav.push(href) };
    leaveAuthSheets(router as never);
    expect(nav.stack.map((r) => r.name)).toEqual(["(tabs)"]);
    expect(nav.anyModal()).toBe(false);
  });

  it("opens a saved destination (a chat) on top of home, never inside a sheet", () => {
    const nav = fakeStack(SIGN_UP_STACK);
    const router = { dismissTo: (href: string) => nav.dismissTo(href as string), push: (href: string) => nav.push(href) };
    leaveAuthSheets(router as never, "/chat/22");
    expect(nav.stack.map((r) => r.name)).toEqual(["(tabs)", "chat/22"]);
    expect(nav.anyModal()).toBe(false);
  });
});

describe("the location step is the top screen after sign-up", () => {
  const NO_LOCATION = { id: 1, hasCompletedLocationSetup: false, defaultLatitude: null, termsAcceptanceRequired: false, ageConfirmationRequired: false };

  it("with the sheets gone the overlay is not covered by any modal, and the screens themselves never navigate with replace", async () => {
    // What a screen does when the signed-in user appears: the real login screen runs its effect.
    mockUser = null;
    mockRouter.replace.mockReset(); mockRouter.dismissTo.mockReset(); mockRouter.push.mockReset();
    mockParams = {};
    let login!: renderer.ReactTestRenderer;
    await act(async () => { login = renderer.create(<LoginScreen />); });
    mockUser = NO_LOCATION;
    await act(async () => { login.update(<LoginScreen />); });
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/(tabs)");
    expect(mockRouter.replace).not.toHaveBeenCalled();
    act(() => login.unmount());

    // Run those calls against the stack model: no modal is left, so the overlay below is what the person sees on top.
    const nav = fakeStack(SIGN_UP_STACK);
    for (const [href] of mockRouter.dismissTo.mock.calls) nav.dismissTo(href);
    expect(nav.anyModal()).toBe(false);

    let gate!: renderer.ReactTestRenderer;
    await act(async () => { gate = renderer.create(<LocationGate />); });
    expect(gate.root.findAllByProps({ testID: "location-gate" }).length).toBeGreaterThan(0);
    act(() => gate.unmount());
  });

  it("an Apple or Google sign-up on the register screen (a signed-in user appears with no email form involved) also leaves the sheets", async () => {
    mockUser = null;
    mockRouter.replace.mockReset(); mockRouter.dismissTo.mockReset();
    let register!: renderer.ReactTestRenderer;
    await act(async () => { register = renderer.create(<RegisterScreen />); });
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    mockUser = NO_LOCATION;
    await act(async () => { register.update(<RegisterScreen />); });
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/(tabs)");
    expect(mockRouter.replace).not.toHaveBeenCalled();
    act(() => register.unmount());
  });

  it("logging in to an account with no location set also leaves the sheets and opens nothing else", async () => {
    mockUser = NO_LOCATION;
    mockRouter.replace.mockReset(); mockRouter.dismissTo.mockReset(); mockRouter.push.mockReset();
    mockParams = {};
    let login!: renderer.ReactTestRenderer;
    await act(async () => { login = renderer.create(<LoginScreen />); });
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/(tabs)");
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    act(() => login.unmount());
  });
});
