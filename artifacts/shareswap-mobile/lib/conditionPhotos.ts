import { apiRequest } from "@/lib/api";

// Pickup condition photos (server: condition-photos.ts): the optional "before" record kept as evidence for a later claim.
export const REPORT_PHOTOS_MAX = 5;

export const conditionPhotosKey = (requestId: number) => [`/api/requests/${requestId}/condition-photos`] as const;

/** Uploads one local image as multipart "photo" and answers what the server calls it. */
export async function uploadLocalPhoto(path: string, uri: string): Promise<{ id: string | number; url: string }> {
  const lower = uri.toLowerCase();
  const type = lower.endsWith(".png") ? "image/png" : lower.endsWith(".webp") ? "image/webp" : "image/jpeg";
  const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
  const form = new FormData();
  form.append("photo", { uri, type, name: `photo-${Date.now()}.${ext}` } as any);
  const res = await apiRequest("POST", path, form);
  return res.json();
}
