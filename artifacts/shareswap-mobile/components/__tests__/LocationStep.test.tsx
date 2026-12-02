import React, { act } from "react";
import renderer from "react-test-renderer";

const mockRefetchUser = jest.fn().mockResolvedValue(1);
const mockInvalidate = jest.fn();
let mockUser: Record<string, unknown> | null = null;

jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ primary: "#0d9488", primaryForeground: "#fff", foreground: "#000", mutedForeground: "#666", background: "#fff", card: "#fff", border: "#ddd", secondary: "#eee" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("expo-router", () => ({ useSegments: () => ["(tabs)"] }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: mockInvalidate }) }));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), apiPost: jest.fn() }));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser, refetchUser: mockRefetchUser }) }));

import { LocationGate, LocationStep } from "@/components/LocationStep";
import { apiGet, apiPost } from "@/lib/api";
import { NOT_IN_CANADA_MESSAGE } from "@/lib/location";

const find = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findByProps({ testID });
const maybe = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findAllByProps({ testID });
const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");

async function mountStep(props: Partial<React.ComponentProps<typeof LocationStep>> = {}) {
  const onDone = jest.fn();
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<LocationStep onDone={onDone} {...props} />); });
  return { tree, onDone };
}
const type = async (tree: renderer.ReactTestRenderer, text: string) => { await act(async () => { find(tree, "location-postal-input").props.onChangeText(text); }); };

beforeEach(() => {
  (apiGet as jest.Mock).mockReset();
  (apiPost as jest.Mock).mockReset().mockResolvedValue({ success: true });
  mockRefetchUser.mockClear();
  mockInvalidate.mockClear();
});

test("typing the first three characters shows the matched area's name, and saving sends the area and radius", async () => {
  (apiGet as jest.Mock).mockResolvedValue({ fsa: "V6B", name: "Vancouver", province: "BC" });
  const { tree, onDone } = await mountStep();
  expect(find(tree, "location-continue").props.disabled).toBe(true);

  await type(tree, "v6b");
  expect(apiGet).toHaveBeenCalledWith("/api/geo/postal/V6B");
  expect(textOf(find(tree, "location-area"))).toBe("Vancouver, BC");
  expect(find(tree, "location-continue").props.disabled).toBe(false);

  await act(async () => { find(tree, "location-radius-50").props.onPress(); });
  await act(async () => { find(tree, "location-continue").props.onPress(); });
  expect((apiPost as jest.Mock).mock.calls).toEqual([["/api/user/location", { postalCode: "V6B", radius: 50 }]]);
  expect(mockRefetchUser).toHaveBeenCalled();
  expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ["/api/items"] });
  expect(onDone).toHaveBeenCalled();
});

test("a postal code that is not a Canadian area says Canada only and cannot be saved", async () => {
  (apiGet as jest.Mock).mockRejectedValue(new Error("404"));
  const { tree, onDone } = await mountStep();
  await type(tree, "90210");
  expect(textOf(find(tree, "location-error"))).toBe(NOT_IN_CANADA_MESSAGE);
  expect(apiGet).not.toHaveBeenCalled();
  await type(tree, "X9Z");
  expect(apiGet).toHaveBeenCalledWith("/api/geo/postal/X9Z");
  expect(textOf(find(tree, "location-error"))).toBe(NOT_IN_CANADA_MESSAGE);
  expect(maybe(tree, "location-area")).toHaveLength(0);
  expect(find(tree, "location-continue").props.disabled).toBe(true);
  await act(async () => { find(tree, "location-continue").props.onPress(); });
  expect(apiPost).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});

test("nothing is looked up until three characters are typed, and the first-time step has no way out", async () => {
  (apiGet as jest.Mock).mockResolvedValue({ fsa: "V6B", name: "Vancouver", province: "BC" });
  const { tree } = await mountStep();
  await type(tree, "V6");
  expect(apiGet).not.toHaveBeenCalled();
  expect(maybe(tree, "location-cancel")).toHaveLength(0);
  const cancel = jest.fn();
  const changing = await mountStep({ onCancel: cancel, initialPostalCode: "V6B", initialRadius: 10 });
  expect(find(changing.tree, "location-postal-input").props.value).toBe("V6B");
  await act(async () => { find(changing.tree, "location-cancel").props.onPress(); });
  expect(cancel).toHaveBeenCalled();
});

test("a failed save keeps the step open with a message", async () => {
  (apiGet as jest.Mock).mockResolvedValue({ fsa: "M5V", name: "Downtown Toronto", province: "ON" });
  (apiPost as jest.Mock).mockRejectedValue(new Error("500"));
  const { tree, onDone } = await mountStep();
  await type(tree, "M5V 2T6");
  expect(apiGet).toHaveBeenCalledWith("/api/geo/postal/M5V2T6");
  await act(async () => { find(tree, "location-continue").props.onPress(); });
  expect(textOf(find(tree, "location-error"))).toMatch(/couldn't save/);
  expect(onDone).not.toHaveBeenCalled();
});

describe("the gate before the tabs", () => {
  const mountGate = async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<LocationGate />); });
    return tree;
  };

  test("it waits for the Terms and age check, which come first", async () => {
    mockUser = { id: 1, hasCompletedLocationSetup: false, termsAcceptanceRequired: true };
    expect(maybe(await mountGate(), "location-step")).toHaveLength(0);
    mockUser = { id: 1, hasCompletedLocationSetup: false, ageConfirmationRequired: true };
    expect(maybe(await mountGate(), "location-step")).toHaveLength(0);
  });

  test("it covers the app for a member with no saved location, or a saved one with no centre point", async () => {
    mockUser = { id: 1, hasCompletedLocationSetup: false };
    expect(maybe(await mountGate(), "location-step").length).toBeGreaterThan(0);
    mockUser = { id: 1, hasCompletedLocationSetup: true, defaultLatitude: null };
    expect(maybe(await mountGate(), "location-step").length).toBeGreaterThan(0);
  });

  test("it is gone once a postal area is saved, and for someone signed out", async () => {
    mockUser = { id: 1, hasCompletedLocationSetup: true, defaultLatitude: "49.2788", defaultLongitude: "-123.1139" };
    expect(maybe(await mountGate(), "location-step")).toHaveLength(0);
    mockUser = null;
    expect(maybe(await mountGate(), "location-step")).toHaveLength(0);
  });
});
