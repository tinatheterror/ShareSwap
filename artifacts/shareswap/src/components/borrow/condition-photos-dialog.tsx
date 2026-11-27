import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiRequest } from "@/lib/queryClient";
import { conditionPhotosUrl } from "@/lib/condition-photos";
import { PhotoStrip, usePhotoAttachments, type AttachedPhoto } from "./photo-attachments";

interface Listing {
  canAdd: boolean;
  max: number;
  photos: { id: number; url: string; mine: boolean }[];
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

  useEffect(() => {
    if (!open || !listing) return;
    const mine: AttachedPhoto[] = listing.photos.filter((p) => p.mine).map((p) => ({ key: `r${p.id}`, preview: p.url, status: "done", progress: 1, remoteId: p.id }));
    setAll(mine);
  }, [open, listing, setAll]);

  const theirs = listing ? listing.photos.filter((p) => !p.mine).length : 0;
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
          <PhotoStrip photos={attachments.photos} max={max} onFiles={attachments.addFiles} onRemove={attachments.remove} onRetry={attachments.retry} />
        )}
        {theirs > 0 && <p className="text-xs text-muted-foreground">The other person added {theirs} photo{theirs === 1 ? "" : "s"}.</p>}
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={attachments.uploading > 0}>
          {attachments.uploading > 0 ? "Uploading…" : "Done"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
