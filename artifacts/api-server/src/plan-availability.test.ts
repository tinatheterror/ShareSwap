import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PRO_PLAN_AVAILABLE, proPlanBlocked, freePlanRentalFeeNote, PRO_UNAVAILABLE_MESSAGE } from "./plan-availability.js";
import { PLATFORM_FEE_FREE_UNTIL } from "./platform-fee.js";

test("Pro is hidden for launch", () => {
  assert.equal(PRO_PLAN_AVAILABLE, false);
});

test("a new Pro subscription is refused while Pro is hidden, Member is not", () => {
  assert.deepEqual(proPlanBlocked("pro"), { status: 400, body: { message: PRO_UNAVAILABLE_MESSAGE } });
  assert.equal(proPlanBlocked("member"), null);
  assert.equal(proPlanBlocked(undefined), null);
});

test("Pro can be started again once it is switched back on", () => {
  assert.equal(proPlanBlocked("pro", true), null);
});

test("the Free card says there are no rental fees until June 2027, from the fee date itself", () => {
  assert.equal(freePlanRentalFeeNote(new Date("2026-12-11T12:00:00Z")), "No rental fees until June 2027");
  assert.equal(freePlanRentalFeeNote(new Date(PLATFORM_FEE_FREE_UNTIL.getTime() - 1)), "No rental fees until June 2027");
});

test("from June 1, 2027 the Free card states the real rate with no edit", () => {
  assert.equal(freePlanRentalFeeNote(PLATFORM_FEE_FREE_UNTIL), "5% service fee on rentals");
  assert.equal(freePlanRentalFeeNote(new Date("2028-03-01T00:00:00Z")), "5% service fee on rentals");
});

test("checkout, preview and subscribe all check the hidden plan, and status reports the card line", () => {
  const src = readFileSync(fileURLToPath(new URL("./routes/routes.ts", import.meta.url)), "utf8");
  for (const route of ['"/api/subscription/checkout"', '"/api/subscription/preview"', '"/api/subscription/subscribe"']) {
    const start = src.indexOf(`app.${route.includes("preview") ? "get" : "post"}(${route}`);
    assert.ok(start > 0, route);
    const body = src.slice(start, start + 700);
    assert.match(body, /proPlanBlocked\(/, `${route} must refuse a new Pro subscription`);
  }
  assert.match(src, /rentalFeeNote: freePlanRentalFeeNote\(\)/);
  assert.match(src, /proAvailable: PRO_PLAN_AVAILABLE/);
});
