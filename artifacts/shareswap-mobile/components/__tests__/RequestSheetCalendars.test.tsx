// The borrow and rent sheets' calendars on fixed days: the last day of a month, of the year, and of February.
// After the start date is picked, the return-date calendar must open on the next day's month with that day selectable.
import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { BorrowRequestSheet, dayAfter } from "../BorrowRequestSheet";
import { RentRequestSheet } from "../RentRequestSheet";

jest.setTimeout(30000);

jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 1, trustScore: 0 } }) }));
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

const ITEM = { id: 7, name: "Camping stove", category: "Sports & Outdoors", replacementValue: 200, dollarsPrice: 14, securityDeposit: 70, shareCoinPrice: 7, tier: 2 };
const trees: renderer.ReactTestRenderer[] = [];
afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); jest.useRealTimers(); });

const textOf = (node: renderer.ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map((child) => textOf(child as never)).join("");
const enabledDays = (tree: renderer.ReactTestRenderer) =>
  tree.root.findAll((n) => typeof n.props.onPress === "function" && n.props.disabled === false && /^\d{1,2}$/.test(textOf(n)));
const press = async (node: renderer.ReactTestInstance) => { await act(async () => { await node.props.onPress(); }); };

type Which = "borrow" | "rent";
function mount(which: Which, now: Date) {
  jest.useFakeTimers({ now });
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      which === "borrow"
        ? <BorrowRequestSheet isOpen onClose={jest.fn()} onConfirm={jest.fn()} targetItem={ITEM} />
        : <RentRequestSheet isOpen onClose={jest.fn()} onConfirm={jest.fn()} targetItem={ITEM} />,
    );
  });
  trees.push(tree);
  return tree;
}
const openStart = (tree: renderer.ReactTestRenderer, which: Which) =>
  press(which === "rent"
    ? tree.root.findAll((n) => n.props.testID === "rent-start-date" && typeof n.props.onPress === "function")[0]
    : tree.root.findAll((n) => typeof n.props.onPress === "function" && textOf(n).includes("Select date"))[0]);

// Today is the last day of the month, start there; the return calendar must open on the next month at day 1.
const cases: [string, Date, string][] = [
  ["the last day of a 31-day month", new Date(2027, 0, 31, 12), "February 2027"],
  ["December 31", new Date(2026, 11, 31, 12), "January 2027"],
  ["the end of February (not a leap year)", new Date(2027, 1, 28, 12), "March 2027"],
  ["the end of February (leap year)", new Date(2028, 1, 29, 12), "March 2028"],
  ["the last day of a 30-day month", new Date(2027, 3, 30, 12), "May 2027"],
];

describe.each<Which>(["borrow", "rent"])("%s sheet calendar", (which) => {
  test.each(cases)("starting on %s opens the return calendar on the next month with day 1 selectable", async (_label, now, heading) => {
    const tree = mount(which, now);
    await openStart(tree, which);
    const days = enabledDays(tree);
    expect(days.map(textOf)).toEqual([String(now.getDate())]); // only today is selectable for the start date
    await press(days[0]);
    expect(textOf(tree.root)).toContain(heading);
    const ret = enabledDays(tree);
    expect(ret.length).toBeGreaterThan(0);
    expect(textOf(ret[0])).toBe("1");
  });

  test("starting on the 15th still opens the return calendar on that month, from the 16th", async () => {
    const tree = mount(which, new Date(2027, 5, 15, 12));
    await openStart(tree, which);
    await press(enabledDays(tree)[0]);
    expect(textOf(tree.root)).toContain("June 2027");
    expect(textOf(enabledDays(tree)[0])).toBe("16");
  });
});

test("the day after is the next calendar day, across month, year, leap day and clock changes", () => {
  const next = (y: number, m: number, d: number) => { const n = dayAfter(new Date(y, m, d)); return [n.getFullYear(), n.getMonth(), n.getDate(), n.getHours()]; };
  expect(next(2027, 0, 31)).toEqual([2027, 1, 1, 0]);
  expect(next(2026, 11, 31)).toEqual([2027, 0, 1, 0]);
  expect(next(2027, 1, 28)).toEqual([2027, 2, 1, 0]);
  expect(next(2028, 1, 28)).toEqual([2028, 1, 29, 0]);
  expect(next(2028, 1, 29)).toEqual([2028, 2, 1, 0]);
  expect(next(2027, 2, 13)).toEqual([2027, 2, 14, 0]); // spring clock change in Canada
  expect(next(2027, 10, 6)).toEqual([2027, 10, 7, 0]); // autumn clock change
});
