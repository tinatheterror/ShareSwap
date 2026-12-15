import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Loader2, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { compressImage, formatPhotoTime } from "@/lib/condition-photos";
import { uploadFileWithProgress } from "@/lib/queryClient";

/** One photo in the strip: a local preview at once, then "done" once the server has it (remoteId is what the server calls it). */
export interface AttachedPhoto {
  key: string;
  preview: string;
  status: "uploading" | "done" | "error";
  /** 0..1 while uploading. */
  progress: number;
  remoteId?: string | number;
  error?: string;
  file?: File;
  /** When the server saved it (ISO), shown under the photo. */
  at?: string | null;
}

interface Options {
  max: number;
  uploadUrl: string;
  /** Called when a finished photo is removed (condition photos delete it on the server; a report just forgets it). */
  removeRemote?: (id: string | number) => Promise<void>;
}

let counter = 0;

/** Photos for a form: picks files, compresses each, uploads with progress, and tracks thumbnails and remove. */
export function usePhotoAttachments({ max, uploadUrl, removeRemote }: Options) {
  const [photos, setPhotos] = useState<AttachedPhoto[]>([]);
  const ref = useRef<AttachedPhoto[]>([]);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const set = useCallback((next: AttachedPhoto[]) => {
    ref.current = next;
    if (mounted.current) setPhotos(next);
  }, []);
  const patch = useCallback((key: string, change: Partial<AttachedPhoto>) => {
    set(ref.current.map((p) => (p.key === key ? { ...p, ...change } : p)));
  }, [set]);

  const uploadOne = useCallback(async (photo: AttachedPhoto) => {
    if (!photo.file) return;
    try {
      const { blob, name } = await compressImage(photo.file);
      const result = await uploadFileWithProgress<{ id: string | number; at?: string | null }>(uploadUrl, blob, name, (f) => patch(photo.key, { progress: f }));
      patch(photo.key, { status: "done", progress: 1, remoteId: result.id, at: result.at ?? new Date().toISOString() });
    } catch (error: any) {
      patch(photo.key, { status: "error", error: error?.message || "Upload failed" });
    }
  }, [uploadUrl, patch]);

  const addFiles = useCallback((files: FileList | File[]) => {
    const room = Math.max(0, max - ref.current.length);
    const added = Array.from(files).filter((f) => f.type.startsWith("image/")).slice(0, room).map((file): AttachedPhoto => ({
      key: `p${++counter}`, preview: URL.createObjectURL(file), status: "uploading", progress: 0, file,
    }));
    if (!added.length) return;
    set([...ref.current, ...added]);
    added.forEach((p) => { void uploadOne(p); });
  }, [max, set, uploadOne]);

  const remove = useCallback((key: string) => {
    const photo = ref.current.find((p) => p.key === key);
    if (!photo || photo.status === "uploading") return;
    if (photo.preview.startsWith("blob:")) URL.revokeObjectURL(photo.preview);
    set(ref.current.filter((p) => p.key !== key));
    if (photo.status === "done" && photo.remoteId != null && removeRemote) void removeRemote(photo.remoteId).catch(() => {});
  }, [set, removeRemote]);

  const retry = useCallback((key: string) => {
    const photo = ref.current.find((p) => p.key === key);
    if (!photo) return;
    patch(key, { status: "uploading", progress: 0, error: undefined });
    void uploadOne({ ...photo, status: "uploading", progress: 0 });
  }, [patch, uploadOne]);

  const reset = useCallback(() => {
    ref.current.forEach((p) => { if (p.preview.startsWith("blob:")) URL.revokeObjectURL(p.preview); });
    set([]);
  }, [set]);

  return {
    photos, addFiles, remove, retry, reset, setAll: set,
    uploading: photos.filter((p) => p.status === "uploading").length,
    failed: photos.filter((p) => p.status === "error").length,
  };
}

interface StripProps {
  photos: AttachedPhoto[];
  max: number;
  onFiles: (files: FileList) => void;
  onRemove: (key: string) => void;
  onRetry: (key: string) => void;
  disabled?: boolean;
}

/**
 * One thumbnail that says what it is doing: a spinner while the image loads, and an error with Retry when it cannot be loaded
 * (a grey box is never left standing in for a photo). Clicking a loaded photo calls onOpen (view-only lists use it to enlarge).
 */
export function PhotoThumb({ src, onOpen, label = "Photo" }: { src: string; onOpen?: () => void; label?: string }) {
  const [state, setState] = useState<"loading" | "loaded" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { setState("loading"); }, [src]);
  // A retry asks for the file again; a local blob: preview takes no query string.
  const url = attempt > 0 && !src.startsWith("blob:") ? `${src}${src.includes("?") ? "&" : "?"}retry=${attempt}` : src;
  return (
    <div className="relative h-[72px] w-[72px]" data-testid="photo-thumb">
      <button type="button" disabled={!onOpen || state !== "loaded"} onClick={onOpen} aria-label={label} className="block h-full w-full">
        <img key={attempt} src={url} alt="" data-testid="photo-thumb-image" className="h-full w-full rounded-lg object-cover bg-muted"
          onLoad={() => setState("loaded")} onError={() => setState("error")} />
      </button>
      {state === "loading" && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg bg-black/25 text-white" data-testid="photo-thumb-loading">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      )}
      {state === "error" && (
        <button type="button" onClick={() => { setState("loading"); setAttempt((n) => n + 1); }} data-testid="photo-thumb-retry" aria-label="Retry loading photo"
          className="absolute inset-0 flex flex-col items-center justify-center rounded-lg bg-red-700/75 px-1 text-center text-white text-[9px] leading-tight">
          <RefreshCw className="h-4 w-4" />Couldn't load. Retry
        </button>
      )}
    </div>
  );
}

/** Thumbnails with remove buttons and upload progress, plus the file picker (on a phone it offers the camera too). */
export function PhotoStrip({ photos, max, onFiles, onRemove, onRetry, disabled }: StripProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-2">
      {photos.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {photos.map((p) => (
            <div key={p.key} className="w-[84px]">
            <div className="relative h-[72px] w-[72px]" data-testid="photo-cell">
              <PhotoThumb src={p.preview} />
              {p.status === "uploading" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center rounded-lg bg-black/50 text-white text-[11px]" role="progressbar" aria-valuenow={Math.round(p.progress * 100)}>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {Math.round(p.progress * 100)}%
                </div>
              )}
              {p.status === "error" && (
                <button type="button" onClick={() => onRetry(p.key)} className="absolute inset-0 flex flex-col items-center justify-center rounded-lg bg-red-700/75 text-white text-[10px]" aria-label="Retry upload">
                  <RefreshCw className="h-4 w-4" />Retry
                </button>
              )}
              {p.status !== "uploading" && (
                <button type="button" onClick={() => onRemove(p.key)} disabled={disabled} aria-label="Remove photo"
                  className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-gray-900 text-white">
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            {formatPhotoTime(p.at) && <p className="mt-1 text-[10px] leading-tight text-muted-foreground" data-testid="photo-time">{formatPhotoTime(p.at)}</p>}
            </div>
          ))}
        </div>
      )}
      {photos.length < max && (
        <>
          <input ref={input} type="file" accept="image/*" multiple className="hidden" data-testid="photo-input"
            onChange={(e) => { if (e.target.files) onFiles(e.target.files); e.target.value = ""; }} />
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => input.current?.click()}>
            <Camera className="h-4 w-4 mr-2" />Add photos
          </Button>
        </>
      )}
      <p className="text-xs text-muted-foreground">{photos.length} of {max} photos</p>
    </div>
  );
}
