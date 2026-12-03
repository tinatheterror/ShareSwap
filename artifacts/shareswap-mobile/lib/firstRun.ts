// The order a new member meets things in, kept in one place so the screens cannot drift apart:
//
//   1. the Terms and age check (already done by sign-up itself),
//   2. the required location step, straight after Create Account,
//   3. the first-run tour,
//   4. the ID verification nudge, and only once the email is verified (the "Verify your email" banner stays up the whole time
//      but never blocks 2 or 3, and the nudge is never on screen together with it).
//
// The tour has its own rule (OnboardingContext: eligible once 1 and 2 are done). The nudge has this one.

import { needsLocationSetup } from "@/lib/location";
import { needsEmailVerification } from "@/lib/verificationCapabilities";

type FirstRunUser = {
  termsAcceptanceRequired?: boolean;
  ageConfirmationRequired?: boolean;
  hasCompletedLocationSetup?: boolean;
  defaultLatitude?: string | null;
} | null | undefined;

/**
 * Whether the ID verification nudge may be on screen. `tourActive` is the first-run tour being shown right now: it is false both
 * before the tour starts (location still to do) and after it ends, so the location step has to be checked here as well.
 */
export function verificationNudgeReady(user: FirstRunUser, tourActive: boolean): boolean {
  if (!user) return false;
  if (user.termsAcceptanceRequired === true || user.ageConfirmationRequired === true) return false;
  if (needsLocationSetup(user)) return false;
  if (tourActive) return false;
  if (needsEmailVerification(user)) return false;
  return true;
}
