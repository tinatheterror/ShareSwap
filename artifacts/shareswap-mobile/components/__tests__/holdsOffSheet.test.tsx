import React, { act } from "react";
import renderer from "react-test-renderer";
import { PayDepositSheet } from "../PayDepositSheet";

// HOLDS_ENABLED is false for launch (lib/holdsFlag.ts): a 2-day borrow shows the charge sheet, with the fee, and no hold wording. Nothing mocks the switch here.

jest.setTimeout(30000);

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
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
afterEach(() => { act(() => { for (const t of trees.splice(0)) t.unmount(); }); });

test("a 2-day borrow is the charge sheet: the fee in the button, charge wording, no hold wording", () => {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <PayDepositSheet
        visible onClose={jest.fn()} onSuccess={jest.fn()} requestId={42} trustScore={0}
        item={{ name: "Camping stove", tier: 2, originalValue: "$50–$199", shareCoinPrice: 7, replacementValue: 200 } as never}
        startDate="2026-12-01" endDate="2026-12-03"
      />,
    );
  });
  trees.push(tree);
  const text = JSON.stringify(tree.toJSON());
  expect(text).toMatch(/Pay \$\d+\.\d\d fee \+ Place \$60 deposit/);
  expect(text).toContain("Refundable charge");
  expect(text).toContain("Charged now. Deposit refunded after return unless there");
  expect(text).not.toMatch(/Authorized hold, not charged|Not a charge\. Released after return|Deposit hold released|can.t hold this deposit|Authorize \$\d+ Deposit Hold/i);
});
