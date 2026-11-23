import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest } from "@/lib/queryClient";
import { REPORT_DETAILS_MAX, REPORT_DETAILS_MIN, REPORT_PHOTOS_MAX, problemReportUrl, type ReportReason } from "@/lib/problem-report";
import { PhotoStrip, usePhotoAttachments } from "./photo-attachments";

interface Props {
  open: boolean;
  /** Cancel, or the dialog's own close. Nothing is created by closing. */
  onOpenChange: (open: boolean) => void;
  /** The report was saved. The parent closes the dialog and shows "Dispute opened". */
  onSubmitted: (result: { joined: boolean }) => void;
  requestId: number;
  /** One shared form: what differs per type and stage is only this list (it comes from the server). */
  reasons: ReportReason[];
  /** swap | loan | rental, for the confirmation text. */
  noun: string;
  /** "report" opens the dispute; "respond" adds this person's side to the one already open. */
  mode?: "report" | "respond";
}

/**
 * "Report a problem": reason (required), details (required, 10+ characters), up to 5 photos, then a confirmation step. Nothing is
 * created until "Submit report". Cancel closes without a trace; "Go back" from the confirmation keeps everything typed and uploaded.
 */
export function ProblemReportDialog({ open, onOpenChange, onSubmitted, requestId, reasons, noun, mode = "report" }: Props) {
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [reason, setReason] = useState<string | null>(null);
  const [details, setDetails] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const attachments = usePhotoAttachments({ max: REPORT_PHOTOS_MAX, uploadUrl: `${problemReportUrl(requestId)}/photos` });
  const { reset } = attachments;

  // A fresh form every time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setStep("form");
    setReason(null);
    setDetails("");
    setError(null);
    setSubmitting(false);
    submittingRef.current = false;
    reset();
  }, [open, reset]);

  const picked = reasons.find((r) => r.key === reason) ?? null;
  const detailsOk = details.trim().length >= REPORT_DETAILS_MIN;
  const canContinue = !!picked && detailsOk && attachments.uploading === 0 && attachments.failed === 0 && !submitting;
  const respond = mode === "respond";

  const submit = async () => {
    if (submittingRef.current || !picked) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiRequest("POST", problemReportUrl(requestId), {
        reason: picked.key,
        details: details.trim(),
        photoIds: attachments.photos.filter((p) => p.status === "done").map((p) => String(p.remoteId)),
      });
      const body = await res.json().catch(() => ({}));
      onSubmitted({ joined: !!body?.joined });
    } catch (err: any) {
      // Keep the form exactly as it is so nothing has to be typed or uploaded again.
      setError(err?.message || "We couldn't submit your report. Please try again.");
      setStep("form");
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!submitting) onOpenChange(next); }}>
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
        {step === "confirm" ? (
          <>
            <DialogHeader>
              <DialogTitle>Submit report?</DialogTitle>
              <DialogDescription>
                {respond
                  ? "This adds your side to the report. Both sides will be reviewed."
                  : `This will pause this ${noun} until both sides are reviewed.`}
              </DialogDescription>
            </DialogHeader>
            <div className="rounded-lg border bg-muted/50 p-3 text-sm space-y-1">
              <p className="font-medium">{picked?.label}</p>
              <p className="text-muted-foreground whitespace-pre-wrap line-clamp-4">{details.trim()}</p>
              {attachments.photos.length > 0 && (
                <p className="text-xs text-muted-foreground">{attachments.photos.length} photo{attachments.photos.length === 1 ? "" : "s"} attached</p>
              )}
            </div>
            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            <div className="flex gap-3">
              <Button variant="outline" className="flex-1" onClick={() => setStep("form")} disabled={submitting}>Go back</Button>
              <Button variant="destructive" className="flex-1" onClick={submit} disabled={submitting} data-testid="submit-report">
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Submit report"}
              </Button>
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{respond ? "Add your side" : "Report a problem"}</DialogTitle>
              <DialogDescription>{respond ? "Tell us what happened from your side." : "Tell us what went wrong. Nothing is sent until you confirm."}</DialogDescription>
            </DialogHeader>
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium mb-1.5">What went wrong?</legend>
              {reasons.map((r) => (
                <label key={r.key} className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm cursor-pointer ${reason === r.key ? "border-red-500 bg-red-50 text-red-800" : "border-border"}`}>
                  <input type="radio" name="problem-reason" value={r.key} checked={reason === r.key} onChange={() => setReason(r.key)} className="accent-red-600" />
                  {r.label}
                </label>
              ))}
            </fieldset>
            <div className="space-y-1.5">
              <label htmlFor="problem-details" className="text-sm font-medium">Details</label>
              <Textarea id="problem-details" value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Tell us what happened" rows={4} maxLength={REPORT_DETAILS_MAX} />
              {details.length > 0 && !detailsOk && <p className="text-xs text-muted-foreground">Add a little more (at least {REPORT_DETAILS_MIN} characters).</p>}
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Photos (optional)</p>
              {picked?.photosHelp && <p className="text-xs text-amber-700">Photos help us resolve this faster.</p>}
              <PhotoStrip photos={attachments.photos} max={REPORT_PHOTOS_MAX} onFiles={attachments.addFiles} onRemove={attachments.remove} onRetry={attachments.retry} />
              {attachments.failed > 0 && <p className="text-xs text-red-600">A photo didn't upload. Retry it or remove it.</p>}
            </div>
            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            <div className="flex gap-3">
              <Button variant="outline" className="flex-1" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button variant="destructive" className="flex-1" disabled={!canContinue} onClick={() => { setError(null); setStep("confirm"); }} data-testid="continue-report">
                {attachments.uploading > 0 ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Uploading…</> : "Continue"}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
