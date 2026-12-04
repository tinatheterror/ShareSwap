import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { PayDepositSheet } from "../PayDepositSheet";
import { apiPost } from "@/lib/api";
import { BANDS } from "@/lib/testing/pricingBandsFixture";

jest.setTimeout(30000);

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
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
  return { Shield: icon, Lock: icon, Coins: icon, CheckCircle: icon };
});

const trees: renderer.ReactTestRenderer[] = [];
function renderSheet(over: { replacementValue?: number | null; startDate?: string; endDate?: string } = {}) {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <PayDepositSheet
        visible onClose={jest.fn()} onSuccess={jest.fn()} requestId={42} trustScore={0}
        item={{ name: "Camping stove", tier: 2, originalValue: "$50–$199", shareCoinPrice: 7, replacementValue: "replacementValue" in over ? over.replacementValue : 200 } as never}
        startDate={over.startDate ?? "2026-12-01"} endDate={over.endDate ?? "2026-12-03"}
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
  consentMessage: "Borrows of 5 days or more use a refundable charge instead of a deposit hold.", depositAmount: 60, processingFee,
});

afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); jest.mocked(apiPost).mockReset(); });

test("a held deposit shows no fee, places only the hold and sends the server no fee", async () => {
  expect(BANDS.borrowDeposit.maxHeldDays).toBe(4);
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

test("a refundable charge shows the server's fee and the total charged now, then confirms", async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(consentError(2.75)).mockResolvedValueOnce({ selectionState: "confirmed" } as never);
  const tree = renderSheet();
  await press(tree, hasText("Authorize "));
  expect(tree.root.findByProps({ testID: "refundable-processing-fee" }).props.children).toEqual(["$", "2.75"]);
  expect(tree.root.findByProps({ testID: "refundable-total" }).props.children).toEqual(["$", "62.75"]);
  expect(json(tree)).toContain("Borrows of 5 days or more use a refundable charge");
  await press(tree, hasText("Confirm refundable payment"));
  expect(jest.mocked(apiPost)).toHaveBeenLastCalledWith("/api/requests/42/confirm-refundable-deposit", {});
  expect(json(tree)).toContain("Processing fee");
});

test("a borrower whose fee is waived sees the deposit alone", async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(consentError(0));
  const tree = renderSheet();
  await press(tree, hasText("Authorize "));
  expect(tree.root.findAllByProps({ testID: "refundable-processing-fee" })).toHaveLength(0);
  expect(json(tree)).not.toContain("Charged now");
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

test("a 5-day or longer borrow (accepted dates Dec 3-8) shows a refundable charge, not a hold", () => {
  const text = json(renderSheet({ startDate: "2026-12-03", endDate: "2026-12-08" }));
  expect(text).toContain("refundable charge");
  expect(text).toMatch(/Pay \$\d+(\.\d\d)? fee \+ Place \$60 deposit/);
  expect(text).not.toContain("Authorize ");
  expect(text).not.toContain("deposit hold, not a charge");
});

test("a borrow of up to 4 days still shows a hold", () => {
  const text = json(renderSheet({ startDate: "2026-12-03", endDate: "2026-12-06" }));
  expect(text).toContain("Authorize $60 Deposit Hold");
  expect(text).not.toMatch(/fee \+ Place/);
});

test("a charge always carries the processing fee in its button, a hold never does: nothing is waived", () => {
  const charge = json(renderSheet({ startDate: "2026-12-03", endDate: "2026-12-08" }));
  expect(charge).toMatch(/Pay \$\d+(\.\d\d)? fee \+ Place \$60 deposit/);
  const hold = json(renderSheet({ startDate: "2026-12-03", endDate: "2026-12-06" }));
  expect(hold).toContain("Authorize $60 Deposit Hold");
  expect(hold).not.toMatch(/fee \+ Place/);
});
