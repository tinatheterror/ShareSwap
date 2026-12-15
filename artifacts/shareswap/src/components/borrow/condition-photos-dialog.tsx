import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiRequest } from "@/lib/queryClient";
import { conditionPhotosUrl, formatPhotoTime, otherPhotosHeading } from "@/lib/condition-photos";
import { PhotoStrip, PhotoThumb, usePhotoAttachments, type AttachedPhoto } from "./photo-attachments";

interface ListedPhoto {
  id: number;
  url: string;
  mine: boolean;
  by: "owner" | "requester";
  at?: string | null;
}

interface Listing {
  canAdd: boolean;
  max: number;
  requestType?: string | null;
  photos: ListedPhoto[];
}

/**
 * Optional "Add condition photos" step at pickup of a borrow or rental (up to 5 each). Each photo is saved as it is added, as the
 * "before" record on the request; reviewers see them next to any return dispute. Skipping costs nothing.
 */
export function ConditionPhotosDialog({ open, onOpenChange, requestId }: { open: boolean; onOpenChange: (open: boolean) => void; requestId: number }) {
  const url = conditionPhotosUrl(requestId);
  const { data: listing, error, refetch } = useQuery<Listing>({ queryKey: [url], enabled: open, staleTime: 0 });
  const max = listing?.max ?? 5;
  const attachments = usePhotoAttachments({
    max,
    uploadUrl: url,
    removeRemote: async (id) => { await apiRequest("DELETE", `${url}/${id}`); },
  });
  const { setAll } = attachments;
  const [enlarged, setEnlarged] = useState<ListedPhoto | null>(null);

  useEffect(() => {
    if (!open || !listing) return;
    const mine: AttachedPhoto[] = listing.photos.filter((p) => p.mine).map((p) => ({ key: `r${p.id}`, preview: p.url, status: "done", progress: 1, remoteId: p.id, at: p.at ?? null }));
    // A refetch must never wipe a photo that is still uploading.
    if (attachments.uploading > 0) return;
    setAll(mine);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, listing, setAll]);

  const theirs = listing ? listing.photos.filter((p) => !p.mine) : [];
  const mineReadOnly = listing && !listing.canAdd ? listing.photos.filter((p) => p.mine) : [];
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && attachments.uploading > 0) return; onOpenChange(next); if (!next) void refetch(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add condition photos</DialogTitle>
          <DialogDescription>
            Optional. Photos of the item as it is at pickup are kept with this request, so everyone can see what condition it was in. Up to {max} photos each.
          </DialogDescription>
        </DialogHeader>
        {!listing && !error && <div className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin" /></div>}
        {error && <p className="text-sm text-red-600">{(error as Error).message || "Could not load the photos"}</p>}
        {listing && !listing.canAdd && <p className="text-sm text-muted-foreground">Photos can no longer be added to this request.</p>}
        {listing && listing.canAdd && (
          <section className="space-y-1.5">
            <h3 className="text-sm font-semibold">Your photos</h3>
            <PhotoStrip photos={attachments.photos} max={max} onFiles={attachments.addFiles} onRemove={attachments.remove} onRetry={attachments.retry} />
          </section>
        )}
        {mineReadOnly.length > 0 && <ViewOnlyPhotos heading="Your photos" photos={mineReadOnly} onOpen={setEnlarged} />}
        {listing && theirs.length > 0 && (
          <ViewOnlyPhotos heading={otherPhotosHeading(theirs[0].by, listing.requestType)} photos={theirs} onOpen={setEnlarged} />
        )}
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={attachments.uploading > 0}>
          {attachments.uploading > 0 ? "Uploading…" : "Done"}
        </Button>
      </DialogContent>
      <Dialog open={!!enlarged} onOpenChange={(next) => { if (!next) setEnlarged(null); }}>
        <DialogContent className="sm:max-w-lg" data-testid="condition-photo-lightbox">
          <DialogHeader>
            <DialogTitle>Condition photo</DialogTitle>
            <DialogDescription>{formatPhotoTime(enlarged?.at) ?? ""}</DialogDescription>
          </DialogHeader>
          {enlarged && <img src={enlarged.url} alt="Condition photo" className="max-h-[70vh] w-full rounded-lg object-contain" data-testid="condition-photo-enlarged" />}
        </DialogContent>
      </Dialog>
    </Dialog>
  );
}

/** A labelled, read-only row of photos: click one to enlarge it. The date and time it was added sits under each. */
export function ViewOnlyPhotos({ heading, photos, onOpen }: { heading: string; photos: ListedPhoto[]; onOpen: (photo: ListedPhoto) => void }) {
  return (
    <section className="space-y-1.5" data-testid="view-only-photos">
      <h3 className="text-sm font-semibold">{heading}</h3>
      <div className="flex flex-wrap gap-2">
        {photos.map((p) => (
          <div key={p.id} className="w-[84px]">
            <PhotoThumb src={p.url} onOpen={() => onOpen(p)} label={`${heading}: enlarge photo`} />
            {formatPhotoTime(p.at) && <p className="mt-1 text-[10px] leading-tight text-muted-foreground" data-testid="photo-time">{formatPhotoTime(p.at)}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}

