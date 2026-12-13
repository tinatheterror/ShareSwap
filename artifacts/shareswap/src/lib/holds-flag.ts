/**
 * THE switch for deposit holds, the same as HOLDS_ENABLED in the API (deposit-bands.ts) and the mobile app (lib/holdsFlag.ts); change all three
 * together. Off for launch: every in-app trust deposit is a refundable charge with a non-refundable processing fee, so no hold wording shows.
 * Turn it on when holds come back (docs/post-launch.md, "Deposit holds").
 */
export const HOLDS_ENABLED = false;
export const holdsEnabled = () => HOLDS_ENABLED;
