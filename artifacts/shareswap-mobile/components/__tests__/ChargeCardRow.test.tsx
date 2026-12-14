import React, { act } from "react";
import renderer from "react-test-renderer";
import { PayDepositSheet } from "../PayDepositSheet";
import { PayRentalSheet } from "../PayRentalSheet";
import { apiPost } from "@/lib/api";

// The charged confirm sheet (holds are off as shipped): the card the charge goes on above the button, a Change link, and a decline that ends
// with "You weren't charged." and says nothing about a hold.

jest.setTimeout(30000);

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/hooks/useColors", () => ({
  useColors: () => ({ card: "#fff", foreground: "#111", mutedForeground: "#666", muted: "#f5f5f5", border: "#ddd", background: "#fff", primary: "#0d9488" }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useQuery: () => ({ data: { hasPaymentMethod: true, paymentMethod: { brand: "visa", last4: "0341" } } }),
}));
jest.mock("@/lib/api", () => ({ apiPost: jest.fn(), apiGet: jest.fn() }));
jest.mock("@/lib/pricing-bands", () => ({
  ...jest.requireActual("@/lib/pricing-bands-core"),
  usePricingBands: () => require("@/lib/testing/pricingBandsFixture").BANDS,
}));
jest.mock("lucide-react-native", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  const icon = (props: object) => mockReact.createElement(View, props);
  return { Shield: icon, Lock: icon, Coins: icon, CheckCircle: icon, CreditCard: icon, Tag: icon, Truck: icon, AlertCircle: icon, DollarSign: icon };
});

const trees: renderer.ReactTestRenderer[] = [];
afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); jest.mocked(apiPost).mockReset(); mockPush.mockReset(); });

const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const textOf = (node: renderer.ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map((child) => textOf(child as never)).join("");
const byId = (tree: renderer.ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props.testID === id);
const press = async (node: renderer.ReactTestInstance) => { await act(async () => { await node.props.onPress(); await flush(); }); };

function renderBorrow(props: { onChangeCard?: () => void; onClose?: () => void } = {}) {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <PayDepositSheet
        visible onClose={props.onClose ?? jest.fn()} onSuccess={jest.fn()} requestId={42} trustScore={0}
        item={{ name: "Camping stove", tier: 2, originalValue: "$50–$199", shareCoinPrice: 7, replacementValue: 200 } as never}
        startDate="2026-12-01" endDate="2026-12-03" onChangeCard={props.onChangeCard}
      />,
    );
  });
  trees.push(tree);
  return tree;
}

test("the borrow sheet shows the card in use above the Pay button", () => {
  const tree = renderBorrow();
  expect(textOf(byId(tree, "text-charge-card")[0])).toBe("Visa •••• 0341");
  const order = JSON.stringify(tree.toJSON());
  expect(order.indexOf("row-charge-card")).toBeGreaterThan(-1);
  expect(order.indexOf("row-charge-card")).toBeLessThan(order.indexOf("Place $60 deposit"));
});

test("Change hands over to the screen (which reopens the sheet), or opens the card page and closes when there is no screen handler", async () => {
  const onChangeCard = jest.fn();
  await press(byId(renderBorrow({ onChangeCard }), "link-change-card").find((n) => typeof n.props.onPress === "function")!);
  expect(onChangeCard).toHaveBeenCalledTimes(1);
  expect(mockPush).not.toHaveBeenCalled();

  const onClose = jest.fn();
  await press(byId(renderBorrow({ onClose }), "link-change-card").find((n) => typeof n.props.onPress === "function")!);
  expect(onClose).toHaveBeenCalled();
  expect(mockPush).toHaveBeenCalledWith("/payment-methods");
});

test("a declined card: the reason, then \"You weren't charged.\", with no hold wording", async () => {
  jest.mocked(apiPost).mockRejectedValue(Object.assign(new Error("declined"), { code: "card_declined", status: 402 }));
  const tree = renderBorrow();
  const pay = tree.root.findAll((n) => typeof n.props.onPress === "function" && textOf(n).includes("Place $60 deposit"))[0];
  await press(pay);
  const text = JSON.stringify(tree.toJSON());
  expect(text).toContain("Your card was declined. Try another card or contact your bank.");
  expect(text).toContain("You weren't charged.");
  // The error box (the reason and the note under it) carries no hold wording.
  const errorTexts = tree.root.findAll((n) => (n.type as unknown) === "Text" && /declined|weren't charged/.test(textOf(n))).map((n) => textOf(n));
  expect(errorTexts.length).toBeGreaterThanOrEqual(2);
  for (const t of errorTexts) expect(t).not.toMatch(/\bhold\b/i);
});

test("the rental sheet shows the same card row above its Pay button", () => {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <PayRentalSheet
        visible onClose={jest.fn()} onSuccess={jest.fn()} requestId={42}
        item={{ name: "Camping stove", tier: 2, category: "Sports & Outdoors", replacementValue: 200, dollarsPrice: "14", securityDeposit: 70 } as never}
        startDate="2026-12-01" endDate="2026-12-04"
      />,
    );
  });
  trees.push(tree);
  expect(textOf(byId(tree, "text-charge-card")[0])).toBe("Visa •••• 0341");
  const order = JSON.stringify(tree.toJSON());
  expect(order.indexOf("row-charge-card")).toBeLessThan(order.indexOf("Pay $"));
});

test("extra verification on a charged sheet: the message and \"You weren't charged.\", no card-settings button (Change is on the card row)", async () => {
  jest.mocked(apiPost).mockRejectedValue(Object.assign(new Error("verify"), { code: "CARD_VERIFICATION_REQUIRED", status: 402 }));
  const tree = renderBorrow();
  await press(tree.root.findAll((n) => typeof n.props.onPress === "function" && textOf(n).includes("Place $60 deposit"))[0]);
  const text = JSON.stringify(tree.toJSON());
  expect(text).toContain("Your bank needs extra verification for this card. Try a different card.");
  expect(text).toContain("You weren't charged.");
  expect(byId(tree, "link-card-settings")).toHaveLength(0);
  expect(text).not.toContain("Open card settings");
  expect(byId(tree, "link-change-card").length).toBeGreaterThan(0);
});
