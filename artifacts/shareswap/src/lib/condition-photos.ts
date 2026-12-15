// Pickup condition photos (server: condition-photos.ts): the optional "before" record kept as evidence for a later claim.
export const conditionPhotosUrl = (requestId: number) => `/api/requests/${requestId}/condition-photos`;
export const REPORT_PHOTOS_MAX = 5;

const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.75;

/** Shrinks a photo before upload: longest edge at most 1600px, re-encoded as JPEG. Falls back to the original if the browser cannot decode it. */
export async function compressImage(file: File): Promise<{ blob: Blob; name: string }> {
  const base = file.name.replace(/\.[^.]+$/, "") || "photo";
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    if (!blob) throw new Error("no blob");
    return blob.size < file.size || file.type !== "image/jpeg" ? { blob, name: `${base}.jpg` } : { blob: file, name: file.name };
  } catch {
    return { blob: file, name: file.name };
  }
}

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
