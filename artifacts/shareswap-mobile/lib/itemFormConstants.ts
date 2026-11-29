// What the list-an-item form and the edit-item form share: the choices, the mappers, the photo helpers and the valuation types.
import { Feather } from "@expo/vector-icons";
import { Platform } from "react-native";
import type * as ImagePicker from "expo-image-picker";
import { formatMoney } from "@/lib/money";

// ── Image upload helpers ──────────────────────────────────────────────────────
export const ALLOWED_MIME = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;

export function getImageMimeType(asset: import("expo-image-picker").ImagePickerAsset): string {
  // Prefer the mimeType Expo reports (most reliable)
  const reported = asset.mimeType?.toLowerCase();
  if (reported && ALLOWED_MIME.includes(reported as any)) return reported;
  // HEIC/HEIF from iPhone — server doesn't accept them; tell multer it's JPEG
  // (Expo already decoded the pixel data; we're just labelling the upload)
  if (reported === "image/heic" || reported === "image/heif") return "image/jpeg";

  // Fall back to URI extension — strip query params and lowercase first
  const cleanUri = asset.uri.split("?")[0];
  const ext = (cleanUri.split(".").pop() ?? "jpg").toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png")  return "image/png";
  if (ext === "gif")  return "image/gif";
  if (ext === "webp") return "image/webp";
  return "image/jpeg"; // safe default
}

export function getImageFilename(asset: import("expo-image-picker").ImagePickerAsset, index: number, prefix = "photo"): string {
  const mime = getImageMimeType(asset);
  const ext = mime.split("/")[1] === "jpeg" ? "jpg" : mime.split("/")[1];
  return `${prefix}-${index}.${ext}`;
}

export const ITEM_TYPES = [
  "Baby & Kids",
  "Clothing & Accessories",
  "Electronics",
  "Hobbies & Collectibles",
  "Home & Kitchen",
  "Tools & Equipment",
] as const;

export const CONDITIONS = ["New / Like New", "Good", "Fair", "Well Loved"] as const;

export const ORIGINAL_VALUES = [
  "Under $50",
  "$50–$199",
  "$200–$499",
  "$500+",
] as const;

export type ShareMode = "isLendable" | "isSwappable" | "isRentable" | "isGift";

// Same wording and order as the web form's "Neighbours can" buttons.
export const SHARE_MODES: { key: ShareMode; label: string; icon: keyof typeof Feather.glyphMap }[] = [
  { key: "isLendable", label: "Borrow It", icon: "heart" },
  { key: "isRentable", label: "Rent It", icon: "dollar-sign" },
  { key: "isSwappable", label: "Swap It", icon: "repeat" },
  { key: "isGift", label: "Have It", icon: "gift" },
];

export const WEB_GREEN = "#0DCEA1";

export type AvailabilityOption = "indefinitely" | "1month" | "3months" | "6months" | "1year" | "custom";
export const AVAILABILITY_OPTIONS: { key: Exclude<AvailabilityOption, "custom" | "indefinitely">; label: string; months: number }[] = [
  { key: "1month", label: "1 month", months: 1 },
  { key: "3months", label: "3 months", months: 3 },
  { key: "6months", label: "6 months", months: 6 },
  { key: "1year", label: "1 year", months: 12 },
];

export const FUZZY_CONDITIONS: Record<string, (typeof CONDITIONS)[number]> = {
  new: "New / Like New",
  "like new": "New / Like New",
  "new/like new": "New / Like New",
  "new / like new": "New / Like New",
  excellent: "New / Like New",
  good: "Good",
  "very good": "Good",
  fair: "Fair",
  okay: "Fair",
  used: "Fair",
  "well loved": "Well Loved",
  poor: "Well Loved",
  worn: "Well Loved",
};

export function mapOriginalPrice(priceStr: string): string {
  const price = parseFloat(String(priceStr).replace(/[^0-9.]/g, ""));
  if (isNaN(price)) return "";
  if (price < 50) return "Under $50";
  if (price < 200) return "$50–$199";
  if (price < 500) return "$200–$499";
  return "$500+";
}

export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// AI category strings -> our ITEM_TYPES chips
export const CATEGORY_MAP: Record<string, (typeof ITEM_TYPES)[number]> = {
  Electronics: "Electronics",
  Tools: "Tools & Equipment",
  Sports: "Hobbies & Collectibles",
  "Home & Garden": "Home & Kitchen",
  "Books & Media": "Hobbies & Collectibles",
  Clothing: "Clothing & Accessories",
  "Toys & Games": "Baby & Kids",
  Kitchen: "Home & Kitchen",
  Outdoor: "Hobbies & Collectibles",
};

// ShareScan's condition word -> our CONDITIONS chips (anything else is Good)
export function mapCondition(word: string | null | undefined): (typeof CONDITIONS)[number] {
  const found = (CONDITIONS as readonly string[]).includes(word ?? "") ? (word as (typeof CONDITIONS)[number]) : FUZZY_CONDITIONS[String(word ?? "").trim().toLowerCase()];
  return found ?? "Good";
}

// AI suggestedValueRange -> our ORIGINAL_VALUES chips
export const VALUE_RANGE_MAP: Record<string, (typeof ORIGINAL_VALUES)[number]> = {
  "Under $50": "Under $50",
  "$50–$150": "$50–$199",
  "$150–$300": "$200–$499",
  "$300–$1,000": "$500+",
  "$1,000–$5,000": "$500+",
  "$5,000+": "$500+",
};

export interface ShareScanAnalysis {
  name: string;
  description: string;
  category: string;
  condition: string;
  suggestedValueRange: string | null;
}

export function autoDetectCategory(name: string): (typeof ITEM_TYPES)[number] | "" {
  const n = name.toLowerCase();
  if (/baby|stroller|crib|diaper|toddler|kid|child|toy|pram|highchair|nursery|onesie|nappy/i.test(n))
    return "Baby & Kids";
  if (/clothing|dress|shirt|pants|jacket|coat|shoes|boots|hat|scarf|bag|purse|jewelry|watch|jeans|sneaker|hoodie|leggings|swimsuit/i.test(n))
    return "Clothing & Accessories";
  if (/phone|tablet|laptop|computer|camera|tv|speaker|headphone|console|monitor|drone|smartwatch|earbuds|router|printer/i.test(n))
    return "Electronics";
  if (/camping|tent|bike|bicycle|golf|guitar|fishing|kayak|ski|snowboard|yoga|dumbbell|board game|puzzle|lego|instrument/i.test(n))
    return "Hobbies & Collectibles";
  if (/kitchen|blender|mixer|pot|pan|vacuum|oven|microwave|fridge|coffee|couch|sofa|mattress|bed|lamp|furniture|curtain|rug/i.test(n))
    return "Home & Kitchen";
  if (/drill|saw|hammer|wrench|mower|lawn|garden|ladder|pressure washer|generator|chainsaw|sander|shovel|rake|hose/i.test(n))
    return "Tools & Equipment";
  return "";
}

export const TIER_SUBTITLES: Record<number, string> = {
  1: "Budget Friendly",
  2: "Everyday Household Item",
  3: "Premium Item",
  4: "High Value Item",
};

/**
 * The item's replacement value for a listing that includes borrow or rent, as the server worked it out: the AI's current market value, or
 * the fallback when the AI was not sure enough. It is the maximum charge if the item is not returned, it sets the deposits and the rental
 * prefills, and the owner cannot change it. Never worked out in the app.
 */
export type ValuationPreview = {
  valuationToken: string;
  currency: string;
  valuationSource: "ai" | "fallback";
  replacementValue: number;
  maxCharge: number;
  borrowDepositBase: number;
  rentalDeposit: number;
  rentalWeeklyRate: number;
  borrowRentCap: number;
  borrowRentBlocked: boolean;
  borrowRentMessage: string | null;
  reestimatesRemaining: number;
  reestimateLimitReached: boolean;
};

/** The text fields the estimate is made from. They are committed when the owner finishes editing one (never per keystroke). */
export type ValuationText = { name: string; description: string; brand: string };

export const overCapMessage = (cap: number | null | undefined) => `Items valued over ${cap ? formatMoney(cap) : "the limit"} can't be borrowed or rented yet. You can still list it for swap or gift.`;
export const maxChargeInfo = (who: "borrower" | "renter") => `This is the most you can recover from the ${who}.`;
export const LOW_CONFIDENCE_NOTE = "Low-confidence estimate. Add brand, model, details or clearer photos to improve the estimate.";


/**
 * The photo as a browser uploads it: a file the server accepts is labelled JPEG, PNG, GIF or WebP. A blob read from a picked photo can come
 * back with no type, or a type the server refuses (octet-stream, HEIC, AVIF); the server then answers with a refusal. A browser that can
 * decode the image re-encodes it as JPEG. A blob with no useful type is labelled by what the picker said it was. A real image in a format
 * the browser cannot decode (HEIC in most browsers) is refused here, with a message, instead of being sent mislabelled.
 */
export async function webUploadBlob(blob: Blob, asset: ImagePicker.ImagePickerAsset): Promise<Blob> {
  const type = (blob.type || "").toLowerCase();
  const normalized = type === "image/jpg" ? "image/jpeg" : type;
  if ((ALLOWED_MIME as readonly string[]).includes(normalized)) return normalized === blob.type ? blob : new Blob([blob], { type: normalized });
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (jpeg) return jpeg;
  } catch {
    // The browser cannot decode it: fall through to the picker's own label.
  }
  // A real image in a format the server cannot read (HEIC from an iPhone, AVIF, ...) must not be relabelled as JPEG: the server would fail
  // to decode it and the photo would be lost. Say so now, while the owner can pick another photo.
  const reported = (type || (asset.mimeType ?? "")).toLowerCase();
  if (reported.startsWith("image/") && !(ALLOWED_MIME as readonly string[]).includes(reported) && reported !== "image/jpg") {
    throw new Error(`This photo is in a format (${reported.replace("image/", "").toUpperCase()}) that can't be uploaded from a browser. Use a JPEG, PNG or WebP photo instead.`);
  }
  // No type, or a generic one (octet-stream): label it by what the picker or the file name says.
  return new Blob([blob], { type: getImageMimeType(asset) });
}

export async function appendImageUpload(
  formData: FormData,
  fieldName: string,
  asset: ImagePicker.ImagePickerAsset,
  index: number,
  prefix: string,
) {
  const filename = getImageFilename(asset, index, prefix);
  if (Platform.OS === "web") {
    const picked = await fetch(asset.uri).then((response) => {
      if (!response.ok) throw new Error("Could not read the selected photo.");
      return response.blob();
    });
    const blob = await webUploadBlob(picked, asset);
    const ext = blob.type === "image/jpeg" ? "jpg" : blob.type.split("/")[1] || "jpg";
    formData.append(fieldName, blob, `${prefix}-${index}.${ext}`);
    return;
  }

  formData.append(fieldName, {
    uri: asset.uri,
    name: filename,
    type: getImageMimeType(asset),
  } as any);
}
