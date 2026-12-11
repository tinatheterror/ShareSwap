/**
 * Courier delivery (Uber Direct) is not available at launch. While this is false the apps do not show the courier button, the delivery page,
 * the courier FAQ and Help answers, the Courier Rider badge or the Pro courier benefit. The code and the wording stay in place behind this
 * flag: set it to true (here, in the mobile app's lib/courier.ts, and COURIER_AVAILABLE in the API's courier-availability.ts) when courier
 * launches. See docs/post-launch.md.
 */
export const COURIER_AVAILABLE = false;

/** What stands in for a courier option that is still to come. */
export const COURIER_COMING_SOON = "Courier delivery — Coming soon";
