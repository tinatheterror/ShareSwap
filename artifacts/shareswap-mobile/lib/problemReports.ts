import { apiRequest } from "@/lib/api";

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

export const problemReportKey = (requestId: number) => [`/api/requests/${requestId}/problem-report`] as const;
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
