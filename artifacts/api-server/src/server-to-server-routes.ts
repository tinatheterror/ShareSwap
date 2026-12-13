/**
 * Routes called by another server (Stripe, Apple), not by a browser. They have no session, cookies, CSRF token or
 * Origin, so the browser-only checks (CSRF, the per-IP rate limit) must not apply to them; each authenticates
 * itself instead (the Stripe webhook verifies its signature over the raw body; the RevenueCat one checks a shared secret header).
 *
 * Scheduled jobs are not here: they run as a separate process (scripts/run-scheduled-jobs.ts), not over HTTP.
 */
export const SUBSCRIPTION_WEBHOOK_PATH = "/api/stripe/subscription-webhook";
/** Apple posts its Sign in with Apple notifications here (signed; see apple-notifications.ts). */
export const APPLE_NOTIFICATIONS_PATH = "/api/auth/apple/notifications";

/** Stripe posts dispute (chargeback) events here (signed; see dispute-webhook.ts). */
export const DISPUTE_WEBHOOK_PATH = "/api/stripe/dispute-webhook";

/** RevenueCat posts store (Apple and Google) subscription events here; it authenticates with a shared Authorization header (revenuecat.ts). */
export const REVENUECAT_WEBHOOK_PATH = "/api/revenuecat/webhook";

const SERVER_TO_SERVER_PATHS: ReadonlySet<string> = new Set([REVENUECAT_WEBHOOK_PATH, SUBSCRIPTION_WEBHOOK_PATH, DISPUTE_WEBHOOK_PATH, APPLE_NOTIFICATIONS_PATH]);

/** True for a request path (query string ignored) that only another server calls. */
export function isServerToServerPath(path: string | undefined): boolean {
  if (!path) return false;
  const bare = path.split("?", 1)[0];
  return SERVER_TO_SERVER_PATHS.has(bare.length > 1 ? bare.replace(/\/+$/, "") : bare);
}
