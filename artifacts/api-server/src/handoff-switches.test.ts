import assert from "node:assert/strict";
import { test } from "node:test";
import * as flags from "./handoff-flags.js";

// A handoff is confirmed by the code alone, so the one-sided extras (auto-confirm, the reminders for it, the deny wait, the
// post-auto-confirm dispute window, HANDOFF_FLAGGED) and the switches for the report-a-problem and confirm-without-code screens are
// gone. What is left are two behaviours that are ON unless explicitly off.

test("the code-only behaviours are on unless explicitly off", () => {
  const codeOnly = [
    [flags.handoffOneCodeEnabled, "HANDOFF_ONE_CODE"], [flags.handoffOwnerWarningEnabled, "HANDOFF_OWNER_WARNING"],
  ] as const;
  for (const [fn, name] of codeOnly) {
    assert.equal(fn({} as NodeJS.ProcessEnv), true, name);
    assert.equal(fn({ [name]: "typo" } as NodeJS.ProcessEnv), true, `${name}=typo stays on`);
    for (const raw of ["off", "false", "0", "no", " OFF "]) assert.equal(fn({ [name]: raw } as NodeJS.ProcessEnv), false, `${name}=${raw}`);
  }
});

test("the apps read one switch, the one-code rule", () => {
  assert.deepEqual(flags.handoffClientFlags({} as NodeJS.ProcessEnv), { oneCode: true });
  assert.deepEqual(flags.handoffClientFlags({ HANDOFF_ONE_CODE: "off" } as NodeJS.ProcessEnv), { oneCode: false });
});

test("the removed switches are no longer exported", () => {
  for (const name of [
    "handoffAutoConfirmEnabled", "handoff2HourReminderEnabled", "oneSidedDenyWaitEnabled", "autoConfirmDisputeWindowEnabled",
    "autoConfirmDisputeWindowHours", "handoffFlaggedEnabled", "handoffReportProblemEnabled", "handoffManualConfirmHidden",
  ]) assert.equal((flags as Record<string, unknown>)[name], undefined, name);
});
