import assert from "node:assert/strict";
import test from "node:test";
import { borrowDepositMode, MAX_HELD_BORROW_DAYS, pricingBandsPayload, rentalDepositMode } from "./deposit-bands.js";
import { OVERDUE_POLICY, claimAllowedAtStage } from "./overdue-policy.js";
import { claimOpenedPushCopy } from "./claim-response-reminders.js";
import { depositNotYetOpen, depositOpenCopy, depositOpensAt, formatDepositOpensDay, holdDepositOpensAt, isHoldBorrow } from "./deposit-timing.js";
import { refundableConsentMessage, CHARGE_CONFIRM_LINE } from "./deposit-copy.js";

// A DST zone is pinned: the platform zone's rules differ between tz database versions (see request-dates tests).
const LA = "America/Los_Angeles";
const day = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);

test("holds are for borrows of 1 to 3 days; 4 days or more is a refundable charge; every rental is a charge", () => {
  assert.equal(MAX_HELD_BORROW_DAYS, 3);
  assert.deepEqual([1, 2, 3, 4, 5, 10].map(borrowDepositMode), ["authorization", "authorization", "authorization", "refundable_charge", "refundable_charge", "refundable_charge"]);
  assert.equal(rentalDepositMode(), "refundable_charge");
  assert.equal(pricingBandsPayload().borrowDeposit.maxHeldDays, 3, "the apps read the threshold from here");
});

test("a rental's consent line stands alone, and a borrow whose hold could not be placed says so first", () => {
  assert.equal(refundableConsentMessage(50, "rental"), CHARGE_CONFIRM_LINE);
  assert.equal(refundableConsentMessage(50, "borrow", { longBorrow: true }), CHARGE_CONFIRM_LINE);
  assert.match(refundableConsentMessage(50, "borrow"), /^A deposit hold isn’t available for this borrow\. /);
});

test("which requests are hold borrows", () => {
  const base = { requestType: "BORROW", depositMethod: "in_app" };
  const span = (a: string, b: string) => ({ startDate: day(a), endDate: day(b) });
  assert.equal(isHoldBorrow({ ...base, ...span("2026-12-08", "2026-12-08") }), true, "1 day");
  assert.equal(isHoldBorrow({ ...base, ...span("2026-12-08", "2026-12-10") }), true, "3 days");
  assert.equal(isHoldBorrow({ ...base, ...span("2026-12-08", "2026-12-11") }), false, "4 days is charged");
  assert.equal(isHoldBorrow({ ...base, requestType: "RENT", ...span("2026-12-08", "2026-12-09") }), false, "a rental is never held");
  assert.equal(isHoldBorrow({ ...base, depositMethod: "in_person", ...span("2026-12-08", "2026-12-09") }), false);
  assert.equal(isHoldBorrow({ ...base, depositMode: "refundable_charge", ...span("2026-12-08", "2026-12-09") }), false, "a hold that fell back to a charge");
  assert.equal(isHoldBorrow({ ...base, depositMode: "authorization", ...span("2026-12-08", "2026-12-20") }), true, "an authorization already chosen stays one");
  assert.equal(isHoldBorrow({ ...base }), false, "no dates");
});

test("the Pay deposit button opens at 12:00 AM the day before the start", () => {
  // A start on Dec 8 opens at the start of Dec 7 (8:00 UTC in Los Angeles in December).
  assert.equal(depositOpensAt(day("2026-12-08"), LA)!.toISOString(), "2026-12-07T08:00:00.000Z");
  // Across the DST change (Mar 8, 2026): a start on Mar 9 opens at the start of Mar 8, which is 8:00 UTC, one day before the clocks move at 2 AM.
  assert.equal(depositOpensAt(day("2026-03-09"), LA)!.toISOString(), "2026-03-08T08:00:00.000Z");
  // A start on Mar 10 opens at the start of Mar 9, after the move: 7:00 UTC.
  assert.equal(depositOpensAt(day("2026-03-10"), LA)!.toISOString(), "2026-03-09T07:00:00.000Z");
  assert.equal(depositOpensAt(null), null);
  assert.equal(formatDepositOpensDay(new Date("2026-12-07T08:00:00.000Z"), LA), "Dec 7");
});

test("only a hold borrow has an opening time, and it is shut until then", () => {
  const hold = { requestType: "BORROW", depositMethod: "in_app", startDate: day("2999-12-08"), endDate: day("2999-12-09") };
  assert.ok(holdDepositOpensAt(hold));
  assert.equal(depositNotYetOpen(hold, new Date("2999-12-06T12:00:00.000Z")), true);
  assert.equal(depositNotYetOpen(hold, new Date("2999-12-10T12:00:00.000Z")), false);
  const charged = { ...hold, endDate: day("2999-12-12") };
  assert.equal(holdDepositOpensAt(charged), null);
  assert.equal(depositNotYetOpen(charged, new Date("2999-12-01T00:00:00.000Z")), false, "a charged deposit can be paid at once");
  assert.equal(depositNotYetOpen({ ...hold, requestType: "RENT" }, new Date("2999-12-01T00:00:00.000Z")), false);
});

test("the opening notification says exactly what was asked", () => {
  const copy = depositOpenCopy("Cordless Drill");
  assert.equal(copy.message, "You can now pay the deposit for Cordless Drill.");
  assert.equal(copy.type, "deposit_open");
});

test("a borrower has 48 hours to respond to a claim", () => {
  assert.equal(OVERDUE_POLICY.borrowerResponseHours, 48);
  assert.match(claimOpenedPushCopy("Drill").message, /You have 48 hours to respond/);
});

test("a claim on a hold can be opened from RETURN_DUE; on anything else it waits for 24 hours overdue", () => {
  assert.equal(claimAllowedAtStage("non_return", "RETURN_DUE", { hold: true }), true);
  assert.equal(claimAllowedAtStage("lost", "RETURN_DUE", { hold: true }), true);
  assert.equal(claimAllowedAtStage("non_return", "RETURN_DUE"), false);
  assert.equal(claimAllowedAtStage("non_return", "RETURN_DUE", { hold: false }), false);
  assert.equal(claimAllowedAtStage("non_return", "ACTIVE", { hold: true }), false, "not before the deadline");
  assert.equal(claimAllowedAtStage("non_return", "OVERDUE_GRACE"), true);
  assert.equal(claimAllowedAtStage("damage", "RETURNED_PENDING_REVIEW"), true);
});
