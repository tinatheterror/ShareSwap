import { useState, useRef, useCallback, useEffect, DragEvent, KeyboardEvent } from "react";
import { useAiConsent } from "@/components/ai-consent";
import ReactCrop, { type Crop } from "react-image-crop";
import "react-image-crop/dist/ReactCrop.css";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Upload,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  X,
  Plus,
  Sparkles,
  ArrowLeft,
  ArrowRight,
  Crop as CropIcon,
  Check,
  Image as ImageIcon,
  Images,
} from "lucide-react";
import { useLocation } from "wouter";
import { setImportedPhotos } from "@/lib/import-store";

interface ImportListingModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type Step = "upload" | "scanning" | "photos" | "cropping" | "done" | "error";

interface FileItem {
  file: File;
  preview: string;
}

interface NormCrop {
  x: number; y: number; w: number; h: number;
}

interface CroppedPhoto {
  id: string;
  file: File;
  preview: string;
  originalFile: File;
  originalPreview: string;
  normCrop: NormCrop | null;
}

interface ExtractedData {
  name: string;
  description: string;
  price: number | null;
  condition: string;
  brand: string;
  itemType: string;
  visibleDamage: string;
  modelVersion: string;
  isLuxury: boolean;
  originalValue: string;
  suggestedTier: number;
  photoScores: number[];
}


let _uid = 0;
const uid = () => String(++_uid);

const MAX_SCREENSHOTS = 5;
const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const ACCEPTED_EXTENSION = /\.(jpe?g|png|webp)$/i;
const isAcceptedImage = (f: File) => ACCEPTED_TYPES.includes(f.type) || (!f.type && ACCEPTED_EXTENSION.test(f.name));
const TOUCH_QUERY = "(hover: none) and (pointer: coarse)";

// The Import a Listing card's colours (the spec's palette).
const ACCENT = "#12CC9C";
const ACCENT_HOVER = "#0FB88C";
const MINT = "#DCF6EF";
const TEXT = "#1A1A1A";
const TEXT_SECONDARY = "#555";
const LINE = "#E6E6E6";

const IMPORT_STEPS = [
  { Icon: ImageIcon, title: "1. Screenshot your listing", text: "Take screenshots of your listing from any marketplace." },
  { Icon: Images, title: "2. Upload up to 5 screenshots", text: "Screenshot the listing and each photo full screen, or upload your original photos." },
  { Icon: Sparkles, title: "3. Generate your listing", text: "AI extracts the details to create your new listing." },
];

/**
 * Detect the product photo region within a marketplace screenshot using canvas pixel analysis.
 *
 * Strategy:
 *  - Classify screenshot by aspect ratio to pick the right preset.
 *  - Portrait phone (aspect ≤ 0.65): photo is in top portion — scan rows, fallback to top 50%.
 *  - Landscape phone (aspect ≥ 1.5): photo is on left side — scan columns.
 *  - Square / near-square: likely already a product photo — no crop.
 *  - Reject dense screenshots (collages, grids) by counting multiple boundaries.
 *
 * Returns NormCrop {x,y,w,h} (all 0–1) or null (keep full image as-is).
 */
function detectPhotoCrop(preview: string): Promise<NormCrop | null> {
  return new Promise((resolve) => {
    const img = new window.Image();
    img.onload = () => {
      // Scale to ≤600px on longest side for speed
      const longSide = Math.max(img.naturalWidth, img.naturalHeight);
      const scale = Math.min(1, 600 / longSide);
      const w = Math.floor(img.naturalWidth * scale);
      const h = Math.floor(img.naturalHeight * scale);
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h); // RGBA

      const aspect = w / h;

      // — pixel helpers ——————————————————————————————————————
      // "Light" = all channels > 175 (catches JPEG-compressed whites and light grays)
      const isLight = (i: number) => data[i] > 175 && data[i + 1] > 175 && data[i + 2] > 175;
      const rowFrac  = (y: number) => { let n=0; for (let x=0;x<w;x++) if (isLight((y*w+x)*4)) n++; return n/w; };
      const colFrac  = (x: number) => { let n=0; for (let y=0;y<h;y++) if (isLight((y*w+x)*4)) n++; return n/h; };

      const UI = 0.45; // fraction threshold for "UI chrome stripe"
      const RUN = 3;   // consecutive UI stripes to confirm boundary

      // Find first UI-stripe run in rows (scans top → bottom)
      const findRowBoundary = (skipFrac = 0.05, minPhotoFrac = 0.18) => {
        const skip = Math.floor(h * skipFrac);
        const minP = Math.floor(h * minPhotoFrac);
        let run = 0, seen = 0;
        for (let y = skip; y < h; y++) {
          if (rowFrac(y) > UI) { run++; if (seen >= minP && run >= RUN) return (y - run + 1) / h; }
          else { run = 0; seen++; }
        }
        return 1.0; // no boundary found
      };

      // Find first UI-stripe run in columns (scans left → right)
      const findColBoundary = (skipFrac = 0.05, minPhotoFrac = 0.20) => {
        const skip = Math.floor(w * skipFrac);
        const minP = Math.floor(w * minPhotoFrac);
        let run = 0, seen = 0;
        for (let x = skip; x < w; x++) {
          if (colFrac(x) > UI) { run++; if (seen >= minP && run >= RUN) return (x - run + 1) / w; }
          else { run = 0; seen++; }
        }
        return 1.0;
      };

      // Count how many distinct row-boundary "zones" exist (dense grid detection)
      const countRowBoundaries = () => {
        let count = 0, inZone = false;
        for (let y = 0; y < h; y++) {
          const light = rowFrac(y) > UI;
          if (light && !inZone) { count++; inZone = true; }
          if (!light) inZone = false;
        }
        return count;
      };

      // Overall average lightness of the image (≥ 10 sample rows)
      const avgLight = [0,10,20,30,40,50,60,70,80,90]
        .reduce((s, p) => s + rowFrac(Math.floor(h * p / 100)), 0) / 10;

      const samples = [0,10,20,30,40,50,60,70,80,90]
        .map(p => `${p}%:${rowFrac(Math.floor(h*p/100)).toFixed(2)}`).join(" ");
      console.log(`[ImportModal] ${w}x${h} aspect=${aspect.toFixed(2)} avgLight=${avgLight.toFixed(2)} | ${samples}`);

      // — Reject dense / complex screenshots ————————————————
      const zones = countRowBoundaries();
      if (zones >= 4) {
        console.log(`[ImportModal] Dense screenshot (${zones} UI zones) — skipping crop`);
        resolve(null); return;
      }

      // — Square / near-square: already a product photo ——————
      // (aspect 0.7–1.4, low average lightness → clean product shot)
      if (aspect > 0.70 && aspect < 1.40) {
        if (avgLight < 0.35) {
          console.log("[ImportModal] Square-ish with low light — likely clean product photo, no crop");
          resolve(null); return;
        }
        // Square with moderate light: might be a marketplace card — try row boundary
        const hCrop = findRowBoundary();
        if (hCrop < 0.75) {
          const result: NormCrop = { x: 0, y: 0.03, w: 1, h: Math.min(0.97, hCrop + 0.01) - 0.03 };
          console.log("[ImportModal] Square preset → row crop", result);
          resolve(result); return;
        }
        resolve(null); return;
      }

      // — Portrait phone screenshot (aspect ≤ 0.65) ——————————
      // Facebook Marketplace, Poshmark, Kijiji: photo fills top ~45-55%
      if (aspect <= 0.65) {
        const hCrop = findRowBoundary(0.05, 0.20);
        if (hCrop < 0.75) {
          // Clear boundary found — use it with a small buffer
          const result: NormCrop = { x: 0, y: 0.04, w: 1, h: Math.min(0.96, hCrop + 0.01) - 0.04 };
          console.log(`[ImportModal] Portrait preset → boundary at ${(hCrop*100).toFixed(0)}%`, result);
          resolve(result); return;
        }
        // No boundary found — conservative fallback: top 50% (photo area on most platforms)
        if (avgLight < 0.50) {
          // Image has some dark content: fallback crop is reasonable
          const result: NormCrop = { x: 0, y: 0.04, w: 1, h: 0.51 };
          console.log("[ImportModal] Portrait: no boundary — using top 50% fallback", result);
          resolve(result); return;
        }
        // Image is mostly light (could be a text-heavy page) — don't crop
        console.log("[ImportModal] Portrait: bright overall — skipping crop");
        resolve(null); return;
      }

      // — Landscape phone screenshot (aspect ≥ 1.5) ——————————
      // Photo on left side, listing details on right
      if (aspect >= 1.5) {
        const wCrop = findColBoundary(0.05, 0.20);
        if (wCrop < 0.82) {
          const result: NormCrop = { x: 0, y: 0.03, w: Math.min(0.97, wCrop + 0.01), h: 0.94 };
          console.log(`[ImportModal] Landscape preset → col boundary at ${(wCrop*100).toFixed(0)}%`, result);
          resolve(result); return;
        }
        // No column boundary — try rows (stacked layout)
        const hCrop = findRowBoundary(0.05, 0.15);
        if (hCrop < 0.80) {
          const result: NormCrop = { x: 0, y: 0.03, w: 1, h: Math.min(0.97, hCrop + 0.01) - 0.03 };
          console.log(`[ImportModal] Landscape fallback → row boundary at ${(hCrop*100).toFixed(0)}%`, result);
          resolve(result); return;
        }
        console.log("[ImportModal] Landscape: no clear boundary — skipping crop");
        resolve(null); return;
      }

      // Fallback for other ratios
      resolve(null);
    };
    img.onerror = () => resolve(null);
    img.src = preview;
  });
}

async function cropToFile(
  originalFile: File,
  originalPreview: string,
  norm: NormCrop | null,
): Promise<{ file: File; preview: string }> {
  return new Promise((resolve) => {
    const img = new window.Image();
    img.onload = () => {
      const sx = norm ? Math.round(norm.x * img.naturalWidth) : 0;
      const sy = norm ? Math.round(norm.y * img.naturalHeight) : 0;
      const sw = norm ? Math.round(norm.w * img.naturalWidth) : img.naturalWidth;
      const sh = norm ? Math.round(norm.h * img.naturalHeight) : img.naturalHeight;
      if (sw < 10 || sh < 10) { resolve({ file: originalFile, preview: originalPreview }); return; }
      const canvas = document.createElement("canvas");
      canvas.width = sw; canvas.height = sh;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.93);
      canvas.toBlob((blob) => {
        resolve({
          file: blob ? new File([blob], originalFile.name.replace(/\.[^.]+$/, "_crop.jpg"), { type: "image/jpeg" }) : originalFile,
          preview: dataUrl,
        });
      }, "image/jpeg", 0.93);
    };
    img.onerror = () => resolve({ file: originalFile, preview: originalPreview });
    img.src = originalPreview;
  });
}

export function ImportListingModal({ isOpen, onClose }: ImportListingModalProps) {
  const [, navigate] = useLocation();
  const [step, setStep] = useState<Step>("upload");
  const [fileItems, setFileItems] = useState<FileItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [dragCounter, setDragCounter] = useState(0);
  const [extracted, setExtracted] = useState<ExtractedData | null>(null);
  const [croppedPhotos, setCroppedPhotos] = useState<CroppedPhoto[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Inline cropping state
  const [cropTargetId, setCropTargetId] = useState<string | null>(null);
  const [activeCrop, setActiveCrop] = useState<Crop | undefined>(undefined);
  const [cropSaving, setCropSaving] = useState(false);
  const cropImgRef = useRef<HTMLImageElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [tapFlash, setTapFlash] = useState(false);
  const [scanHover, setScanHover] = useState(false);
  const [browseHover, setBrowseHover] = useState(false);
  // Touch devices are detected by their input, never by screen width: there the whole box is the tap target and "Browse files" is hidden.
  const [isTouch, setIsTouch] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(TOUCH_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia?.(TOUCH_QUERY);
    if (!query) return;
    const update = () => setIsTouch(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  const handleClose = () => {
    fileItems.forEach((f) => URL.revokeObjectURL(f.preview));
    croppedPhotos.forEach((p) => URL.revokeObjectURL(p.originalPreview));
    setStep("upload"); setFileItems([]); setIsDragging(false); setDragCounter(0);
    setExtracted(null); setCroppedPhotos([]); setSelectedIds(new Set());
    setCropTargetId(null); setActiveCrop(undefined);
    onClose();
  };

  const addFiles = useCallback((incoming: File[]) => {
    const images = incoming.filter(isAcceptedImage);
    const rejected = incoming.length - images.length;
    if (!images.length) {
      setNotice(rejected ? "Only JPG, PNG or WEBP images can be added." : null);
      return;
    }
    const room = Math.max(0, MAX_SCREENSHOTS - fileItems.length);
    const taken = images.slice(0, room);
    if (taken.length) setFileItems((prev) => [...prev, ...taken.map((f) => ({ file: f, preview: URL.createObjectURL(f) }))].slice(0, MAX_SCREENSHOTS));
    setNotice(rejected ? "Only JPG, PNG or WEBP images were added." : images.length > room ? `You can add up to ${MAX_SCREENSHOTS} screenshots.` : null);
  }, [fileItems.length]);

  const openPicker = () => {
    if (fileItems.length >= MAX_SCREENSHOTS) { setNotice(`You can add up to ${MAX_SCREENSHOTS} screenshots.`); return; }
    setTapFlash(true);
    window.setTimeout(() => setTapFlash(false), 180);
    fileRef.current?.click();
  };
  const handleZoneKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Only when the box itself has focus: Enter or Space on a thumbnail's remove button or "Browse files" does that button's own job.
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicker(); }
  };

  const removeFile = (i: number) => setFileItems((prev) => { URL.revokeObjectURL(prev[i].preview); return prev.filter((_, j) => j !== i); });
  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => { if (e.target.files) addFiles(Array.from(e.target.files)); e.target.value = ""; };
  const handleDragEnter = (e: DragEvent) => { e.preventDefault(); setDragCounter((c) => c + 1); setIsDragging(true); };
  const handleDragLeave = (e: DragEvent) => { e.preventDefault(); setDragCounter((c) => { const n = c - 1; if (n <= 0) setIsDragging(false); return n; }); };
  const handleDragOver = (e: DragEvent) => e.preventDefault();
  const handleDrop = (e: DragEvent) => { e.preventDefault(); setIsDragging(false); setDragCounter(0); if (e.dataTransfer.files) addFiles(Array.from(e.dataTransfer.files)); };

  const getFreshCsrfToken = async () => {
    await fetch("/api/csrf-token", { credentials: "include" });
    for (const c of document.cookie.split(";")) { const [n, v] = c.trim().split("="); if (n === "x-csrf-token") return decodeURIComponent(v); }
    return null;
  };

  const { ensureAiConsent } = useAiConsent();

  const handleScan = async () => {
    if (!fileItems.length || starting) return;
    // The screenshots go to OpenAI: ask first. Without agreement the import is unavailable and the listing is filled in by hand.
    setStarting(true);
    const agreed = await ensureAiConsent("screenshot_import").finally(() => setStarting(false));
    if (!agreed) return;
    setStep("scanning");
    try {
      const csrfToken = await getFreshCsrfToken();
      const formData = new FormData();
      fileItems.forEach((item) => formData.append("screenshots", item.file));
      const res = await fetch("/api/import-from-screenshot", {
        method: "POST",
        headers: csrfToken ? { "x-csrf-token": csrfToken } : {},
        body: formData,
        credentials: "include",
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
      const data: ExtractedData = await res.json();
      setExtracted(data);

      // Client-side pixel detection: run on all screenshots in parallel.
      const rawNorms = await Promise.all(fileItems.map((item) => detectPhotoCrop(item.preview)));

      // Multi-screenshot consensus: if multiple screenshots agree on a similar crop boundary,
      // use the median value for better accuracy.
      const validNorms = rawNorms.filter((n): n is NormCrop => n !== null);
      let consensusNorms = rawNorms;
      if (validNorms.length >= 2) {
        // Collect bottom-edge values (y + h) for consensus
        const bottoms = validNorms.map(n => n.y + n.h).sort((a, b) => a - b);
        const medianBottom = bottoms[Math.floor(bottoms.length / 2)];
        const rights = validNorms.map(n => n.x + n.w).sort((a, b) => a - b);
        const medianRight = rights[Math.floor(rights.length / 2)];
        // Only apply consensus if boundaries are reasonably close (within 15%)
        const bottomSpread = bottoms[bottoms.length - 1] - bottoms[0];
        const rightSpread = rights[rights.length - 1] - rights[0];
        if (bottomSpread < 0.15 || rightSpread < 0.15) {
          consensusNorms = rawNorms.map(n => n ? {
            x: n.x,
            y: n.y,
            w: rightSpread < 0.15 ? Math.min(1 - n.x, medianRight - n.x) : n.w,
            h: bottomSpread < 0.15 ? Math.min(1 - n.y, medianBottom - n.y) : n.h,
          } : null);
          console.log(`[ImportModal] Consensus crop applied: bottom=${medianBottom.toFixed(2)} right=${medianRight.toFixed(2)}`);
        }
      }

      const allPhotos: CroppedPhoto[] = await Promise.all(
        fileItems.map(async (item, i) => {
          const norm = consensusNorms[i];
          const { file: f, preview } = await cropToFile(item.file, item.preview, norm);
          return { id: uid(), file: f, preview, originalFile: item.file, originalPreview: item.preview, normCrop: norm };
        })
      );
      setCroppedPhotos(allPhotos);
      setSelectedIds(new Set(allPhotos.map((p) => p.id)));
      setStep("photos");
    } catch {
      setStep("error");
    }
  };

  const toggleSelect = (id: string) => setSelectedIds((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const movePhoto = (index: number, dir: -1 | 1) => {
    const next = index + dir;
    if (next < 0 || next >= croppedPhotos.length) return;
    setCroppedPhotos((prev) => { const a = [...prev]; [a[index], a[next]] = [a[next], a[index]]; return a; });
  };

  const openCrop = (photo: CroppedPhoto) => {
    setCropTargetId(photo.id);
    setActiveCrop(undefined); // always start blank — user draws their own
    setStep("cropping");
  };

  const cancelCrop = () => {
    setCropTargetId(null);
    setActiveCrop(undefined);
    setStep("photos");
  };

  const applyCrop = async () => {
    if (!cropTargetId) return;
    setCropSaving(true);
    const photo = croppedPhotos.find((p) => p.id === cropTargetId);
    if (!photo) { setCropSaving(false); return; }

    let norm: NormCrop | null = null;
    if (activeCrop && (activeCrop as any).width > 1 && (activeCrop as any).height > 1) {
      norm = {
        x: activeCrop.x / 100,
        y: activeCrop.y / 100,
        w: (activeCrop as any).width / 100,
        h: (activeCrop as any).height / 100,
      };
    }
    const { file, preview } = await cropToFile(photo.originalFile, photo.originalPreview, norm);
    setCroppedPhotos((prev) => prev.map((p) => p.id === cropTargetId ? { ...p, file, preview, normCrop: norm } : p));
    setCropTargetId(null);
    setActiveCrop(undefined);
    setCropSaving(false);
    setStep("photos");
  };

  const handlePhotosNext = () => {
    const files = croppedPhotos.filter((p) => selectedIds.has(p.id)).map((p) => p.file);
    setImportedPhotos(files);
    setStep("done");
  };

  const handleListExtracted = () => {
    if (!extracted) return;
    sessionStorage.setItem("shareswap_import_data", JSON.stringify(extracted));
    handleClose();
    navigate("/lend");
  };


  const resetToUpload = () => {
    fileItems.forEach((f) => URL.revokeObjectURL(f.preview));
    croppedPhotos.forEach((p) => URL.revokeObjectURL(p.originalPreview));
    setFileItems([]); setExtracted(null); setCroppedPhotos([]); setSelectedIds(new Set());
    setCropTargetId(null); setActiveCrop(undefined);
    setStep("upload");
  };

  const cropTargetPhoto = croppedPhotos.find((p) => p.id === cropTargetId);

  const subtitleText =
    step === "cropping" ? "Draw a box around the product only."
    : step === "photos" ? "Keep, remove, reorder, or recrop detected photos."
    : step === "done" ? "You can review and edit your listing form before publishing."
    : step === "scanning" ? ""
    : step === "error" ? "Something went wrong. Try uploading clearer screenshots."
    : "Upload screenshots of your listing from any marketplace to generate a new listing. Screenshots of the full listing page work best.";

  return (
    <Dialog open={isOpen} onOpenChange={handleClose}>
      <DialogContent
        className={step === "upload"
          ? "max-w-[680px] max-h-[92vh] overflow-y-auto gap-0 rounded-[14px] border border-[#E6E6E6] bg-[#FAFAFA] px-3.5 pb-3.5 pt-[18px] max-[480px]:px-3 max-[480px]:pt-4"
          : "max-w-lg max-h-[92vh] overflow-y-auto"}
      >
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden" onChange={handleFileInputChange} data-testid="import-file-input" />

        {step === "upload" ? (
          <DialogHeader className="space-y-0 text-left">
            <DialogTitle className="text-left text-[18px] font-semibold leading-tight" style={{ color: TEXT }}>Import a Listing</DialogTitle>
            <DialogDescription className="sr-only">Upload up to 5 screenshots of a listing and AI creates your listing from them.</DialogDescription>
          </DialogHeader>
        ) : (
        <DialogHeader>
          <div className="flex items-center gap-3 mb-1">
            <div className="w-10 h-10 rounded-full bg-teal-100 flex items-center justify-center shrink-0">
              <Sparkles className="h-5 w-5 text-teal-600" />
            </div>
            <DialogTitle className="text-xl font-bold">
              {step === "cropping" ? "Crop Photo" : "Import a Listing"}
            </DialogTitle>
          </div>
          {subtitleText && <DialogDescription className="text-sm text-muted-foreground">{subtitleText}</DialogDescription>}
        </DialogHeader>
        )}

        {/* ── Upload ─────────────────────────────────────── */}
        {step === "upload" && (
          <div data-testid="import-card">
            <div className="mt-3 border-t" style={{ borderColor: LINE }} />

            <ol className="my-3 flex flex-col gap-3" aria-label="How it works">
              {IMPORT_STEPS.map(({ Icon, title, text }) => (
                <li key={title} className="flex items-center gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: MINT }}>
                    <Icon className="h-4 w-4" style={{ color: ACCENT }} aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[14px] font-bold leading-tight" style={{ color: TEXT }}>{title}</p>
                    <p className="text-[12.5px] leading-snug" style={{ color: TEXT_SECONDARY }}>{text}</p>
                  </div>
                </li>
              ))}
            </ol>

            <div className="border-t" style={{ borderColor: LINE }} />

            <div
              role="button"
              tabIndex={0}
              aria-label={isTouch ? "Tap to upload screenshots" : "Drop screenshots here, or press Enter to choose files"}
              data-testid="import-dropzone"
              onDragEnter={handleDragEnter} onDragLeave={handleDragLeave}
              onDragOver={handleDragOver} onDrop={handleDrop}
              onClick={openPicker}
              onKeyDown={handleZoneKeyDown}
              className="mt-3 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl px-4 py-6 text-center outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#12CC9C] max-[480px]:min-h-[190px] max-[480px]:py-8"
              style={{ border: `1.5px dashed ${ACCENT}`, backgroundColor: isDragging || tapFlash ? MINT : "transparent" }}
            >
              <Upload className="h-7 w-7" style={{ color: ACCENT }} aria-hidden="true" />
              <p className="text-[14px] font-bold" style={{ color: TEXT }}>{isTouch ? "Tap to upload screenshots" : "Drop screenshots here"}</p>
              <p className="text-[12px]" style={{ color: TEXT_SECONDARY }}>JPG, PNG or WEBP · Up to {MAX_SCREENSHOTS}</p>
              {!isTouch && (
                <button
                  type="button"
                  data-testid="import-browse"
                  onMouseEnter={() => setBrowseHover(true)} onMouseLeave={() => setBrowseHover(false)}
                  className="mt-1 rounded-[10px] px-4 py-1.5 text-[13px] font-bold text-white"
                  style={{ backgroundColor: browseHover ? ACCENT_HOVER : ACCENT }}
                >
                  Browse files
                </button>
              )}

              {fileItems.length > 0 && (
                <div className="mt-2 flex flex-col items-center gap-2" data-testid="import-selected">
                  <ul className="flex flex-wrap justify-center gap-2">
                    {fileItems.map((item, i) => (
                      <li key={item.preview} className="relative h-16 w-16">
                        <img src={item.preview} alt={`Screenshot ${i + 1}`} className="h-16 w-16 rounded-lg border object-cover" style={{ borderColor: LINE }} />
                        <button
                          type="button"
                          aria-label={`Remove screenshot ${i + 1}`}
                          onClick={(e) => { e.stopPropagation(); removeFile(i); setNotice(null); }}
                          className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[#1A1A1A] text-white"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                  <p className="text-[12px]" style={{ color: TEXT_SECONDARY }}>{fileItems.length} of {MAX_SCREENSHOTS} added</p>
                </div>
              )}
            </div>

            {notice && <p role="status" className="mt-2 text-center text-[12px] text-red-600">{notice}</p>}

            <div className="mt-2.5 max-[480px]:sticky max-[480px]:bottom-0 max-[480px]:-mx-3 max-[480px]:bg-[#FAFAFA] max-[480px]:px-3 max-[480px]:pb-2 max-[480px]:pt-2">
              <button
                type="button"
                onClick={handleScan}
                disabled={fileItems.length === 0 || starting}
                aria-busy={starting}
                data-testid="import-scan"
                onMouseEnter={() => setScanHover(true)} onMouseLeave={() => setScanHover(false)}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-[10px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50 max-[480px]:h-auto max-[480px]:py-4 max-[480px]:text-[15px]"
                style={{ backgroundColor: scanHover && fileItems.length > 0 ? ACCENT_HOVER : ACCENT }}
              >
                {starting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}
                {starting ? "Starting…" : "Scan listing"}
              </button>
            </div>
          </div>
        )}

        {/* ── Scanning ──────────────────────────────────── */}
        {step === "scanning" && (
          <div className="py-12 flex flex-col items-center gap-4 text-center">
            <div className="w-16 h-16 rounded-full bg-teal-50 flex items-center justify-center">
              <Loader2 className="h-8 w-8 text-teal-600 animate-spin" />
            </div>
            <div>
              <p className="font-semibold text-gray-800 text-lg">Scanning your listing…</p>
              <p className="text-sm text-muted-foreground mt-1">Extracting item details and cropping photos</p>
            </div>
          </div>
        )}

        {/* ── Photos review ─────────────────────────────── */}
        {step === "photos" && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              {croppedPhotos.map((photo, i) => {
                const isSelected = selectedIds.has(photo.id);
                return (
                  <div key={photo.id} className="space-y-1.5">
                    <button
                      onClick={() => toggleSelect(photo.id)}
                      className={`relative w-full aspect-square rounded-xl overflow-hidden border-2 transition-all ${isSelected ? "border-teal-500 ring-2 ring-teal-200" : "border-gray-200 opacity-50 hover:opacity-70"}`}
                    >
                      <img src={photo.preview} alt={`Photo ${i + 1}`} className="w-full h-full object-contain bg-gray-100" />
                      {photo.normCrop && (
                        <span className="absolute top-1 left-1 bg-teal-600/90 text-white text-[9px] font-bold px-1 py-0.5 rounded flex items-center gap-0.5">
                          <CropIcon className="h-2 w-2" /> Auto
                        </span>
                      )}
                      <div className={`absolute top-1 right-1 w-5 h-5 rounded-full flex items-center justify-center shadow ${isSelected ? "bg-teal-500" : "bg-gray-400/80"}`}>
                        {isSelected ? <Check className="h-3 w-3 text-white" /> : <X className="h-3 w-3 text-white" />}
                      </div>
                    </button>

                    <div className="flex items-center gap-1">
                      <button onClick={() => movePhoto(i, -1)} disabled={i === 0} className="flex-1 h-6 rounded bg-gray-100 hover:bg-gray-200 disabled:opacity-30 flex items-center justify-center transition-colors">
                        <ArrowLeft className="h-3 w-3 text-gray-600" />
                      </button>
                      <button onClick={() => openCrop(photo)} className="flex-1 h-6 rounded bg-gray-100 hover:bg-teal-50 flex items-center justify-center transition-colors" title="Recrop">
                        <CropIcon className="h-3 w-3 text-gray-600" />
                      </button>
                      <button onClick={() => movePhoto(i, 1)} disabled={i === croppedPhotos.length - 1} className="flex-1 h-6 rounded bg-gray-100 hover:bg-gray-200 disabled:opacity-30 flex items-center justify-center transition-colors">
                        <ArrowRight className="h-3 w-3 text-gray-600" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex gap-2">
              <Button variant="outline" onClick={resetToUpload} className="flex-1">← Back</Button>
              <Button onClick={handlePhotosNext} className="flex-[2] text-white gap-1" style={{ backgroundColor: "#0DCEA1" }}>
                {selectedIds.size > 0 ? `Use ${selectedIds.size} photo${selectedIds.size !== 1 ? "s" : ""}` : "Skip photos"} →
              </Button>
            </div>
          </div>
        )}

        {/* ── Inline crop UI ─────────────────────────────── */}
        {step === "cropping" && cropTargetPhoto && (
          <div className="space-y-3">
            <div className="rounded-xl overflow-hidden bg-gray-950 flex items-center justify-center" style={{ minHeight: 260 }}>
              <ReactCrop
                crop={activeCrop}
                onChange={(_, pct) => setActiveCrop(pct)}
                keepSelection={false}
                style={{ maxWidth: "100%", maxHeight: "56vh" }}
              >
                <img
                  ref={cropImgRef}
                  src={cropTargetPhoto.originalPreview}
                  alt="Crop source"
                  style={{ maxWidth: "100%", maxHeight: "56vh", objectFit: "contain", display: "block" }}
                />
              </ReactCrop>
            </div>
            <p className="text-xs text-muted-foreground text-center">
              Click and drag to select the product area · click outside selection to redraw
            </p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={cancelCrop} className="flex-1">← Back</Button>
              <Button
                onClick={applyCrop}
                disabled={cropSaving || !activeCrop || (activeCrop as any).width <= 1}
                className="flex-[2] text-white gap-1"
                style={{ backgroundColor: "#0DCEA1" }}
              >
                {cropSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                Apply crop
              </Button>
            </div>
          </div>
        )}

        {/* ── Done ──────────────────────────────────────── */}
        {step === "done" && extracted && (
          <div className="space-y-4">
            <div className="bg-white border rounded-xl p-4 space-y-3 text-sm max-h-60 overflow-y-auto">
              {extracted.name && <Row label="Item" value={extracted.name} />}
              {extracted.brand && <Row label="Brand" value={`${extracted.brand}${extracted.isLuxury ? " ✦ Luxury" : ""}`} />}
              {extracted.itemType && <Row label="Category" value={extracted.itemType} />}
              {extracted.condition && <Row label="Condition" value={extracted.condition} />}
              {extracted.originalValue && <Row label="Original price" value={extracted.originalValue} />}
              {extracted.suggestedTier > 0 && <Row label="Sharing tier" value={`Tier ${extracted.suggestedTier}`} />}
              {extracted.modelVersion && <Row label="Model / version" value={extracted.modelVersion} />}
              {extracted.visibleDamage && <Row label="Visible damage" value={extracted.visibleDamage} className="text-amber-700" />}
            </div>

            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setStep("photos")} className="flex-1">← Back</Button>
              <Button onClick={handleListExtracted} className="flex-[2] text-white gap-1" style={{ backgroundColor: "#0DCEA1" }}>
                Go to listing form →
              </Button>
            </div>
          </div>
        )}

        {/* ── Error ─────────────────────────────────────── */}
        {step === "error" && (
          <div className="space-y-4">
            <div className="bg-red-50 border border-red-200 rounded-xl p-5 flex gap-4">
              <AlertTriangle className="h-5 w-5 text-red-500 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold text-red-900">We couldn't read this listing clearly</p>
                <p className="text-sm text-red-700">Try uploading clearer or higher-resolution screenshots that show the full listing details.</p>
              </div>
            </div>
            <div className="space-y-2">
              <Button onClick={resetToUpload} className="w-full h-12 text-white font-semibold gap-2" style={{ backgroundColor: "#0DCEA1" }}>
                <Upload className="h-4 w-4" /> Try different screenshots
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, value, className = "" }: { label: string; value: string; className?: string }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className={`font-medium text-right ${className}`}>{value}</span>
    </div>
  );
}
