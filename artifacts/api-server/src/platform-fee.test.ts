import assert from "node:assert/strict";
import { test } from "node:test";
import { PLATFORM_FEE_FREE_UNTIL, rentalPlatformFeeRate } from "./platform-fee.js";

test("no platform fee on rentals until June 1, 2027 (midnight Vancouver), for every renter", () => {
  for (const tier of ["free", "member", "pro", null, undefined]) {
    assert.equal(rentalPlatformFeeRate(tier, new Date("2026-12-04T12:00:00Z")), 0, `${tier}`);
    assert.equal(rentalPlatformFeeRate(tier, new Date("2027-05-31T23:59:59-07:00")), 0, `${tier} on May 31`);
  }
  assert.equal(PLATFORM_FEE_FREE_UNTIL.toISOString(), "2027-06-01T07:00:00.000Z");
});

test("from June 1, 2027 the platform fee is 5%, or 4% for a Pro renter, with no free first transactions", () => {
  const first = new Date("2027-06-01T00:00:00-07:00");
  assert.equal(rentalPlatformFeeRate("free", first), 0.05);
  assert.equal(rentalPlatformFeeRate("member", first), 0.05);
  assert.equal(rentalPlatformFeeRate(null, first), 0.05);
  assert.equal(rentalPlatformFeeRate("pro", first), 0.04);
  assert.equal(rentalPlatformFeeRate("pro", new Date("2028-01-01T00:00:00Z")), 0.04);
});
