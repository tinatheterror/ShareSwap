/** "Dec 15, 1:23 PM": the date and time a condition photo was added, or null when unknown. */
export function formatPhotoTime(iso: string | Date | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The heading over the other person's view-only photos: Owner's, Renter's (a rental) or Borrower's. */
export function otherPhotosHeading(by: "owner" | "requester", requestType: string | null | undefined): string {
  if (by === "owner") return "Owner's photos";
  return requestType === "RENT" ? "Renter's photos" : "Borrower's photos";
}
