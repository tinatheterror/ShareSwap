// Swap Calculator — value-based with ShareCoin offsets, no tier restrictions

import { getPricingBands, shareCoinsForTierFromBands, type PricingBands } from "@/lib/pricing-bands";

// A tier's ShareCoin value comes from the server (GET /api/pricing-bands); the app keeps no table of its own.

// Maximum allowed ShareCoin offset between the two sides of a swap
export const MAX_SWAP_OFFSET = 20;

/** The ShareCoin value of a tier, or null until the server's tables have loaded (show a dash, never a guess). */
export function getTierShareCoins(tier: number, bands: PricingBands | null = getPricingBands()): number | null {
  return shareCoinsForTierFromBands(tier, bands);
}

/** The total ShareCoin value of several tiers, or null until the tables have loaded. */
export function sumTierShareCoins(tiers: number[], bands: PricingBands | null = getPricingBands()): number | null {
  let total = 0;
  for (const tier of tiers) {
    const value = getTierShareCoins(tier, bands);
    if (value === null) return null;
    total += value;
  }
  return total;
}

export interface MultiSwapResult {
  yourTotal: number;
  theirTotal: number;
  offset: number;
  offsetDirection: 'none' | 'you_pay' | 'you_receive';
  isFair: boolean;
  exceedsMax: boolean;
  message: string;
}

/** Primary calculation: compare two side totals (in ShareCoins) */
export function calculateMultiSwap(yourSC: number, theirSC: number): MultiSwapResult {
  const offset = Math.abs(yourSC - theirSC);
  const offsetDirection =
    offset === 0 ? 'none' : yourSC < theirSC ? 'you_pay' : 'you_receive';
  const exceedsMax = offset > MAX_SWAP_OFFSET;

  let message: string;
  if (offset === 0) {
    message = 'Fair swap — no ShareCoin adjustment needed';
  } else if (exceedsMax) {
    message = `Offset of ${offset} SC exceeds the ${MAX_SWAP_OFFSET} SC maximum`;
  } else if (offsetDirection === 'you_pay') {
    message = `You pay ${offset} ShareCoins to balance the swap`;
  } else {
    message = `You receive +${offset} ShareCoins to balance the swap`;
  }

  return { yourTotal: yourSC, theirTotal: theirSC, offset, offsetDirection, isFair: offset === 0, exceedsMax, message };
}

// ── Backward-compatible types & functions ────────────────────────────────────

export type SwapFairness = 'fair' | 'offset_required' | 'not_allowed';

export interface SwapCalculation {
  fairness: SwapFairness;
  tierDifference: number;
  offsetRequired: number;
  offsetDirection: 'none' | 'you_pay' | 'they_pay';
  yourTier: number;
  theirTier: number;
  yourShareCoins: number;
  theirShareCoins: number;
  message: string;
}

export interface SwapEligibility {
  canSwap: boolean;
  acceptableTiers: number[];
  yourTier: number;
  yourShareCoins: number;
  fairSwapMessage: string;
}

/** Single-item comparison — kept for any remaining callers */
export function calculateSwap(yourTier: number, theirTier: number, bands: PricingBands | null = getPricingBands()): SwapCalculation | null {
  const yourShareCoins = getTierShareCoins(yourTier, bands);
  const theirShareCoins = getTierShareCoins(theirTier, bands);
  if (yourShareCoins === null || theirShareCoins === null) return null;
  const tierDifference = Math.abs(yourTier - theirTier);
  const offset = Math.abs(yourShareCoins - theirShareCoins);
  const offsetDirection =
    yourShareCoins < theirShareCoins ? 'you_pay'
    : yourShareCoins > theirShareCoins ? 'they_pay'
    : 'none';
  const exceedsMax = offset > MAX_SWAP_OFFSET;
  const fairness: SwapFairness =
    exceedsMax ? 'not_allowed' : offset === 0 ? 'fair' : 'offset_required';

  return {
    fairness,
    tierDifference,
    offsetRequired: offset,
    offsetDirection,
    yourTier,
    theirTier,
    yourShareCoins,
    theirShareCoins,
    message:
      offset === 0 ? 'Fair swap! No offset needed.'
      : exceedsMax ? `Offset too large (${offset} SC exceeds max ${MAX_SWAP_OFFSET} SC)`
      : offsetDirection === 'you_pay'
        ? `You pay ${offset} ShareCoins to balance the swap`
        : `You receive +${offset} ShareCoins to balance the swap`,
  };
}

export function getSwapEligibility(tier: number, bands: PricingBands | null = getPricingBands()): SwapEligibility | null {
  const yourShareCoins = getTierShareCoins(tier, bands);
  if (yourShareCoins === null) return null;
  return {
    canSwap: true,
    acceptableTiers: [1, 2, 3, 4],
    yourTier: tier,
    yourShareCoins,
    fairSwapMessage: `Any tier — value difference settled with ShareCoins (max ${MAX_SWAP_OFFSET} SC offset)`,
  };
}

/** The name shown next to a tier's ShareCoin value on an item's swap line, as on the item page. */
export function getTierSubtitle(tier: number): string {
  return ({ 1: "Budget Friendly Item", 2: "Everyday Item", 3: "Premium Item", 4: "High Value Item" } as Record<number, string>)[tier] ?? `Tier ${tier}`;
}

export function getSwapTierLabel(tier: number): string {
  return `Tier ${tier}`;
}

export function getAcceptableSwapsLabel(_tier: number): string {
  return `Any tier · value difference settled with ShareCoins (max ${MAX_SWAP_OFFSET} SC)`;
}
