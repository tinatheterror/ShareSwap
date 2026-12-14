import React, { act } from "react";
import renderer from "react-test-renderer";

const mockReplay = jest.fn();
const mockNavigate = jest.fn();
const mockAlert = jest.fn();

let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({ useRouter: () => ({ navigate: mockNavigate, push: jest.fn() }), useLocalSearchParams: () => mockParams }));
jest.mock("lucide-react-native", () => new Proxy({ __esModule: true }, { get: (target, prop) => (prop in target ? (target as never)[prop] : () => null) }));
jest.mock("@/hooks/useColors", () => ({ useColors: () => ({ background: "#fff", foreground: "#111", mutedForeground: "#666", card: "#fff", border: "#ddd", primary: "#0d9488" }) }));
jest.mock("@/context/OnboardingContext", () => ({ useOnboarding: () => ({ replay: mockReplay }) }));

import { Alert } from "react-native";
import HelpScreen from "../../app/help";
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holdsFlag.ts). The flag-off behaviour is in holdsOff tests (lib/__tests__/holdsOff.test.ts and components/__tests__/holdsOff*.test.tsx).
jest.mock("@/lib/holdsFlag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

const find = (tree: renderer.ReactTestRenderer, testID: string) => tree.root.findByProps({ testID });
const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");

async function mount() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<HelpScreen />); });
  return tree;
}

beforeEach(() => {
  mockParams = {};
  mockReplay.mockReset().mockResolvedValue(undefined);
  mockNavigate.mockReset();
  jest.spyOn(Alert, "alert").mockImplementation(mockAlert);
  mockAlert.mockReset();
});

test("Take the app tour is the first thing on Help & FAQ", async () => {
  const tree = await mount();
  expect(textOf(find(tree, "take-app-tour"))).toBe("Take the app tour");
  const children = tree.root.findAllByProps({ testID: "take-app-tour" });
  expect(children.length).toBeGreaterThan(0);
  const first = JSON.stringify(tree.toJSON(), (key, value) => (key === "props" ? undefined : value)).indexOf("Take the app tour");
  const why = JSON.stringify(tree.toJSON(), (key, value) => (key === "props" ? undefined : value)).indexOf("Why ShareSwap?");
  expect(first).toBeGreaterThan(-1);
  expect(first).toBeLessThan(why);
});

test("it restarts the tour from step 1 and opens the Home tab", async () => {
  const tree = await mount();
  await act(async () => { await find(tree, "take-app-tour").props.onPress(); });
  expect(mockReplay).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledWith("/(tabs)");
});

test("it leaves Help before the tour is switched on, so iOS has no screen change to drop the tour modal in", async () => {
  const order: string[] = [];
  mockNavigate.mockImplementation(() => { order.push("navigate"); });
  mockReplay.mockImplementation(async () => { order.push("replay"); });
  const tree = await mount();
  await act(async () => { await find(tree, "take-app-tour").props.onPress(); });
  expect(order).toEqual(["navigate", "replay"]);
});

test("when the tour cannot be restarted it says so", async () => {
  mockReplay.mockRejectedValue(new Error("offline"));
  const tree = await mount();
  await act(async () => { await find(tree, "take-app-tour").props.onPress(); });
  expect(mockAlert).toHaveBeenCalledWith("Couldn't start the tour", "Please try again.");
});

test("opened with open=deposits (the confirm sheets' Learn more), the deposit answer is already open", async () => {
  const hold = "The hold covers your scheduled return date plus two extra days";
  const closed = JSON.stringify((await mount()).toJSON());
  expect(closed).not.toContain(hold);
  mockParams = { open: "deposits" };
  const tree = await mount();
  const opened = JSON.stringify(tree.toJSON());
  expect(opened).toContain(hold);
  expect(opened).toContain("your card may show the amount as pending or temporarily unavailable");
  // The page re-scrolls to the answer a few times while it settles; leaving the screen cancels that.
  act(() => tree.unmount());
});

test("opened with open=fee (the charge case's Learn more), the processing fee answer is already open", async () => {
  mockParams = { open: "fee" };
  const tree = await mount();
  const opened = JSON.stringify(tree.toJSON());
  expect(opened).toContain("The processing fee covers card processing and payment handling.");
  expect(opened).toContain("Borrows of 3 days or less use a hold, so they have no processing fee.");
  expect(opened).toContain("If you cancel, the processing fee isn't refunded");
  expect(opened).toContain("If you cancel a rental before the handoff, the rental fee and the deposit are refunded and the processing fee is kept.");
  expect(opened).toContain("If the owner cancels, everything is refunded, the processing fee included.");
  expect(opened).not.toContain("The hold covers your scheduled return date plus two extra days");
  act(() => tree.unmount());
});
