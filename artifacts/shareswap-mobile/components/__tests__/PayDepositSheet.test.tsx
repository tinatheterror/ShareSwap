import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { PayDepositSheet } from "../PayDepositSheet";
import { apiPost } from "@/lib/api";
import { BANDS } from "@/lib/testing/pricingBandsFixture";
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holdsFlag.ts). The flag-off behaviour is in holdsOff tests (lib/__tests__/holdsOff.test.ts and components/__tests__/holdsOff*.test.tsx).
jest.mock("@/lib/holdsFlag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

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
  return { Shield: icon, Lock: icon, Coins: icon, CheckCircle: icon };
});

const trees: renderer.ReactTestRenderer[] = [];
function renderSheet(over: { replacementValue?: number | null; startDate?: string; endDate?: string; maxChargeAckNeeded?: boolean } = {}) {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <PayDepositSheet
        visible onClose={jest.fn()} onSuccess={jest.fn()} requestId={42} trustScore={0}
        item={{ name: "Camping stove", tier: 2, originalValue: "$50–$199", shareCoinPrice: 7, replacementValue: "replacementValue" in over ? over.replacementValue : 200 } as never}
        startDate={over.startDate ?? "2026-12-01"} endDate={over.endDate ?? "2026-12-03"}
        maxChargeAckNeeded={over.maxChargeAckNeeded}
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
const json = (tree: renderer.ReactTestRenderer) => JSON.stringify(tree.toJSON());
const consentError = (processingFee: number) => Object.assign(new Error("consent"), {
  selectionState: "consent_required", consentRequired: true, consentEndpoint: "/api/requests/42/confirm-refundable-deposit",
  consentMessage: "Charged now. Deposit refunded after return unless there's a claim. Fee isn't refunded if you cancel.", depositAmount: 60, processingFee,
});

afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); jest.mocked(apiPost).mockReset(); });

test("a held deposit shows no fee, places only the hold and sends the server no fee", async () => {
  expect(BANDS.borrowDeposit.maxHeldDays).toBe(3);
  jest.mocked(apiPost).mockResolvedValueOnce({ paymentIntentId: "pi_hold" } as never).mockResolvedValueOnce({} as never);
  const tree = renderSheet();
  const text = json(tree);
  expect(text).not.toContain("Platform fee");
  expect(text).not.toContain("free");
  expect(text).toContain("Authorize $60 Deposit Hold");
  expect(text).not.toContain("Pay ");
  await press(tree, hasText("Authorize "));
  const paths = jest.mocked(apiPost).mock.calls.map(([path]) => path);
  expect(paths).toEqual(["/api/stripe/create-deposit-hold", "/api/requests/42/pay-deposit"]);
  const body = jest.mocked(apiPost).mock.calls[1][1] as Record<string, unknown>;
  for (const key of ["processingFee", "totalAmount", "platformFeeChargeId"]) expect(body).not.toHaveProperty(key);
});

test("a refundable charge pays straight from the one sheet: the consent wording is on it and there is no second sheet", async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(consentError(2.75)).mockResolvedValueOnce({ selectionState: "confirmed" } as never);
  const tree = renderSheet({ startDate: "2026-12-03", endDate: "2026-12-08" });
  const before = json(tree);
  expect(before).toContain("Charged now. Deposit refunded after return unless there's a claim. Fee isn't refunded if you cancel.");
  expect(before).not.toContain("real, refundable charge");
  expect(before).toContain("Learn more");
  expect(before).not.toContain("will be charged now and refunded after return");
  expect(before).not.toContain("processing fee isn't refundable if you cancel");
  await press(tree, hasText("fee + Place"));
  expect(jest.mocked(apiPost)).toHaveBeenLastCalledWith("/api/requests/42/confirm-refundable-deposit", {});
  const after = json(tree);
  for (const gone of ["Confirm refundable deposit", "Payment Confirmation", "Confirm refundable payment"]) expect(after).not.toContain(gone);
  expect(tree.root.findAllByProps({ testID: "refundable-total" })).toHaveLength(0);
  expect(after).toContain("Processing fee");
});

test("a card that needs authentication keeps the borrower on the one sheet with the error", async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(consentError(0)).mockResolvedValueOnce({ requiresAction: true } as never);
  const tree = renderSheet({ startDate: "2026-12-03", endDate: "2026-12-08" });
  await press(tree, hasText("Place "));
  expect(json(tree)).toContain("needs additional authentication");
  expect(json(tree)).not.toContain("Confirm refundable deposit");
});

test("a bank that insists on verification is a clear card error, and the borrower can pay again with another card", async () => {
  const verification = Object.assign(new Error("verify"), { status: 402, code: "CARD_VERIFICATION_REQUIRED", error: "Your bank needs extra verification for this card. Try a different card." });
  jest.mocked(apiPost)
    .mockRejectedValueOnce(consentError(2.75)).mockRejectedValueOnce(verification) // first try: consent, then the refused charge
    .mockRejectedValueOnce(consentError(2.75)).mockResolvedValueOnce({ selectionState: "confirmed" } as never); // second try, another card
  const tree = renderSheet({ startDate: "2026-12-03", endDate: "2026-12-08" });
  await press(tree, hasText("Place "));
  expect(json(tree)).toContain("Your bank needs extra verification for this card. Try a different card.");
  expect(json(tree)).not.toContain("Refundable deposit charged");
  await press(tree, hasText("Place "));
  expect(json(tree)).toContain("Refundable deposit charged");
  expect(json(tree)).not.toContain("extra verification");
});

test("fallback: a 3-day borrow shown as a hold whose card cannot hold it gets its own confirmation, not a silent charge", async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(consentError(2.75)).mockResolvedValueOnce({ selectionState: "confirmed" } as never);
  const tree = renderSheet({ startDate: "2026-12-01", endDate: "2026-12-03" });
  await press(tree, hasText("Authorize "));
  expect(jest.mocked(apiPost)).toHaveBeenCalledTimes(1);
  expect(json(tree)).toContain("Your card can’t hold this deposit");
  expect(tree.root.findByProps({ testID: "refundable-total" }).props.children).toEqual(["$", "62.75"]);
  await press(tree, hasText("Pay $62.75"));
  expect(jest.mocked(apiPost)).toHaveBeenLastCalledWith("/api/requests/42/confirm-refundable-deposit", {});
});

test("a hold's sheet carries no charge consent wording", () => {
  expect(json(renderSheet())).not.toContain("will be charged now");
});

test("the deposit comes from the item's replacement value, not $0", () => {
  const withValue = json(renderSheet({ replacementValue: 200 }));
  // A $200 item is in the $60 deposit band at trust score 0 (the same $60 the consent fixture uses).
  expect(withValue).toContain("$60");
  expect(withValue).not.toContain("$0.00");
  expect(withValue).not.toContain("$0 ");
  // No replacement value: the sheet cannot quote, so it must not offer to place anything.
  const tree = renderSheet({ replacementValue: null });
  const cta = tree.root.findAll((n) => typeof n.props.onPress === "function" && n.props.disabled === true);
  expect(cta.length).toBeGreaterThan(0);
});

test("a borrow of 4 days or more (Dec 3-8) shows a refundable charge, not a hold", () => {
  const text = json(renderSheet({ startDate: "2026-12-03", endDate: "2026-12-08" }));
  expect(text).toContain("Refundable charge");
  expect(text).toContain("Trust deposit");
  expect(text).toMatch(/Pay \$\d+(\.\d\d)? fee \+ Place \$60 deposit/);
  expect(text).not.toContain("Authorize ");
  expect(text).not.toContain("deposit hold, not a charge");
});

test("a borrow of up to 3 days shows a hold", () => {
  const text = json(renderSheet({ startDate: "2026-12-03", endDate: "2026-12-05" }));
  expect(text).toContain("Authorize $60 Deposit Hold");
  expect(text).not.toMatch(/fee \+ Place/);
});

test("a hold shows one short line with a Learn more link to the FAQ deposit answer, and the row is Trust deposit with an authorized-hold sub-line", () => {
  const tree = renderSheet({ startDate: "2026-12-03", endDate: "2026-12-05" });
  const text = json(tree);
  expect(text).toContain("Trust deposit");
  expect(text).toContain("Authorized hold, not charged");
  expect(text).not.toContain("Deposit hold");
  expect(text).toContain("Not a charge. Released after return unless there's a claim. ");
  expect(text).not.toMatch(/one extra day|pending or temporarily/);
  expect(tree.root.findAllByProps({ testID: "deposit-hold-learn-more" }).length).toBeGreaterThan(0);
});

test("Learn more opens the deposit answer for a hold and the processing fee answer for a charge", async () => {
  mockPush.mockClear();
  await press(renderSheet({ startDate: "2026-12-03", endDate: "2026-12-05" }), (n) => n.props.testID === "deposit-hold-learn-more");
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/help", params: { open: "deposits" } });
  await press(renderSheet({ startDate: "2026-12-03", endDate: "2026-12-08" }), (n) => n.props.testID === "deposit-hold-learn-more");
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/help", params: { open: "fee" } });
});

test("a charge always carries the processing fee in its button, a hold never does: nothing is waived", () => {
  const charge = json(renderSheet({ startDate: "2026-12-03", endDate: "2026-12-08" }));
  expect(charge).toMatch(/Pay \$\d+(\.\d\d)? fee \+ Place \$60 deposit/);
  const hold = json(renderSheet({ startDate: "2026-12-03", endDate: "2026-12-05" }));
  expect(hold).toContain("Authorize $60 Deposit Hold");
  expect(hold).not.toMatch(/fee \+ Place/);
});

test("the processing fee shows in the breakdown under the trust deposit for a charge, and not at all for a hold", () => {
  const charge = renderSheet({ startDate: "2026-12-03", endDate: "2026-12-08" });
  const fee = charge.root.findByProps({ testID: "deposit-processing-fee" });
  expect(textOf(fee)).toMatch(/^\$\d+\.\d\d$/);
  expect(json(charge)).toContain("Processing fee");
  const hold = renderSheet({ startDate: "2026-12-03", endDate: "2026-12-05" });
  expect(hold.root.findAllByProps({ testID: "deposit-processing-fee" })).toHaveLength(0);
  expect(json(hold)).not.toContain("Processing fee");
});

test("a borrow with no recorded maximum charge shows the box and checkbox, and cannot be paid until it is ticked", async () => {
  jest.mocked(apiPost).mockResolvedValueOnce({ paymentIntentId: "pi_hold" } as never).mockResolvedValueOnce({} as never);
  const tree = renderSheet({ maxChargeAckNeeded: true });
  expect(textOf(tree.root)).toContain("Maximum Charge if Item Is Not Returned: $200");
  const pay = () => tree.root.findAll((n) => typeof n.props.onPress === "function" && textOf(n).includes("Authorize "))[0];
  expect(pay().props.disabled).toBe(true);
  await press(tree, (n) => n.props.testID === "checkbox-max-charge-confirm");
  expect(pay().props.disabled).toBeFalsy();
  await press(tree, hasText("Authorize "));
  const calls = jest.mocked(apiPost).mock.calls;
  expect(calls[0][1]).toMatchObject({ requestId: 42, replacementValueAcknowledged: true });
  expect(calls[1][1]).toMatchObject({ replacementValueAcknowledged: true });
});

test("a borrow whose maximum is already recorded shows no box and sends no acknowledgment", async () => {
  jest.mocked(apiPost).mockResolvedValueOnce({ paymentIntentId: "pi_hold" } as never).mockResolvedValueOnce({} as never);
  const tree = renderSheet();
  expect(textOf(tree.root)).not.toContain("Maximum Charge if Item Is Not Returned");
  await press(tree, hasText("Authorize "));
  expect(jest.mocked(apiPost).mock.calls[0][1]).not.toHaveProperty("replacementValueAcknowledged");
});
