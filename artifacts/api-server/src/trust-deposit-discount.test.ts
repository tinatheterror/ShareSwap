import assert from "node:assert/strict";
import { test } from "node:test";
import { computeAuthoritativeBorrowDeposit } from "./routes/routes.js";
import { trustDepositDiscountPercent } from "./trust-deposit-discount.js";

test("the discount follows the trust level, at each boundary", () => {
  const cases: [number, number][] = [
    [0, 0], [49, 0],
    [50, 10], [149, 10],
    [150, 20], [299, 20],
    [300, 40], [499, 40],
    [500, 60], [900, 60],
  ];
  for (const [score, percent] of cases) assert.equal(trustDepositDiscountPercent(score), percent, `score ${score}`);
  assert.equal(trustDepositDiscountPercent(null), 0);
  assert.equal(trustDepositDiscountPercent(undefined), 0);
});

test("the borrow deposit applies the level discount to the deposit band's base amount", () => {
  const dress = { replacementValue: 650 }; // a $650 value is in the top band: 40% = $260 base
  assert.deepEqual(computeAuthoritativeBorrowDeposit(dress, 0), { amount: 260, base: 260, discount: 0, trust: 0 });
  assert.deepEqual(computeAuthoritativeBorrowDeposit(dress, 60), { amount: 234, base: 260, discount: 10, trust: 60 });
  assert.deepEqual(computeAuthoritativeBorrowDeposit(dress, 200), { amount: 208, base: 260, discount: 20, trust: 200 });
  assert.deepEqual(computeAuthoritativeBorrowDeposit(dress, 350), { amount: 156, base: 260, discount: 40, trust: 350 });
  assert.deepEqual(computeAuthoritativeBorrowDeposit(dress, 500), { amount: 104, base: 260, discount: 60, trust: 500 });
});

test("a $5 deposit is never discounted, and the floor never reports a discount that did not happen", () => {
  assert.deepEqual(computeAuthoritativeBorrowDeposit({ replacementValue: 25 }, 500), { amount: 5, base: 5, discount: 0, trust: 500 });
  // $10 base (20% of $50) at 60% off would be $4: the floor holds it at $5 and reports no discount.
  assert.deepEqual(computeAuthoritativeBorrowDeposit({ replacementValue: 50 }, 500), { amount: 5, base: 10, discount: 0, trust: 500 });
  assert.throws(() => computeAuthoritativeBorrowDeposit({ replacementValue: null, originalValue: "Under $50" }, 0), /no replacement value/);
});
