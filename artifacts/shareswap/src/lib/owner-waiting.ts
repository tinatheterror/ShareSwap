import { formatDisplayName } from "@/lib/utils";

/** The renter's first name for the owner's banner: the first word of their display name (or username), tidied the way the chat card shows it. */
export function renterFirstName(displayName: string | null | undefined, username?: string | null): string | null {
  const raw = displayName || username;
  if (!raw) return null;
  return formatDisplayName(raw).split(" ")[0] || null;
}

/** What an owner sees on an accepted rental the renter has not paid for yet. */
export function ownerWaitingForRenterToPay(firstName: string | null): string {
  return firstName ? `Waiting for ${firstName} to pay.` : "Waiting for the renter to pay.";
}
