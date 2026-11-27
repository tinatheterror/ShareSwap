import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEPOSIT_FEE_MARKUP, MAX_HELD_BORROW_DAYS, STRIPE_FEE_FIXED, STRIPE_FEE_PERCENT, borrowDays, borrowDepositMode, depositProcessingFee, pricingBandsPayload, processingFeeFor,
} from "./deposit-bands.js";
import { PROCESSING_FEE_NOT_REFUNDABLE, refundableConsentMessage } from "./deposit-copy.js";
import { computeAuthoritativeRentalPricing } from "./rental-pricing.js";
import { depositRefundAmount, refundableDepositCents } from "./deposit-charge.js";

// The borrow deposit: held for 1-4 days (no fee), charged and refunded for 5 days or more (the borrower pays Stripe's cost plus 25%).

test("borrows of 1 to 4 days are held, 5 days or more are charged", () => {
  assert.equal(MAX_HELD_BORROW_DAYS, 4);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 14, 30].map(borrowDepositMode), ["authorization", "authorization", "authorization", "authorization", "refundable_charge", "refundable_charge", "refundable_charge", "refundable_charge", "refundable_charge"]);
});

test("a borrow's days count both ends, and a missing start counts from now", () => {
  const start = new Date("2026-10-05T12:00:00.000Z");
  const day = (n: number) => new Date(start.getTime() + n * 86_400_000);
  assert.equal(borrowDays(start, day(0)), 1);
  assert.equal(borrowDays(start, day(3)), 4, "Oct 5 to Oct 8 is 4 days: held");
  assert.equal(borrowDays(start, day(4)), 5, "Oct 5 to Oct 9 is 5 days: charged");
  assert.equal(borrowDays(start, day(3).toISOString()), 4, "dates may be strings");
  assert.equal(borrowDays(start, null), 1);
  assert.equal(borrowDays(null, new Date(start.getTime() + 36 * 3_600_000), start), 3, "from now: 36 hours is two days late, three counting both ends");
  assert.equal(borrowDays(day(5), start), 1, "an end before the start is one day, never zero or negative");
});

test("a held deposit has no processing fee, and a charged one has Stripe's cost plus 25%, rounded up to 5 cents", () => {
  for (const deposit of [5, 20, 63, 400]) assert.equal(depositProcessingFee(deposit, "authorization"), 0, `${deposit} held`);
  const table: [number, number][] = [[5, 0.6], [20, 1.15], [40, 1.9], [63, 2.75], [105, 4.35], [150, 6], [250, 9.75], [400, 15.35]];
  for (const [deposit, fee] of table) assert.equal(depositProcessingFee(deposit, "refundable_charge"), fee, `$${deposit} deposit`);
  assert.equal(depositProcessingFee(0, "refundable_charge"), 0);
  assert.equal(depositProcessingFee(-5, "refundable_charge"), 0);
});

test("the fee always covers what Stripe takes on the one payment (deposit + fee, one fixed fee), with the markup on top", () => {
  assert.equal(STRIPE_FEE_PERCENT, 0.029);
  assert.equal(STRIPE_FEE_FIXED, 0.3);
  assert.equal(DEPOSIT_FEE_MARKUP, 1.25);
  for (const deposit of [5, 12, 20, 33, 63, 105, 199, 400, 1000, 2000]) {
    const fee = depositProcessingFee(deposit, "refundable_charge");
    // The card is charged deposit + fee once, and Stripe keeps its fee on that whole payment when the deposit is refunded.
    const stripeCost = STRIPE_FEE_PERCENT * (deposit + fee) + STRIPE_FEE_FIXED;
    assert.ok(fee >= stripeCost, `$${deposit}: fee ${fee} covers Stripe's ${stripeCost.toFixed(2)}`);
    assert.ok(fee >= stripeCost * 1.24, `$${deposit}: about a 25% margin on cost`);
    assert.ok(fee <= stripeCost * 1.25 + 0.06, `$${deposit}: and no more than the markup plus the rounding`);
    assert.equal(Math.round(fee * 100) % 5, 0, `$${deposit}: a multiple of 5 cents`);
  }
});

test("the apps are given the rule and the rates, so what they show is what the server charges", () => {
  assert.deepEqual(pricingBandsPayload().borrowDeposit, { maxHeldDays: 4, stripePercent: 0.029, stripeFixed: 0.3, markup: 1.25, roundUpTo: 0.05 });
});

test("the consent message says why the deposit is charged and what the fee is, only when there is one", () => {
  const long = refundableConsentMessage(63, "borrow", { processingFee: 3.15, longBorrow: true });
  assert.match(long, /Borrows of 5 days or more use a refundable charge instead of a deposit hold/);
  assert.match(long, /trust deposit will be charged now and refunded after return/);
  assert.match(long, /same payment includes a processing fee of \$3\.15 that covers the card fees on the charge and refund/);
  assert.match(long, /only the trust deposit is refunded after return/);
  assert.ok(long.endsWith("The processing fee isn't refundable if you cancel."), "the consent ends with the cancel line");
  const noFee = refundableConsentMessage(63, "borrow", { processingFee: 0, longBorrow: false });
  assert.match(noFee, /deposit hold isn’t available for this borrow/);
  assert.doesNotMatch(noFee, /processing fee/, "a waived borrower has no fee to warn about");
  assert.equal(refundableConsentMessage(105, "rental"), "A deposit hold isn’t available for this rental. Your security deposit will be charged now and refunded after return. The processing fee isn't refundable if you cancel.");
});

test("a refundable charge refunds the deposit only: the fee in the same payment stays", () => {
  // $63 deposit + $2.75 fee charged once; the deposit is what comes back.
  assert.equal(refundableDepositCents({ amount: 6575, metadata: { depositAmount: "63", processingFee: "2.75" } }), 6300);
  assert.equal(refundableDepositCents({ amount: 6575, amount_received: 6575, metadata: { depositAmount: "63" } }), 6300);
  assert.equal(refundableDepositCents({ amount: 6300, metadata: { depositAmount: "63", processingFee: "0" } }), 6300, "a waived borrower: all deposit");
  assert.equal(refundableDepositCents({ amount: 4200, metadata: {} }), 4200, "a charge from before the fee: the whole amount");
  assert.equal(refundableDepositCents({ amount: 4200 }), 4200);
  assert.equal(refundableDepositCents({ amount: 5000, metadata: { depositAmount: "63" } }), 5000, "never more than was charged");
  assert.equal(refundableDepositCents({ amount: 6575, metadata: { depositAmount: "not a number" } }), 6575);
});

test("a refund names an amount only when the payment included a fee; otherwise the whole payment is refunded as it always was", () => {
  assert.equal(depositRefundAmount({ amount: 6575, metadata: { depositAmount: "63", processingFee: "2.75" } }), 6300);
  assert.equal(depositRefundAmount({ amount: 6300, metadata: { depositAmount: "63", processingFee: "0" } }), undefined, "no fee: refund it all");
  assert.equal(depositRefundAmount({ amount: 4200, metadata: {} }), undefined);
  assert.equal(depositRefundAmount({}), undefined, "a charge with no amount to compare");
  assert.equal(depositRefundAmount({ amount: 5000, metadata: { depositAmount: "63" } }), undefined, "never more than was charged");
});

// ── One processing fee for borrows and rentals ────────────────────────────────

test("processingFeeFor is the one fee: a borrow's charged deposit and a rental's rental + deposit use the same formula, and a hold has none", () => {
  for (const total of [5, 20, 63, 70, 168, 400]) {
    assert.equal(processingFeeFor(total), depositProcessingFee(total, "refundable_charge"), `$${total}`);
    assert.equal(depositProcessingFee(total, "authorization"), 0, `$${total} held`);
  }
  assert.equal(processingFeeFor(70), 3, "a $20 rental with a $50 deposit");
  assert.equal(processingFeeFor(163), 6.5, "a $63 rental with a $100 deposit");
  assert.equal(processingFeeFor(0), 0);
  assert.equal(processingFeeFor(-1), 0);
});

test("a rental's processing fee is on what is actually charged: the rental alone with the deposit held, rental + deposit when it is charged", () => {
  const item = { replacementValue: 400, category: "Electronics", securityDeposit: "50", dollarsPrice: "70" } as any;
  const day = (n: number) => new Date(Date.UTC(2030, 0, 1 + n)).toISOString();
  const pricing = computeAuthoritativeRentalPricing(item, day(0), day(1))!; // two days
  assert.equal(pricing.rentalAmount, 20);
  assert.equal(pricing.depositAmount, 50);
  assert.equal(pricing.processingFee, processingFeeFor(20), "held deposit: the fee is on the rental alone");
  assert.equal(pricing.processingFeeCharged, processingFeeFor(70), "charged deposit: the fee is on the rental plus the deposit");
  assert.ok(pricing.processingFee < pricing.processingFeeCharged);
  assert.notEqual(pricing.processingFee, 0.6, "not 3%");
});

test("a rental's refundable consent names the fee and says it is charged in the same payment as the rental; a borrow's is in the same payment as its deposit", () => {
  const rental = refundableConsentMessage(50, "rental", { processingFee: 3 });
  assert.match(rental, /Your rental payment and a processing fee of \$3 are charged in the same payment, which covers the card fees on the charge and refund; only the security deposit is refunded after return\./);
  assert.ok(rental.endsWith(PROCESSING_FEE_NOT_REFUNDABLE));
  assert.match(refundableConsentMessage(63, "borrow", { processingFee: 3.15, longBorrow: true }), /same payment includes a processing fee of \$3\.15/);
});

test("no separate rental fee rate is published, and the consent line is the same sentence everywhere", () => {
  assert.equal("processingFeeRate" in pricingBandsPayload(), false);
  assert.equal(PROCESSING_FEE_NOT_REFUNDABLE, "The processing fee isn't refundable if you cancel.");
  assert.ok(refundableConsentMessage(100, "rental").endsWith(PROCESSING_FEE_NOT_REFUNDABLE));
  assert.ok(refundableConsentMessage(100, "borrow", { processingFee: 4.35, longBorrow: true }).endsWith(PROCESSING_FEE_NOT_REFUNDABLE));
});

test("one payment, one Stripe fixed fee: a charged-deposit rental's fee covers the cost of ONE charge of rental + deposit + fee", () => {
  const rental = 90;
  const deposit = 50;
  const fee = processingFeeFor(rental + deposit);
  const total = rental + deposit + fee;
  const stripeCost = 0.029 * total + 0.3; // Stripe's cost of the single combined charge
  assert.ok(fee >= stripeCost, `the fee ${fee} covers Stripe's cost ${stripeCost.toFixed(2)} of the one payment`);
  // Two payments would pay the fixed $0.30 twice: the fee is sized for one, which is why a charged-deposit rental is a single payment.
  // The formula is Stripe's cost of ONE charge (one fixed $0.30), plus the 25% markup, rounded up to 5 cents.
  const oneCharge = ((0.029 * (rental + deposit)) + 0.3) / (1 - 0.029);
  assert.equal(fee, Math.round(Math.ceil((oneCharge * 1.25) / 0.05 - 1e-9) * 0.05 * 100) / 100, "sized for one fixed fee, which is why a charged-deposit rental is a single payment");
});

test("cancelRefundOfRefundableCharge: deposit + rental for a requester, the whole payment otherwise; a bare deposit payment or a fee-less one is refunded whole", async () => {
  const { cancelRefundOfRefundableCharge } = await import("./deposit-charge.js");
  assert.deepEqual(
    cancelRefundOfRefundableCharge({ amount: 14_460, metadata: { depositAmount: "50", rentalAmount: "90", rentalAmountCharged: "90", processingFee: "4.6" } }),
    { amount: 14_000, rentalCents: 9_000 },
  );
  assert.deepEqual(cancelRefundOfRefundableCharge({ amount: 5_460, metadata: { depositAmount: "50", processingFee: "4.6" } }), { amount: 5_000, rentalCents: 0 }, "a borrow: the deposit only");
  assert.deepEqual(cancelRefundOfRefundableCharge({ amount: 5_000, metadata: { depositAmount: "50", rentalAmount: "90", processingFee: "4.6" } }), { amount: undefined, rentalCents: 0 }, "a legacy bare deposit payment that only carried the rental forward");
  assert.deepEqual(cancelRefundOfRefundableCharge({ amount: 14_000, metadata: { depositAmount: "50", rentalAmountCharged: "90" } }), { amount: undefined, rentalCents: 90_00 }, "no fee in it: the whole payment");
});
