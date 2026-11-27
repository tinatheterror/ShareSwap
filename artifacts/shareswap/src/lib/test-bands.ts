import type { PricingBands } from "./pricing-bands";

/** What GET /api/pricing-bands returns (api-server deposit-bands.ts, replacement-value.ts, tier-bands.ts), for tests of the calculators. */
export const TEST_BANDS: PricingBands = {
  depositBands: [
    { band: 1, min: 0, max: 50, borrowDepositPercent: 0.1, rentalDepositPercent: 0.25 },
    { band: 2, min: 50, max: 200, borrowDepositPercent: 0.2, rentalDepositPercent: 0.3 },
    { band: 3, min: 200, max: 500, borrowDepositPercent: 0.3, rentalDepositPercent: 0.35 },
    { band: 4, min: 500, max: null, borrowDepositPercent: 0.4, rentalDepositPercent: 0.4 },
  ],
  categoryRentalRates: { "Baby & Kids": 0.05, Electronics: 0.07, "Tools & Equipment": 0.06, "Home & Kitchen": 0.05, "Clothing & Accessories": 0.08, "Hobbies & Collectibles": 0.04 },
  defaultRentalRate: 0.05,
  floors: { borrowDeposit: 5, rentalDeposit: 10, weeklyRate: 3 },
  rentalDiscounts: [
    { minDays: 28, percent: 20, label: "20% off — monthly rate" },
    { minDays: 14, percent: 10, label: "10% off — multi-week" },
  ],
  trustDepositLevels: [
    { minScore: 500, name: "ShareSwap Champion", discountPercent: 60 },
    { minScore: 300, name: "Community Pillar", discountPercent: 40 },
    { minScore: 150, name: "Trusted Member", discountPercent: 20 },
    { minScore: 50, name: "Neighbour", discountPercent: 10 },
    { minScore: 0, name: "Newcomer", discountPercent: 0 },
  ],
  shareCoins: {
    ranges: [
      { label: "Under $50", tier: 1 },
      { label: "$50–$199", tier: 2 },
      { label: "$200–$499", tier: 3 },
      { label: "$500+", tier: 4 },
    ],
    tierDropConditions: ["Fair", "Well Loved"],
    byTier: { "1": 5, "2": 10, "3": 20, "4": 40 },
  },
  borrowRentCap: 2000,
  borrowDeposit: { maxHeldDays: 4, stripePercent: 0.029, stripeFixed: 0.3, markup: 1.25, roundUpTo: 0.05 },
};
