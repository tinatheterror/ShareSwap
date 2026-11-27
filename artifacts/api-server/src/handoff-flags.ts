// The switches of the code-only handoff. A handoff is confirmed by the code alone (POST /api/requests/:id/verify-pin): the
// confirm-without-code routes answer 403, and there is no denial, problem report, handoff dispute, auto-confirm or one-sided
// confirmation. Both switches left here are ON unless explicitly off (off, false, 0 or no; a typo is on) and are read from the
// environment at the moment they are used, so an operator can change one without a code change.

/** An opt-out flag: on unless explicitly off. Unset, empty or unrecognised is on. */
export function envFlagNotOff(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase();
  return !(value === "off" || value === "false" || value === "0" || value === "no");
}

type Env = NodeJS.ProcessEnv;

/**
 * HANDOFF_ONE_CODE: the code stays the same for the whole request, and 5 wrong tries lock entry for 15 minutes (then the same
 * code works again). Off: the old rules (a new code each time the request is accepted, a permanent lock after 5 wrong tries).
 */
export const handoffOneCodeEnabled = (env: Env = process.env) => envFlagNotOff(env.HANDOFF_ONE_CODE);

/** HANDOFF_OWNER_WARNING: the owner is warned 24 hours before the handoff cutoff when the code has not been entered. */
export const handoffOwnerWarningEnabled = (env: Env = process.env) => envFlagNotOff(env.HANDOFF_OWNER_WARNING);

/** What the apps need to know to draw the handoff screens: the only switch they read is the one-code rule. */
export function handoffClientFlags(env: Env = process.env) {
  return { oneCode: handoffOneCodeEnabled(env) };
}

export const HANDOFF_CODE_MAX_TRIES = 5;
export const HANDOFF_CODE_LOCKOUT_MINUTES = 15;
