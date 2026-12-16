import React, { act } from "react";
import renderer from "react-test-renderer";

// HOLDS_ENABLED is false for launch (lib/holdsFlag.ts): the Help deposit answers say in-app deposits are a refundable charge plus a non-refundable
// processing fee, in-person deposits have no fee, and nothing explains a hold. Nothing mocks the switch here.

let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({ useRouter: () => ({ navigate: jest.fn(), push: jest.fn() }), useLocalSearchParams: () => mockParams }));
jest.mock("lucide-react-native", () => new Proxy({ __esModule: true }, { get: (target, prop) => (prop in target ? (target as never)[prop] : () => null) }));
jest.mock("@/hooks/useColors", () => ({ useColors: () => ({ background: "#fff", foreground: "#111", mutedForeground: "#666", card: "#fff", border: "#ddd", primary: "#0d9488" }) }));
jest.mock("@/context/OnboardingContext", () => ({ useOnboarding: () => ({ replay: jest.fn() }) }));

import HelpScreen from "../../app/help";

const textOf = (node: renderer.ReactTestInstance): string => node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const HOLD_ONLY = /Authorized hold, not charged|Not a charge\. Released after return|deposit hold|hold on your card|It's a hold|uses a hold|use a deposit hold/i;

// A focused FAQ answer schedules scroll timers (150, 500 and 1200 ms); they are cleared on unmount, so every tree is unmounted when its test ends.
// Left mounted, they fire during a later test file in the same worker and fail it.
const trees: renderer.ReactTestRenderer[] = [];
afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); });

async function mount(open: string) {
  mockParams = { open };
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<HelpScreen />); });
  trees.push(tree);
  return tree;
}

test("the borrowing deposit answer is a refundable charge plus a processing fee, and in-person (borrows only) has no fee", async () => {
  const text = textOf((await mount("deposits")).root);
  expect(text).toContain("A trust deposit is a refundable charge");
  expect(text).toContain("In-app deposits are a refundable charge plus a processing fee. Deposits handled in person (borrows only) have no processing fee");
  expect(text).toContain("Pay within 48 hours of acceptance");
  expect(text).toContain("We remind you 24 hours and 6 hours before it does");
  expect(text).not.toMatch(HOLD_ONLY);
});

test("the processing fee answer covers every in-app deposit, and does not mention a hold", async () => {
  const text = textOf((await mount("fee")).root);
  expect(text).toContain("It covers card processing for in-app deposits and rentals. You see the exact amount before you pay.");
  expect(text).toContain("In-app deposits: your deposit is charged, then refunded in full after a normal return. The processing fee is not part of that refund.");
  expect(text).toContain("In-person deposits (borrows only): no processing fee.");
  expect(text).toContain("If you cancel: your deposit is refunded, but the fee is kept. A rental cancelled before the handoff gets the rental fee and the deposit back.");
  expect(text).toContain("If the owner cancels or blocks you, or the request expires: you get everything back, the fee included (for a rental, the rental fee too).");
  expect(text).toContain("Refunds take 5–10 business days to appear on your card.");
  expect(text).not.toContain("covers card processing and payment handling");
  expect(text).not.toMatch(/Borrows of 3 days or less use a hold/);
});

test("the flow steps and the other answers have no hold wording", async () => {
  const text = textOf((await mount("deposits")).root);
  expect(text).toContain("Deposit paid");
  expect(text).toContain("Deposit refunded");
  expect(text).not.toContain("Deposit hold released");
  expect(text).not.toContain("Deposit hold authorized");
});
