import assert from "node:assert/strict";
import test from "node:test";
import {
  HOLD_CLAIM_BUFFER_HOURS, formatClaimDeadline, holdClaimDeadline, holdClaimDeadlinePassedMessage, holdClaimState, ownerEscalationMessage, ownerStageMessage,
} from "./hold-claim-deadline.js";

const HOUR = 3_600_000;
const captureBefore = new Date("2026-12-14T20:30:00.000Z");
const deadline = new Date(captureBefore.getTime() - 24 * HOUR);
const hold = { depositMode: "authorization", depositStatus: "authorized", depositAuthorizationExpiresAt: captureBefore, trustDepositAmount: "50.00" };
const by = formatClaimDeadline(deadline);

test("the claim deadline is 24 hours before the hold's capture_before, and only holds have one", () => {
  assert.equal(HOLD_CLAIM_BUFFER_HOURS, 24);
  assert.equal(holdClaimDeadline(hold)!.toISOString(), deadline.toISOString());
  assert.equal(holdClaimDeadline({ ...hold, depositMode: "refundable_charge" }), null);
  assert.equal(holdClaimDeadline({ ...hold, depositAuthorizationExpiresAt: null }), null);
});

test("the state of a hold, as the owner's messages see it", () => {
  const before = new Date(deadline.getTime() - HOUR);
  const after = new Date(deadline.getTime() + HOUR);
  assert.deepEqual(holdClaimState(hold, before, false), { kind: "claimable", deadline });
  assert.deepEqual(holdClaimState({ ...hold, depositStatus: "held" }, before, false), { kind: "claimable", deadline });
  assert.deepEqual(holdClaimState(hold, after, false), { kind: "deadline_passed", deadline });
  assert.deepEqual(holdClaimState(hold, before, true), { kind: "none" }, "a claim is already open");
  assert.deepEqual(holdClaimState({ ...hold, depositStatus: "released" }, before, false), { kind: "released" });
  assert.deepEqual(holdClaimState({ ...hold, depositStatus: "EXPIRED_UNSECURED" }, before, false), { kind: "released" });
  assert.deepEqual(holdClaimState({ ...hold, depositStatus: "released" }, before, true), { kind: "released" }, "released whether or not a claim is open");
  assert.deepEqual(holdClaimState({ ...hold, depositStatus: "captured" }, before, false), { kind: "none" }, "already charged");
  assert.deepEqual(holdClaimState({ ...hold, depositMode: "refundable_charge" }, before, false), { kind: "none" }, "a charged deposit keeps its wording");
});

const claimable = { kind: "claimable", deadline } as const;
const released = { kind: "released" } as const;
const passed = { kind: "deadline_passed", deadline } as const;
const none = { kind: "none" } as const;

test("overdue grace (24 hours late) on a hold: the claim deadline and the deposit it covers", () => {
  assert.equal(
    ownerStageMessage("OVERDUE_GRACE", "Drill", `"Drill" has not yet been returned. You may now open a non-return claim.`, claimable, "50.00"),
    `"Drill" hasn't been returned. Open a claim by ${by} to be covered by the $50 deposit. After that, the deposit is released and you won't be covered.`,
  );
});

test("later stages on an active hold with no claim open add the deadline", () => {
  assert.equal(ownerStageMessage("OVERDUE", "Drill", `"Drill" remains overdue.`, claimable, 50), `"Drill" remains overdue. Open a claim by ${by} to be covered.`);
  assert.equal(
    ownerStageMessage("SERIOUSLY_OVERDUE", "Drill", `"Drill" is significantly overdue; you may report an issue.`, claimable, 50),
    `"Drill" is significantly overdue; you may report an issue. Open a claim by ${by} to be covered.`,
  );
  // The existing sentence that invites a claim is replaced, not repeated.
  assert.equal(
    ownerStageMessage("NON_RETURN_REVIEW", "Drill", `"Drill" has not been returned. You can open a claim to be compensated.`, claimable, 50),
    `"Drill" has not been returned. Open a claim by ${by} to be covered.`,
  );
  assert.equal(ownerStageMessage("RETURN_DUE", "Drill", `"Drill" is due for return.`, claimable, 50), `"Drill" is due for return. Open a claim by ${by} to be covered.`);
});

test("once the hold is released the invitation to open a claim goes and the owner is told the deposit has been released", () => {
  assert.equal(ownerStageMessage("OVERDUE", "Drill", `"Drill" remains overdue.`, released, 50), `"Drill" remains overdue. The deposit has been released.`);
  assert.equal(
    ownerStageMessage("NON_RETURN_REVIEW", "Drill", `"Drill" has not been returned. You can open a claim to be compensated.`, released, 50),
    `"Drill" has not been returned. The deposit has been released.`,
  );
  assert.equal(
    ownerStageMessage("OVERDUE_GRACE", "Drill", `"Drill" has not yet been returned. You may now open a non-return claim.`, released, 50),
    `"Drill" has not yet been returned. The deposit has been released.`,
  );
  const sentences = ["NON_RETURN_REVIEW", "OVERDUE_GRACE"].map((s) => ownerStageMessage(s, "Drill", "x", released, 50));
  for (const text of sentences) assert.doesNotMatch(text, /open a (non-return )?claim/i);
});

test("after the deadline but before the hold lapses the owner is told the deadline has passed", () => {
  assert.equal(ownerStageMessage("OVERDUE", "Drill", `"Drill" remains overdue.`, passed, 50), `"Drill" remains overdue. The deadline to open a claim has passed.`);
});

test("a charged deposit, an open claim or an unknown stage keeps the current wording", () => {
  const current = `"Drill" has not yet been returned. You may now open a non-return claim.`;
  assert.equal(ownerStageMessage("OVERDUE_GRACE", "Drill", current, none, 50), current);
  assert.equal(ownerStageMessage("ACTIVE", "Drill", "as is", claimable, 50), "as is");
});

test("the daily escalation keeps its sentence and adds the hold's claim state", () => {
  const text = `"Drill" is 8 days overdue with Sam. Please arrange its return.`;
  assert.equal(ownerEscalationMessage(text, claimable), `${text} Open a claim by ${by} to be covered.`);
  assert.equal(ownerEscalationMessage(text, released), `${text} The deposit has been released.`);
  assert.equal(ownerEscalationMessage(text, passed), `${text} The deadline to open a claim has passed.`);
  assert.equal(ownerEscalationMessage(text, none), text);
});

test("the refusal message names the deadline", () => {
  assert.match(holdClaimDeadlinePassedMessage(deadline), new RegExp(`passed on ${by.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});
