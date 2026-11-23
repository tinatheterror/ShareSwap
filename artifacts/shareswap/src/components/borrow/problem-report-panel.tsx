import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { problemReportUrl, type ProblemReportState } from "@/lib/problem-report";
import { ConditionPhotosDialog } from "./condition-photos-dialog";
import { ProblemReportDialog } from "./problem-report-dialog";

const MODAL_CLOSE_MS = 350;

function useProblemReport(requestId: number, status: string, requestType: string) {
  return useQuery<ProblemReportState>({
    // The status is part of the key so the state is read again as soon as the request moves on.
    queryKey: [problemReportUrl(requestId), status],
    enabled: requestType !== "GIFT",
    staleTime: 0,
    refetchInterval: 10000,
  });
}

interface PanelProps {
  request: { id: number; status: string; requestType: string };
  /**
   * Set by the chat when another dialog (the handoff code dialog) asked for the report form. The panel opens the form after
   * that dialog has had time to finish closing: no dialog opens while another is closing.
   */
  openRequested?: boolean;
  onOpenHandled?: () => void;
}

/**
 * Under the request card: "Under review" while a dispute is open; for the person who has not answered, the banner "A problem was
 * reported. Add your side." (opens the same form); once answered, "Your response was submitted". Before any report, the "Report a
 * problem" link at the return stage (the handoff/pickup one lives in the handoff dialog) and the optional pickup photos.
 */
export function ProblemReportPanel({ request, openRequested, onOpenHandled }: PanelProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data: state } = useProblemReport(request.id, request.status, request.requestType);
  const [formOpen, setFormOpen] = useState(false);
  const [mode, setMode] = useState<"report" | "respond">("report");
  const [photosOpen, setPhotosOpen] = useState(false);

  useEffect(() => {
    if (!openRequested) return;
    const timer = setTimeout(() => {
      setMode("report");
      setFormOpen(true);
      onOpenHandled?.();
    }, MODAL_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [openRequested, onOpenHandled]);

  if (!state?.supported) return null;

  const dispute = state.dispute;
  const showReport = !dispute && state.canReport && state.stage === "return";
  const showPhotos = !dispute && !!state.conditionPhotos?.canAdd;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["/api/requests"] });
    void queryClient.invalidateQueries({ queryKey: [problemReportUrl(request.id)] });
    void queryClient.invalidateQueries({ queryKey: [`/api/requests/${request.id}/lifecycle`] });
  };

  return (
    <>
      {dispute && (
        <div className="mt-2 space-y-2 rounded-xl border border-orange-200 bg-orange-50 px-3 py-2.5" data-testid="problem-report-banner">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-orange-700"><AlertTriangle className="h-3.5 w-3.5" />Under review</p>
          {dispute.canRespond ? (
            <button
              type="button"
              onClick={() => { setMode("respond"); setFormOpen(true); }}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-orange-300 bg-white px-3 py-2 text-left text-sm text-orange-900"
              data-testid="add-your-side"
            >
              A problem was reported. Add your side.
              <ChevronRight className="h-4 w-4 shrink-0" />
            </button>
          ) : (
            <p className="text-sm text-muted-foreground">Your response was submitted</p>
          )}
        </div>
      )}
      {(showReport || showPhotos) && (
        <div className="mt-2 flex flex-col items-center gap-1">
          {showPhotos && (
            <button type="button" className="text-xs text-primary hover:underline" onClick={() => setPhotosOpen(true)}>Add condition photos (optional)</button>
          )}
          {showReport && (
            <button type="button" className="text-xs text-red-500 hover:text-red-600 hover:underline" onClick={() => { setMode("report"); setFormOpen(true); }} data-testid="report-problem">
              Report a problem
            </button>
          )}
        </div>
      )}
      <ProblemReportDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        requestId={request.id}
        reasons={state.reasons}
        noun={state.noun ?? "transaction"}
        mode={mode}
        onSubmitted={(result) => {
          setFormOpen(false);
          refresh();
          toast(result.joined
            ? { title: "Your response was submitted", description: "Both sides will be reviewed." }
            : { title: "Dispute opened", description: "We've paused this transaction while both sides are reviewed.", variant: "destructive" });
        }}
      />
      {state.conditionPhotos && <ConditionPhotosDialog open={photosOpen} onOpenChange={setPhotosOpen} requestId={request.id} />}
    </>
  );
}

/**
 * The old "describe the disagreement" box, for a request put in HANDOFF_DISPUTED before the report form existed. A dispute opened
 * with the form is handled by the panel above instead, so this renders nothing for it.
 */
export function LegacyDisputeFallback({ request, children }: { request: { id: number; status: string; requestType: string }; children: ReactNode }) {
  const { data: state, isLoading } = useProblemReport(request.id, request.status, request.requestType);
  if (isLoading || state?.dispute) return null;
  return <>{children}</>;
}
