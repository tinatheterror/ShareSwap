/**
 * Whether courier delivery (Uber Direct) can be used. It is not available at launch: the routes and code stay, but the courier endpoints answer
 * "coming soon" and no courier delivery arrangement can be made. Set this to true when courier launches (see docs/post-launch.md), together
 * with COURIER_AVAILABLE in the web and mobile apps' lib/courier.ts.
 */
export const COURIER_AVAILABLE = false;

export const COURIER_COMING_SOON_MESSAGE = "Courier delivery is coming soon.";

/** The answer to give when a request asks for courier delivery while it is not available, or null when it may go ahead. */
export function courierBlocked(available: boolean = COURIER_AVAILABLE): { status: 503; body: { error: string } } | null {
  return available ? null : { status: 503, body: { error: COURIER_COMING_SOON_MESSAGE } };
}
