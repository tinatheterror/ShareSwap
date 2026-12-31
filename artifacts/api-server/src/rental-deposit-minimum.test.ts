import assert from "node:assert/strict";
import { test } from "node:test";
import {
  atLeastRentalDepositMinimum, defaultRentalDeposit, RENTAL_DEPOSIT_MINIMUM, RENTAL_DEPOSIT_MINIMUM_MESSAGE, rentalDepositSaveRejection,
} from "./deposit-bands";
import { computeAuthoritativeRentalPricing } from "./rental-pricing";

// A rental deposit can't be lower than a borrow's minimum ($5), even if the item is worth less. The suggested amount keeps its own $10 minimum.

const item = (securityDeposit: string | null, replacementValue = 100) =>
  ({ replacementValue, securityDeposit, dollarsPrice: "20", category: "Tools & Equipment" }) as Parameters<typeof computeAuthoritativeRentalPricing>[0];
const days = [new Date("2027-03-01T00:00:00Z"), new Date("2027-03-08T00:00:00Z")] as const;
const depositFor = (securityDeposit: string | null, value?: number) => computeAuthoritativeRentalPricing(item(securityDeposit, value), days[0], days[1])!.depositAmount;

test("the minimum is the borrow minimum, $5, with the message the screens show", () => {
  assert.equal(RENTAL_DEPOSIT_MINIMUM, 5);
  assert.equal(RENTAL_DEPOSIT_MINIMUM_MESSAGE, "Minimum deposit is $5");
});

test("saving a rentable listing with a typed deposit below $5, including $0, is refused; blank and $5 or more are fine", () => {
  for (const sent of ["0", "0.00", "1", "4", "4.99", 3, 0, "-2", "abc"]) {
    assert.equal(rentalDepositSaveRejection(sent, true), "Minimum deposit is $5", String(sent));
  }
  for (const sent of ["5", "5.00", "25", 5, 100]) assert.equal(rentalDepositSaveRejection(sent, true), null, String(sent));
  // Blank / not sent: the suggested amount is used, not refused.
  for (const sent of [undefined, null, "", "  "]) assert.equal(rentalDepositSaveRejection(sent, true), null);
  // A listing that is not rentable has no rental deposit to check.
  assert.equal(rentalDepositSaveRejection("0", false), null);
});

test("a rental is never charged less than $5: an older listing saved lower, $0, and an item worth less than $5", () => {
  assert.equal(depositFor("3.00"), 5, "saved at $3: new requests use $5");
  assert.equal(depositFor("1"), 5);
  assert.equal(depositFor("0"), defaultRentalDeposit(100), "$0 or blank still means the suggested amount");
  assert.equal(depositFor(null), defaultRentalDeposit(100));
  assert.equal(depositFor("4.99"), 5);
  assert.equal(depositFor("2", 3), 5, "an item worth $3 still has a $5 minimum deposit");
  assert.equal(depositFor("0", 3), 5, "the suggestion for an item worth $3 is lifted to the minimum too");
});

test("deposits of $5 or more are unchanged, and the suggested amount keeps its $10 minimum", () => {
  assert.equal(depositFor("5"), 5);
  assert.equal(depositFor("25.50"), 25.5);
  assert.equal(depositFor("500", 100), 100, "still never more than the item is worth");
  assert.equal(defaultRentalDeposit(10), 10, "the suggested amount: $10 minimum, capped at the item's value");
  assert.equal(defaultRentalDeposit(100), 30);
  assert.equal(atLeastRentalDepositMinimum(2), 5);
  assert.equal(atLeastRentalDepositMinimum(40), 40);
});
