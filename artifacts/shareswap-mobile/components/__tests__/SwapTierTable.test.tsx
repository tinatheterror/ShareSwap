// The swap screens keep no ShareCoin-by-tier table of their own: every number is the server's (GET /api/pricing-bands).
import React from "react";
import { act } from "react";
import renderer from "react-test-renderer";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/hooks/useColors", () => ({ useColors: () => ({}) }));
jest.mock("@/lib/api", () => ({ apiGet: jest.fn(), photoUrl: (u: string) => u }));
jest.mock("@/components/SwapFairnessSummary", () => ({ SwapFairnessSummary: () => null }));
jest.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: undefined }) }));
let mockBands: unknown = null;
jest.mock("@/lib/pricing-bands", () => ({
  ...jest.requireActual("@/lib/pricing-bands-core"),
  usePricingBands: () => mockBands,
}));

import { calcSwap, useTierSC, MAX_SWAP_OFFSET } from "../SwapInventorySelector";
import { BANDS } from "../../lib/testing/pricingBandsFixture";

function probe() {
  let out!: ReturnType<typeof useTierSC>;
  function Probe() { out = useTierSC(); return null; }
  act(() => { renderer.create(<Probe />); });
  return out;
}

it("shows nothing until the server's numbers load: no tier is worth anything yet", () => {
  mockBands = null;
  const tiers = probe();
  expect(tiers.ready).toBe(false);
  expect([1, 2, 3, 4, undefined].map((t) => tiers.sc(t))).toEqual([null, null, null, null, null]);
});

it("reads each tier's ShareCoins from the server table, so changing the table changes the swap", () => {
  mockBands = BANDS;
  expect(probe().ready).toBe(true);
  expect([1, 2, 3, 4].map((t) => probe().sc(t))).toEqual([5, 10, 20, 40]);
  mockBands = { ...(BANDS as any), shareCoins: { ...(BANDS as any).shareCoins, byTier: { 1: 6, 2: 12, 3: 24, 4: 48 } } };
  expect([1, 2, 3, 4].map((t) => probe().sc(t))).toEqual([6, 12, 24, 48]);
  expect(probe().sc(undefined)).toBe(12);
});

it("the swap difference works from those numbers and stops at the maximum offset", () => {
  expect(calcSwap(10, 10)).toMatchObject({ offset: 0, isFair: true, offsetDirection: "none" });
  expect(calcSwap(5, 40)).toMatchObject({ offset: 35, exceedsMax: true, offsetDirection: "you_pay" });
  expect(MAX_SWAP_OFFSET).toBe(20);
});
