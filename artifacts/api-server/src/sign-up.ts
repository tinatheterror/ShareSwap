// The rules for creating an email account that the web and mobile forms repeat, kept in one place so the server is the authority.

import { isEmailShaped } from "./public-identity";

export const MIN_PASSWORD_LENGTH = 8;
export const EMAIL_ALREADY_REGISTERED_MESSAGE = "An account with this email already exists. Sign in instead.";
export const MAX_NAME_PART_LENGTH = 50;

export type SignUpNameCheck =
  | { ok: true; firstName: string; lastName: string; fullName: string; displayName: string }
  | { ok: false; code: "FIRST_NAME_REQUIRED" | "LAST_NAME_REQUIRED" | "NAME_INVALID"; message: string };

const tidy = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

/**
 * First and last name are both required. They are stored together as the full name; what other members see is the first name and the
 * initial of the last ("Tina L."), the same shape Google names get.
 */
export function checkSignUpName(rawFirst: unknown, rawLast: unknown): SignUpNameCheck {
  const firstName = tidy(rawFirst);
  const lastName = tidy(rawLast);
  if (!firstName) return { ok: false, code: "FIRST_NAME_REQUIRED", message: "Please enter your first name." };
  if (!lastName) return { ok: false, code: "LAST_NAME_REQUIRED", message: "Please enter your last name." };
  if (firstName.length > MAX_NAME_PART_LENGTH || lastName.length > MAX_NAME_PART_LENGTH) {
    return { ok: false, code: "NAME_INVALID", message: `A name can be at most ${MAX_NAME_PART_LENGTH} characters.` };
  }
  if (isEmailShaped(firstName) || isEmailShaped(lastName)) {
    return { ok: false, code: "NAME_INVALID", message: "A name can't be an email address." };
  }
  const initial = Array.from(lastName)[0].toLocaleUpperCase();
  return { ok: true, firstName, lastName, fullName: `${firstName} ${lastName}`, displayName: `${firstName} ${initial}.` };
}
