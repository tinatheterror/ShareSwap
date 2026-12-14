import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { RentRequestSheet } from "../RentRequestSheet";
import { BANDS } from "@/lib/testing/pricingBandsFixture";
import { processingFeeFor } from "@/lib/pricing-bands-core";

jest.setTimeout(30000);

jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ card: "#fff", foreground: "#111", mutedForeground: "#666", muted: "#f5f5f5", border: "#ddd", background: "#fff", primary: "#0d9488" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: [] }) }));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn() }));
jest.mock("@/lib/pricing-bands", () => ({
  ...jest.requireActual("@/lib/pricing-bands-core"),
  usePricingBands: () => require("@/lib/testing/pricingBandsFixture").BANDS,
}));
jest.mock("lucide-react-native", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  const icon = (props: object) => mockReact.createElement(View, props);
  return new Proxy({}, { get: (_target, key) => (key === "__esModule" ? false : icon) });
});

// An item worth $200 at $14 a week, whose owner set a $70 deposit.
const ITEM = { id: 7, name: "Camping stove", category: "Sports & Outdoors", replacementValue: 200, dollarsPrice: 14, securityDeposit: 70 };
const trees: renderer.ReactTestRenderer[] = [];

beforeEach(() => { jest.useFakeTimers({ now: new Date(2026, 11, 1, 12) }); });
afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); jest.useRealTimers(); });

function renderSheet(onConfirm = jest.fn().mockResolvedValue(undefined)) {
  let tree!: renderer.ReactTestRenderer;
  act(() => { tree = renderer.create(<RentRequestSheet targetItem={ITEM} isOpen onClose={jest.fn()} onConfirm={onConfirm} />); });
  trees.push(tree);
  return { tree, onConfirm };
}
const textOf = (node: renderer.ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map((child) => textOf(child as never)).join("");
const press = async (tree: renderer.ReactTestRenderer, matcher: (n: renderer.ReactTestInstance) => boolean) => {
  const node = tree.root.findAll((n) => typeof n.props.onPress === "function" && matcher(n))[0];
  expect(node).toBeTruthy();
  await act(async () => { await node.props.onPress(); });
};
const pressDay = (tree: renderer.ReactTestRenderer, day: string) => press(tree, (n) => textOf(n) === day);
const pickDates = async (tree: renderer.ReactTestRenderer) => {
  await press(tree, (n) => n.props.testID === "rent-start-date");
  await pressDay(tree, "2"); // jumps straight to the return date
  await pressDay(tree, "9");
};

test("before dates are chosen it says so, and Send waits for the maximum-charge acknowledgment", () => {
  const { tree } = renderSheet();
  const text = textOf(tree.root);
  expect(text).toContain("Select dates to see cost breakdown");
  expect(text).toContain("Maximum charge if item is not returned: $200");
  expect(text).toContain("Only charged if the item is not returned and a claim is approved. Your deposit is applied first, and the total never goes above this amount. The rental price is separate.");
  expect(text).toContain("I agree that my saved card can be charged up to $200.00 if I don't return this item.");
  expect(text).toContain("(optional)");
  expect(text).toContain("0/140");
  expect(tree.root.findAll((n) => n.props.testID === "rent-send-request")[0].props.disabled).toBe(true);
});

test("choosing dates shows the web's cost breakdown: rental, total, fee on rental + deposit, and the deposit", async () => {
  const { tree } = renderSheet();
  await pickDates(tree);
  const text = textOf(tree.root);
  expect(text).toContain("Rental (7 days × $2.00/day)");
  expect(text).toContain("Security deposit");
  expect(text).toContain("$70.00");
  const fee = processingFeeFor(BANDS, 14 + 70) as number;
  expect(textOf(tree.root.findByProps({ testID: "rent-request-processing-fee" }))).toBe(`$${fee.toFixed(2)}`);
  // Order: rental line, then the security deposit, then the processing fee, then the total (rental + deposit + fee, the one payment).
  const order = ["Rental (7 days", "Security deposit", "Processing fee", "Total"].map((label) => text.indexOf(label));
  expect(order.every((at) => at >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(textOf(tree.root.findByProps({ testID: "rent-request-total" }))).toBe(`$${(14 + 70 + fee).toFixed(2)}`);
});

test("sends the dates, the acknowledgment and the trimmed note", async () => {
  const { tree, onConfirm } = renderSheet();
  await pickDates(tree);
  await press(tree, (n) => n.props.accessibilityRole === "checkbox");
  act(() => { tree.root.findAll((n) => typeof n.props.onChangeText === "function")[0].props.onChangeText("  Is it clean?  "); });
  await press(tree, (n) => n.props.testID === "rent-send-request");
  expect(onConfirm).toHaveBeenCalledWith({ startDate: "2026-12-02", endDate: "2026-12-09", replacementValueAcknowledged: true, message: "Is it clean?" });
});

test("a server rejection is shown inside the sheet", async () => {
  const { tree } = renderSheet(jest.fn().mockRejectedValue(new Error("Rentals are not available here")));
  await pickDates(tree);
  await press(tree, (n) => n.props.accessibilityRole === "checkbox");
  await press(tree, (n) => n.props.testID === "rent-send-request");
  expect(textOf(tree.root)).toContain("Rentals are not available here");
});
