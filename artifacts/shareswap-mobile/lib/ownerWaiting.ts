/** The renter's first name for the owner's banner: the first word of their display name (or username). Null until the name is known. */
export function renterFirstName(displayName: string | null | undefined, username?: string | null): string | null {
  const first = (displayName || username || "").trim().split(/\s+/)[0];
  return first || null;
}

/** What an owner sees on an accepted rental the renter has not paid for yet. A borrow keeps its own "pay their deposit" text. */
export function ownerWaitingForRenterToPay(firstName: string | null): string {
  return firstName ? `Waiting for ${firstName} to pay.` : "Waiting for the renter to pay.";
}
