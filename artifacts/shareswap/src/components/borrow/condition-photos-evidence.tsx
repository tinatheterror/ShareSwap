import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { apiRequest } from "@/lib/queryClient";
import { conditionPhotosUrl } from "@/lib/condition-photos";

export interface ConditionPhotoEvidence {
  id: number;
  url: string;
  mine?: boolean;
  by: "owner" | "requester";
  byName: string | null;
  stage: "pickup";
  at: string | null;
}

const WHO = { owner: "Owner", requester: "Borrower" } as const;

/**
 * The pickup condition photos kept with a request, shown next to a claim's other evidence: a labelled row of thumbnails (who added them,
 * the stage, the date). Hidden when there are none. The files are private: only the request's two people and admins can open them.
 * `admin` reads the admin endpoint (an admin is not one of the two people).
 */
export function ConditionPhotosEvidence({ requestId, admin = false, testId }: { requestId: number; admin?: boolean; testId?: string }) {
  const url = admin ? `/api/admin/requests/${requestId}/condition-photos` : conditionPhotosUrl(requestId);
  const { data } = useQuery<{ photos: ConditionPhotoEvidence[] }>({
    queryKey: [url],
    staleTime: 30_000,
    queryFn: async () => {
      const res = await apiRequest("GET", url);
      if (!res.ok) throw new Error("Could not load the condition photos");
      return res.json();
    },
  });
  const photos = data?.photos ?? [];
  if (photos.length === 0) return null;
  return (
    <div data-testid={testId ?? `condition-photos-${requestId}`} className="space-y-1">
      <p className="text-xs font-semibold">Condition photos <span className="font-normal text-muted-foreground">({photos.length})</span></p>
      <div className="flex flex-wrap gap-2">
        {photos.map((photo) => (
          <a key={photo.id} href={photo.url} target="_blank" rel="noreferrer" className="block" data-testid={`condition-photo-${photo.id}`}
            title={`${photo.mine ? "You" : photo.byName || WHO[photo.by]} · pickup${photo.at ? ` · ${format(new Date(photo.at), "MMM d, yyyy")}` : ""}`}>
            <img src={photo.url} alt={`Condition photo added by the ${WHO[photo.by].toLowerCase()} at pickup`} className="h-14 w-14 rounded-md border object-cover" />
            <span className="mt-0.5 block text-[10px] leading-tight text-muted-foreground">{photo.mine ? "You" : WHO[photo.by]} · pickup{photo.at ? ` · ${format(new Date(photo.at), "MMM d")}` : ""}</span>
          </a>
        ))}
      </div>
    </div>
  );
}
