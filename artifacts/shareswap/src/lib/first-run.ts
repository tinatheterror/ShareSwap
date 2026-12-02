// The order a new member meets things in (the same as the mobile app, see shareswap-mobile/lib/firstRun.ts):
//   1. the required location step, straight after Create Account,
//   2. the first-run tour,
//   3. the ID verification nudge, and only once the email is verified. The "Verify your email" banner stays up the whole time
//      but never blocks 1 or 2, and the nudge is never on screen together with it.

import { needsEmailVerification } from "@/lib/verification-capabilities";

type FirstRunUser = { hasCompletedLocationSetup?: boolean | null; defaultLatitude?: string | null } | null | undefined;

export function locationSetupDone(user: FirstRunUser): boolean {
  return !!user && !!user.hasCompletedLocationSetup && user.defaultLatitude != null;
}

/** Whether the ID verification nudge may be on screen. `tourDone`: the tour was finished or skipped (on the account, in this
 * browser's old mark, or just now). */
export function verificationNudgeReady(user: FirstRunUser, tourDone: boolean): boolean {
  if (!user) return false;
  if (!locationSetupDone(user)) return false;
  if (!tourDone) return false;
  if (needsEmailVerification(user as object)) return false;
  return true;
}
