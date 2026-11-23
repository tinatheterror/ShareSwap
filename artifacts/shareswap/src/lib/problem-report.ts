// The report-a-problem flow (server: problem-reports.ts). The server owns the reason lists; the form is given them as a prop.
export interface ReportReason {
  key: string;
  label: string;
  /** Shows "Photos help us resolve this faster." when picked. */
  photosHelp: boolean;
}

export type ReportStage = "handoff" | "pickup" | "return";

export interface ProblemReportState {
  supported: boolean;
  canReport: boolean;
  stage: ReportStage | null;
  /** swap | loan | rental, for "This will pause this <noun> until both sides are reviewed." */
  noun: "swap" | "loan" | "rental" | null;
  reasons: ReportReason[];
  dispute: null | {
    id: number;
    stage: ReportStage;
    openedByMe: boolean;
    responded: boolean;
    canRespond: boolean;
    otherResponded: boolean;
  };
  conditionPhotos: null | { canAdd: boolean; max: number };
}

export const REPORT_DETAILS_MIN = 10;
export const REPORT_DETAILS_MAX = 2000;
export const REPORT_PHOTOS_MAX = 5;

export const problemReportUrl = (requestId: number) => `/api/requests/${requestId}/problem-report`;
export const conditionPhotosUrl = (requestId: number) => `/api/requests/${requestId}/condition-photos`;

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
