import assert from "node:assert/strict";
import { test } from "node:test";
import { connectPendingVerification, connectRequirementsDue } from "./connect-status.js";

test("Stripe requirements: only currently or past due items count", () => {
  assert.equal(connectRequirementsDue({ requirements: { currently_due: ["individual.dob.day"], past_due: [] } }), true);
  assert.equal(connectRequirementsDue({ requirements: { currently_due: [], past_due: ["external_account"] } }), true);
  assert.equal(connectRequirementsDue({ requirements: { currently_due: [], past_due: [], eventually_due: ["x"] } as any }), false);
  assert.equal(connectRequirementsDue({ requirements: null }), false);
  assert.equal(connectRequirementsDue({}), false);
});

test("Stripe pending verification: true only when something is in review", () => {
  assert.equal(connectPendingVerification({ requirements: { pending_verification: ["individual.verification.document"] } }), true);
  assert.equal(connectPendingVerification({ requirements: { pending_verification: [] } }), false);
  assert.equal(connectPendingVerification({ requirements: null }), false);
  assert.equal(connectPendingVerification({}), false);
});
