import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";

interface Report {
  id: number;
  stage: string;
  transactionType: string;
  status: string;
  openedBy: string;
  openedAt: string;
  statements: { userId: number; by: string; reason: string; details: string; at: string; photos: string[] }[];
}
interface Response {
  disputes: Report[];
  conditionPhotos: { id: number; by: string; url: string; at: string }[];
}

/** Reports made with the report-a-problem form: each side's reason, details and photos, and the pickup "before" photos. Photos are private files (admin session). */
export function ProblemReportsAdmin({ requestId }: { requestId: number }) {
  const { data } = useQuery<Response>({ queryKey: [`/api/admin/requests/${requestId}/problem-reports`], staleTime: 30_000 });
  if (!data || (data.disputes.length === 0 && data.conditionPhotos.length === 0)) return null;
  return (
    <div className="space-y-2" data-testid={`problem-reports-${requestId}`}>
      {data.disputes.map((d) => (
        <div key={d.id} className="rounded-md border bg-muted/30 p-2 text-sm space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Problem report · {d.stage} · {d.status} · opened by {d.openedBy}, {format(new Date(d.openedAt), "MMM d h:mm a")}
          </p>
          {d.statements.map((s) => (
            <div key={s.userId} className="space-y-1">
              <p><span className="font-medium">{s.by}:</span> {s.reason} — {s.details}</p>
              {s.photos.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {s.photos.map((url) => (
                    <a key={url} href={url} target="_blank" rel="noopener noreferrer"><img src={url} alt="Report evidence" className="h-20 w-20 rounded-md border object-cover" /></a>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
      {data.conditionPhotos.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Condition photos from pickup</p>
          <div className="flex flex-wrap gap-2">
            {data.conditionPhotos.map((p) => (
              <a key={p.id} href={p.url} target="_blank" rel="noopener noreferrer" title={`${p.by}, ${format(new Date(p.at), "MMM d h:mm a")}`}>
                <img src={p.url} alt="Condition at pickup" className="h-20 w-20 rounded-md border object-cover" />
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
