// An action the server refused because the member's email is not verified yet (403 EMAIL_NOT_VERIFIED). One friendly sheet explains it
// and offers to send the link again. The error is marked handled, and an Alert showing the same words in the next few seconds is
// dropped (see alertFilter.ts), so the screen that made the request does not also pop its own alert on top of the sheet.

export const EMAIL_NOT_VERIFIED_CODE = "EMAIL_NOT_VERIFIED";
export const EMAIL_NOT_VERIFIED_TITLE = "Verify your email";
export const EMAIL_NOT_VERIFIED_TEXT = "Verify your email to do this. Check your inbox for the link.";

const HANDLED_WINDOW_MS = 5000;
const listeners = new Set<() => void>();
let handled: { message: string; at: number } | null = null;

/** The sheet opens when this fires. */
export function onEmailNotVerified(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called once for each refused request, with the message the request's error carries. */
export function handleEmailNotVerified(message: string, now: number = Date.now()) {
  handled = { message, at: now };
  listeners.forEach((listener) => listener());
}

/** True when this text is the message of an error the sheet just handled. */
export function wasJustHandled(text: unknown, now: number = Date.now()): boolean {
  if (!handled || typeof text !== "string" || !handled.message) return false;
  return now - handled.at < HANDLED_WINDOW_MS && text.includes(handled.message);
}

export function resetEmailNotVerifiedForTests() {
  handled = null;
  listeners.clear();
}
