import React from "react";
import { act } from "react";
import { Alert } from "react-native";
import renderer from "react-test-renderer";
import { BorrowRequestSheet } from "../BorrowRequestSheet";

jest.setTimeout(30000);

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ card: "#fff", foreground: "#111", mutedForeground: "#666", muted: "#f5f5f5", border: "#ddd", background: "#fff", primary: "#0d9488" }),
}));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1, trustScore: 0 } }) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@expo/vector-icons", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return { Feather: (props: object) => mockReact.createElement(View, props) };
});
jest.mock("@/lib/pricing-bands", () => ({
  ...jest.requireActual("@/lib/pricing-bands-core"),
  usePricingBands: () => require("@/lib/testing/pricingBandsFixture").BANDS,
}));
jest.mock("lucide-react-native", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  const icon = (props: object) => mockReact.createElement(View, props);
  return { Calendar: icon, Coins: icon, Shield: icon, MapPin: icon };
});

const trees: renderer.ReactTestRenderer[] = [];
function renderSheet(onConfirm = jest.fn().mockResolvedValue(undefined)) {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <BorrowRequestSheet isOpen onClose={jest.fn()} onConfirm={onConfirm} targetItem={{ id: 7, name: "Camping stove", shareCoinPrice: 7, replacementValue: 200, tier: 2 }} />,
    );
  });
  trees.push(tree);
  return { tree, onConfirm };
}
const textOf = (node: renderer.ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map((child) => textOf(child as never)).join("");
const json = (tree: renderer.ReactTestRenderer) => textOf(tree.root);
const pressByText = async (tree: renderer.ReactTestRenderer, needle: string) => {
  const node = tree.root.findAll((n) => typeof n.props.onPress === "function" && textOf(n).includes(needle))[0];
  expect(node).toBeTruthy();
  await act(async () => { await node.props.onPress(); for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
};

afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); jest.restoreAllMocks(); });

test("an in-app deposit shows the maximum-charge box with its acknowledgment", () => {
  const { tree } = renderSheet();
  expect(json(tree)).toContain("Maximum Charge if Item Is Not Returned: $200");
  expect(json(tree)).toContain("Only charged if the item is not returned and a claim is approved");
});

test("choosing an in-person deposit removes the box and its acknowledgment; the in-person warning stays", async () => {
  const { tree } = renderSheet();
  await pressByText(tree, "Exchange In Person");
  expect(json(tree)).not.toContain("Maximum Charge if Item Is Not Returned");
  expect(json(tree)).not.toContain("Only charged if the item is not returned");
  expect(json(tree)).toContain("ShareSwap is not responsible for in-person deposits");
  await pressByText(tree, "Handle In-app");
  expect(json(tree)).toContain("Maximum Charge if Item Is Not Returned: $200");
});

// Picks a start date and a return date on the sheet's own calendar (the first and last day it offers).
const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
async function pickDates(tree: renderer.ReactTestRenderer) {
  const enabledDays = () => tree.root.findAll((n) => typeof n.props.onPress === "function" && n.props.disabled === false && /^\d{1,2}$/.test(textOf(n)));
  await pressByText(tree, "Select date");
  await act(async () => { enabledDays()[0].props.onPress(); await settle(); });
  const days = enabledDays();
  await act(async () => { days[days.length - 1].props.onPress(); await settle(); });
  expect(json(tree)).not.toContain("Select date");
}

test("an in-app borrow cannot be sent until the acknowledgment is ticked; an in-person borrow goes straight through without it", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  const { tree, onConfirm } = renderSheet();
  await pickDates(tree);
  await pressByText(tree, "Send Request");
  expect(alert.mock.calls.map(([title]) => title)).toContain("Confirm the replacement value");
  expect(onConfirm).not.toHaveBeenCalled();
  alert.mockClear();
  await pressByText(tree, "Exchange In Person");
  await pressByText(tree, "Send Request");
  expect(alert).not.toHaveBeenCalled();
  expect(onConfirm).toHaveBeenCalledTimes(1);
  expect(onConfirm.mock.calls[0][0]).toMatchObject({ depositMethod: "in_person", replacementValueAcknowledged: false });
});
