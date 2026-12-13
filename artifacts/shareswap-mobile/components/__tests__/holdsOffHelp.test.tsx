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

async function mount(open: string) {
  mockParams = { open };
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<HelpScreen />); });
  return tree;
}

test("the borrowing deposit answer is a refundable charge plus a non-refundable fee, and in-person has no fee", async () => {
  const text = textOf((await mount("deposits")).root);
  expect(text).toContain("A trust deposit is a refundable charge");
  expect(text).toContain("In-app deposits are a refundable charge plus a non-refundable processing fee. Deposits handled in person have no processing fee");
  expect(text).toContain("Pay within 48 hours of acceptance");
  expect(text).not.toMatch(HOLD_ONLY);
});

test("the processing fee answer covers every in-app deposit, and does not mention a hold", async () => {
  const text = textOf((await mount("fee")).root);
  expect(text).toContain("It applies to every in-app deposit (every borrow and every rental)");
  expect(text).not.toMatch(/Borrows of 3 days or less use a hold/);
});

test("the flow steps and the other answers have no hold wording", async () => {
  const text = textOf((await mount("deposits")).root);
  expect(text).toContain("Deposit paid");
  expect(text).toContain("Deposit refunded");
  expect(text).not.toContain("Deposit hold released");
  expect(text).not.toContain("Deposit hold authorized");
});
