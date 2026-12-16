import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { PayRentalSheet } from "../PayRentalSheet";
import { apiPost } from "@/lib/api";
import { BANDS } from "@/lib/testing/pricingBandsFixture";
import { processingFeeFor } from "@/lib/pricing-bands-core";
import { calculateRentalPrice } from "@/lib/rental-calculator";

jest.setTimeout(30000);

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ card: "#fff", foreground: "#111", mutedForeground: "#666", muted: "#f5f5f5", border: "#ddd", background: "#fff", primary: "#0d9488" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
// The card row on a charged sheet reads the saved card; these suites have none (the row is tested in ChargeCardRow.test.tsx).
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: jest.fn() }), useQuery: () => ({ data: undefined }) }));
jest.mock("@/lib/api", () => ({ apiPost: jest.fn(), apiGet: jest.fn() }));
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

const trees: renderer.ReactTestRenderer[] = [];
// A 3-day rental at $14 a week ($6.00), for an item worth $200 whose owner set a $70 deposit.
const RENTAL = 6;
const DEPOSIT = 70;
// A 5-day rental at $14 a week: five days of the daily rate, before any discount.
const RENTAL_5 = 10;
const FIVE_DAYS = { startDate: "2026-12-01", endDate: "2026-12-06" };
const FOUR_DAYS = { startDate: "2026-12-01", endDate: "2026-12-05" };
function renderSheet(dates: { startDate: string; endDate: string } = { startDate: "2026-12-01", endDate: "2026-12-04" }) { // days = return minus start
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <PayRentalSheet
        visible onClose={jest.fn()} onSuccess={jest.fn()} requestId={42}
        item={{ name: "Camping stove", tier: 2, category: "Sports & Outdoors", replacementValue: 200, dollarsPrice: "14", securityDeposit: DEPOSIT }}
        startDate={dates.startDate} endDate={dates.endDate}
      />,
    );
  });
  trees.push(tree);
  return tree;
}
const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const press = async (tree: renderer.ReactTestRenderer, matcher: (node: renderer.ReactTestInstance) => boolean) => {
  const node = tree.root.findAll((n) => typeof n.props.onPress === "function" && matcher(n))[0];
  expect(node).toBeTruthy();
  await act(async () => { await node.props.onPress(); await flush(); });
};
const textOf = (node: renderer.ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map((child) => textOf(child as never)).join("");
const hasText = (needle: string) => (node: renderer.ReactTestInstance) => textOf(node).includes(needle);
const consentError = (processingFee: number) => Object.assign(new Error("consent"), {
  selectionState: "consent_required", consentRequired: true, consentEndpoint: "/api/requests/42/confirm-refundable-deposit",
  consentMessage: "A deposit hold isn’t available for this rental. Charged now. Deposit refunded after return unless there's a claim. Fee isn't refunded if you cancel.", depositAmount: DEPOSIT, processingFee,
});

afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); jest.mocked(apiPost).mockReset(); });

test("every rental is one charge: the fee is on rental + deposit, with no hold wording, at any length", () => {
  const chargedFee = processingFeeFor(BANDS, RENTAL + DEPOSIT) as number;
  const tree = renderSheet();
  expect(tree.root.findByProps({ testID: "rental-processing-fee" }).props.children).toEqual(["$", chargedFee.toFixed(2)]);
  for (const dates of [undefined, FOUR_DAYS, FIVE_DAYS]) {
    const text = JSON.stringify(renderSheet(dates).toJSON());
    expect(text).toContain("Security deposit");
    expect(text).toContain("Refunded after a normal return");
    expect(text).not.toContain("Refundable charge");
    expect(text).not.toContain("Authorized hold, not charged");
    expect(text).not.toContain("rental-hold-learn-more");
  }
});

test("a 5-day rental: definite wording, the fee on rental + deposit, and one Pay pays it with no second sheet", async () => {
  const chargedFee = processingFeeFor(BANDS, RENTAL_5 + DEPOSIT) as number;
  jest.mocked(apiPost).mockRejectedValueOnce(consentError(chargedFee)).mockResolvedValueOnce({ selectionState: "confirmed" } as never);
  const tree = renderSheet(FIVE_DAYS);
  expect(tree.root.findByProps({ testID: "rental-processing-fee" }).props.children).toEqual(["$", chargedFee.toFixed(2)]);
  expect(textOf(tree.root.findByProps({ testID: "rental-processing-fee-note" }))).toBe("Kept if you cancel");
  const text = textOf(tree.root);
  expect(text).toContain("Charged now. Only the security deposit is refunded after a normal return.");
  // The duplicate notes and the blue info box are gone.
  for (const gone of ["Learn more", "Refundable charge", "isn't refundable if you cancel", "Deposit refunded after return unless there's a claim", "is charged now: the rental", "Charged today"]) expect(text).not.toContain(gone);
  await press(tree, hasText(`Pay $${(RENTAL_5 + DEPOSIT + chargedFee).toFixed(2)}`));
  expect(jest.mocked(apiPost).mock.calls.map(([path]) => path)).toEqual(["/api/rentals/create-payment-hold", "/api/requests/42/confirm-refundable-deposit"]);
  const after = JSON.stringify(tree.toJSON());
  for (const gone of ["Confirm refundable deposit", "Payment Confirmation", "Confirm refundable payment", "can't hold this deposit"]) expect(after).not.toContain(gone);
});

test("a card that needs authentication keeps the renter on the one sheet with the error", async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(consentError(1)).mockResolvedValueOnce({ requiresAction: true } as never);
  const tree = renderSheet(FIVE_DAYS);
  await press(tree, hasText("Pay $"));
  expect(JSON.stringify(tree.toJSON())).toContain("needs additional authentication");
  expect(JSON.stringify(tree.toJSON())).not.toContain("Confirm refundable deposit");
});

test("the breakdown runs rental, security deposit, processing fee, total, then the one charged-now line", () => {
  const fee = processingFeeFor(BANDS, RENTAL + DEPOSIT) as number;
  const tree = renderSheet();
  const text = textOf(tree.root);
  const order = ["Rental (3 days", "Security deposit", "Refunded after a normal return", "Processing fee", "Kept if you cancel", "Total", "Charged now. Only the security deposit is refunded after a normal return."].map((label) => text.indexOf(label));
  expect(order.every((at) => at >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  // No discount at 3 days, so no Rental total row.
  expect(text).not.toContain("Rental total");
  expect(textOf(tree.root.findByProps({ testID: "rental-deposit-amount" }))).toBe("$70.00");
  expect(textOf(tree.root.findByProps({ testID: "rental-total" }))).toBe(`$${(RENTAL + DEPOSIT + fee).toFixed(2)}`);
});

test("Rental total shows only when a discount applies, between the discount and the security deposit", () => {
  const rental = calculateRentalPrice(BANDS, 14, 14)!;
  expect(rental.discountPct).toBeGreaterThan(0);
  const tree = renderSheet({ startDate: "2026-12-01", endDate: "2026-12-15" });
  const text = textOf(tree.root);
  expect(textOf(tree.root.findByProps({ testID: "rental-total-after-discount" }))).toBe(`$${rental.total.toFixed(2)}`);
  const order = ["Rental (14 days", "10% off", "Rental total", "Security deposit", "Processing fee", "Total"].map((label) => text.indexOf(label));
  expect(order.every((at) => at >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
});

test("the heading matches the confirm-your-borrow sheet: a small label, then the item's name", () => {
  const tree = renderSheet();
  expect(textOf(tree.root.findByProps({ testID: "rental-confirm-label" }))).toBe("Confirm your rental");
  // The credit card icon sits in front of the label.
  const icon = JSON.stringify(tree.toJSON());
  expect(icon).toContain("rental-confirm-icon");
  expect(icon.indexOf("rental-confirm-icon")).toBeLessThan(icon.indexOf("rental-confirm-label"));
  expect(textOf(tree.root.findByProps({ testID: "rental-item-name" }))).toBe("Camping stove");
  const text = textOf(tree.root);
  expect(text).not.toContain("Confirm Your Rental");
  expect(text).not.toContain("Renting");
  // Label first, then the name, then the breakdown.
  expect(text.indexOf("Confirm your rental")).toBeLessThan(text.indexOf("Camping stove"));
  expect(text.indexOf("Camping stove")).toBeLessThan(text.indexOf("Rental ("));
});
