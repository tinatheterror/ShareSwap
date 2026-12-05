import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { PayRentalSheet } from "../PayRentalSheet";
import { apiPost } from "@/lib/api";
import { BANDS } from "@/lib/testing/pricingBandsFixture";
import { processingFeeFor } from "@/lib/pricing-bands-core";

jest.setTimeout(30000);

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ card: "#fff", foreground: "#111", mutedForeground: "#666", muted: "#f5f5f5", border: "#ddd", background: "#fff", primary: "#0d9488" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: jest.fn() }) }));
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
const FIVE_DAYS = { startDate: "2026-12-01", endDate: "2026-12-05" };
const FOUR_DAYS = { startDate: "2026-12-01", endDate: "2026-12-04" };
function renderSheet(dates: { startDate: string; endDate: string } = { startDate: "2026-12-01", endDate: "2026-12-03" }) {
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
  consentMessage: "A deposit hold isn’t available for this rental. Charged now. Deposit refunded after return unless there's a claim. Fee isn't refundable.", depositAmount: DEPOSIT, processingFee,
});

afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); jest.mocked(apiPost).mockReset(); });

test("with the deposit held, the fee is on the rental alone", async () => {
  const heldFee = processingFeeFor(BANDS, RENTAL) as number;
  const chargedFee = processingFeeFor(BANDS, RENTAL + DEPOSIT) as number;
  expect(heldFee).toBeGreaterThan(0);
  expect(heldFee).toBeLessThan(chargedFee);
  const tree = renderSheet();
  expect(tree.root.findByProps({ testID: "rental-processing-fee" }).props.children).toEqual(["$", heldFee.toFixed(2)]);
});

test("the 5-day rule: 4 days shows a hold, 5 days shows a refundable deposit charge", () => {
  const four = JSON.stringify(renderSheet(FOUR_DAYS).toJSON());
  expect(four).toContain("Security deposit");
  expect(four).toContain("Authorized hold, not charged");
  expect(four).not.toContain("Deposit hold");
  expect(four).toContain("Not a charge. Released after return unless there's a claim.");
  expect(four).toContain("rental-hold-learn-more");
  expect(four).toContain("not charged");
  expect(four).not.toContain("Refundable deposit");
  const five = JSON.stringify(renderSheet(FIVE_DAYS).toJSON());
  expect(five).toContain("Security deposit");
  expect(five).not.toContain("Refundable deposit");
  expect(five).toContain("Refundable charge");
  expect(five).not.toContain("— not charged");
});

test("a 5-day rental: definite wording, the fee on rental + deposit, and one Pay pays it with no second sheet", async () => {
  const chargedFee = processingFeeFor(BANDS, RENTAL_5 + DEPOSIT) as number;
  jest.mocked(apiPost).mockRejectedValueOnce(consentError(chargedFee)).mockResolvedValueOnce({ selectionState: "confirmed" } as never);
  const tree = renderSheet(FIVE_DAYS);
  expect(tree.root.findByProps({ testID: "rental-processing-fee" }).props.children).toEqual(["$", chargedFee.toFixed(2)]);
  expect(textOf(tree.root.findByProps({ testID: "rental-processing-fee-note" }))).toContain("isn't refundable if you cancel");
  const consent = textOf(tree.root.findByProps({ testID: "rental-refundable-consent" }));
  expect(consent).toContain("Charged now. Deposit refunded after return unless there's a claim. Fee isn't refundable.");
  expect(consent).toContain("Learn more");
  mockPush.mockClear();
  await press(tree, (n) => n.props.testID === "rental-charge-learn-more");
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/help", params: { open: "fee" } });
  expect(consent).not.toContain("in the same payment as your rental");
  await press(tree, hasText(`Pay $${(RENTAL_5 + DEPOSIT + chargedFee).toFixed(2)}`));
  expect(jest.mocked(apiPost).mock.calls.map(([path]) => path)).toEqual(["/api/rentals/create-payment-hold", "/api/requests/42/confirm-refundable-deposit"]);
  const after = JSON.stringify(tree.toJSON());
  for (const gone of ["Confirm refundable deposit", "Payment Confirmation", "Confirm refundable payment", "can't hold this deposit"]) expect(after).not.toContain(gone);
});

test("fallback: a short rental shown as a hold whose card cannot hold it gets its own confirmation, then pays", async () => {
  const chargedFee = processingFeeFor(BANDS, RENTAL + DEPOSIT) as number;
  jest.mocked(apiPost).mockRejectedValueOnce(consentError(chargedFee)).mockResolvedValueOnce({ selectionState: "confirmed" } as never);
  const tree = renderSheet();
  await press(tree, hasText("place hold"));
  expect(jest.mocked(apiPost)).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(tree.toJSON())).toContain("Your card can't hold this deposit");
  expect(tree.root.findByProps({ testID: "refundable-rental" }).props.children).toEqual(["$", RENTAL.toFixed(2)]);
  expect(tree.root.findByProps({ testID: "refundable-processing-fee" }).props.children).toEqual(["$", chargedFee.toFixed(2)]);
  expect(tree.root.findByProps({ testID: "refundable-total" }).props.children).toEqual(["$", (DEPOSIT + RENTAL + chargedFee).toFixed(2)]);
  await press(tree, hasText(`Pay $${(DEPOSIT + RENTAL + chargedFee).toFixed(2)}`));
  expect(jest.mocked(apiPost)).toHaveBeenLastCalledWith("/api/requests/42/confirm-refundable-deposit", {});
});

test("a card that needs authentication keeps the renter on the one sheet with the error", async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(consentError(1)).mockResolvedValueOnce({ requiresAction: true } as never);
  const tree = renderSheet(FIVE_DAYS);
  await press(tree, hasText("Pay $"));
  expect(JSON.stringify(tree.toJSON())).toContain("needs additional authentication");
  expect(JSON.stringify(tree.toJSON())).not.toContain("Confirm refundable deposit");
});
