import { AdminLayout } from "@/components/admin/admin-layout";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { formatMoney } from "@/lib/deposit-copy";
import { AlertTriangle, CheckCircle, Star, Package, User, DollarSign, Clock } from "lucide-react";
import { format } from "date-fns";
import { useState } from "react";
import { CardDisputes } from "@/components/admin/card-disputes";
import { ConditionPhotosEvidence } from "@/components/borrow/condition-photos-evidence";

interface Dispute {
  id: number;
  status: string;
  requestType: string;
  returnDisputeReason: string | null;
  returnDisputePhotoUrl: string | null;
  returnConditionNotes: string | null;
  returnConditionRating: number | null;
  trustDepositAmount: string | null;
  depositStatus: string | null;
  returnRequestedAt: string | null;
  returnConfirmedAt: string | null;
  itemName: string;
  itemImage: string | null;
  ownerName: string;
  borrowerName: string;
  ownerId: number;
  requesterId: number;
}
interface SecurityClaim {
  id: number; requestId: number; claimType: string; reason: string; evidence: string[]; borrowerResponse?: string | null; borrowerEvidence?: string[];
  requestedAmount: string; approvedAmount: string | null; status: string; settlementStatus: string | null;
  decisionReason: string | null; responseDeadlineAt: string | null; depositAmount: string | null;
  depositStatus: string | null;
  chargedAmount?: number | string | null; refundedAmount?: number | string | null; retainedAmount?: number | string | null;
}

function StarRating({ rating }: { rating: number | null }) {
  if (!rating) return <span className="text-muted-foreground text-sm">—</span>;
  return (
    <div className="flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((s) => (
        <Star
          key={s}
          className={`h-4 w-4 ${s <= rating ? "fill-amber-400 text-amber-400" : "text-gray-200"}`}
        />
      ))}
      <span className="ml-1 text-sm text-muted-foreground">{rating}/5</span>
    </div>
  );
}

export default function AdminDisputesPage() {
  const { toast } = useToast();
  const [resolving, setResolving] = useState<{ id: number } | null>(null);
  const [deciding, setDeciding] = useState<SecurityClaim | null>(null);
  const [decision, setDecision] = useState<"approve" | "reject">("approve");
  const [approvedAmount, setApprovedAmount] = useState("");
  const [decisionReason, setDecisionReason] = useState("");

  const { data: disputes = [], isLoading } = useQuery<Dispute[]>({
    queryKey: ["/api/admin/disputes"],
  });
  const { data: claims = [], isLoading: isLoadingClaims } = useQuery<SecurityClaim[]>({ queryKey: ["/api/admin/claims"] });
  const decisionMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/claims/${deciding!.id}/decision`, {
        decision, approvedAmount: decision === "approve" ? Number(approvedAmount) : undefined, reason: decisionReason,
      });
      if (!res.ok) throw new Error((await res.json()).error || "Could not record decision");
      return res.json();
    },
    onSuccess: () => { toast({ title: "Claim decision recorded", description: "Settlement remains a separate explicit step." }); queryClient.invalidateQueries({ queryKey: ["/api/admin/claims"] }); setDeciding(null); },
    onError: (e: Error) => toast({ title: "Could not decide claim", description: e.message, variant: "destructive" }),
  });
  const settleMutation = useMutation({
    mutationFn: async (id: number) => { const res = await apiRequest("POST", `/api/admin/claims/${id}/settle`, {}); if (!res.ok) throw new Error((await res.json()).error || "Could not settle claim"); return res.json(); },
    onSuccess: () => { toast({ title: "Claim resolution started", description: "The refundable remainder is being refunded to the borrower." }); queryClient.invalidateQueries({ queryKey: ["/api/admin/claims"] }); },
    onError: (e: Error) => toast({ title: "Settlement needs review", description: e.message, variant: "destructive" }),
  });

  const resolveMutation = useMutation({
    mutationFn: async ({ id }: { id: number }) => {
      const res = await apiRequest("POST", `/api/admin/disputes/${id}/resolve`, { decision: "borrower" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Could not resolve the dispute");
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Dispute resolved", description: "Deposit refunded or hold released for the borrower." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/disputes"] });
    },
    onError: (e: Error) => {
      toast({ title: "Failed to resolve dispute", description: e.message, variant: "destructive" });
    },
    onSettled: () => setResolving(null),
  });

  return (
    <AdminLayout>
      <div className="max-w-4xl mx-auto">
        <div className="flex items-center gap-3 mb-6">
          <AlertTriangle className="h-6 w-6 text-amber-500" />
          <div>
            <h1 className="text-2xl font-bold">Return Disputes</h1>
            <p className="text-sm text-muted-foreground">
              Review legacy disputes and dedicated security claims. Lateness never automatically charges a deposit; deposits are charged only when a claim is opened.
            </p>
          </div>
          <Badge className="ml-auto bg-amber-100 text-amber-800 text-sm">
            {disputes.length} open
          </Badge>
        </div>
        <CardDisputes />
        <section className="space-y-4 mb-8">
          <h2 className="font-semibold text-lg">Security claims</h2>
          {isLoadingClaims ? <div data-testid="claims-loading" className="text-sm text-muted-foreground">Loading claims…</div> : claims.length === 0 ? <Card><CardContent className="py-6 text-sm text-muted-foreground" data-testid="claims-empty">No security claims awaiting review.</CardContent></Card> : claims.map((claim) => {
            const deposit = Number(claim.depositAmount || 0);
            const canDecide = ["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW"].includes(claim.status);
            return <Card key={claim.id} data-testid={`claim-review-${claim.id}`} className="border-amber-200"><CardContent className="p-5 space-y-3">
              <div className="flex justify-between gap-2"><div><p className="font-semibold">Claim #{claim.id} · {claim.claimType.replaceAll("_", " ")}</p><p className="text-sm text-muted-foreground">Request #{claim.requestId}</p></div><Badge>{claim.status.replaceAll("_", " ")}</Badge></div>
              <p className="text-sm">{claim.reason}</p>
              {claim.evidence?.length > 0 && <p className="text-xs text-muted-foreground">Owner's evidence: {claim.evidence.join(", ")}</p>}
              {claim.borrowerResponse && <p className="text-xs text-muted-foreground" data-testid={`claim-borrower-response-${claim.id}`}>Borrower's response: {claim.borrowerResponse}</p>}
              <ConditionPhotosEvidence requestId={claim.requestId} admin testId={`claim-condition-photos-${claim.id}`} />
              {(claim.borrowerEvidence?.length ?? 0) > 0 && <p className="text-xs text-muted-foreground" data-testid={`claim-borrower-photos-${claim.id}`}>Borrower's photos: {claim.borrowerEvidence!.map((url, index) => <a key={url} className="mr-2 underline" href={url} target="_blank" rel="noreferrer">Photo {index + 1}</a>)}</p>}
              <div className="text-sm">Requested: <b>${Number(claim.requestedAmount).toFixed(2)}</b> · Security deposit: ${deposit.toFixed(2)} · Deposit state: {claim.depositStatus === "captured" ? "Charged (claim opened)" : claim.depositStatus === "authorized" || claim.depositStatus === "held" ? "Temporary hold" : claim.depositStatus === "released" ? "Hold released" : claim.depositStatus === "settled" ? "Claim resolved" : (claim.depositStatus || "unknown")}</div>
              {(claim.chargedAmount != null || claim.refundedAmount != null || claim.retainedAmount != null) && <p className="text-xs" data-testid={`claim-amounts-${claim.id}`}>Charged: <b>{formatMoney(claim.chargedAmount ?? (claim.depositStatus === "captured" ? deposit : 0))}</b> · Refunded: <b>{formatMoney(claim.refundedAmount ?? 0)}</b> · Retained: <b>{formatMoney(claim.retainedAmount ?? 0)}</b></p>}
              {claim.responseDeadlineAt && <p className="text-xs text-muted-foreground">Borrower response deadline: {format(new Date(claim.responseDeadlineAt), "MMM d, yyyy p")}</p>}
              <p className="text-xs text-muted-foreground">Settlement: {claim.settlementStatus || "not settled"}{["MANUAL_REVIEW", "EXPIRED_UNSECURED"].includes(claim.settlementStatus || "") && " — the deposit could not be confirmed as charged; manual review required."}</p>
              {claim.approvedAmount && <p className="text-sm">Amount to retain: <b>${Number(claim.approvedAmount).toFixed(2)}</b>{claim.decisionReason ? ` · ${claim.decisionReason}` : ""}</p>}
              <div className="flex flex-wrap gap-2">{canDecide && <Button data-testid={`button-decide-claim-${claim.id}`} onClick={() => { setDeciding(claim); setDecision("approve"); setApprovedAmount(claim.requestedAmount); setDecisionReason(""); }}>Review decision</Button>}{claim.status === "APPROVED" && <Button data-testid={`button-settle-claim-${claim.id}`} variant="outline" disabled={settleMutation.isPending} onClick={() => settleMutation.mutate(claim.id)}>Finalize refund of remainder</Button>}</div>
            </CardContent></Card>;
          })}
        </section>

        {isLoading && (
          <div className="space-y-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-48 rounded-xl bg-gray-200 animate-pulse" />
            ))}
          </div>
        )}

        {!isLoading && disputes.length === 0 && (
          <Card>
            <CardContent className="py-16 text-center">
              <CheckCircle className="h-12 w-12 text-teal-400 mx-auto mb-3" />
              <p className="font-semibold text-lg">No open disputes</p>
              <p className="text-muted-foreground text-sm mt-1">All return disputes have been resolved.</p>
            </CardContent>
          </Card>
        )}

        <div className="space-y-5">
          {disputes.map((d) => (
            <Card key={d.id} className="overflow-hidden border-amber-200">
              <div className="px-5 py-3 bg-amber-50 border-b border-amber-100 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-500" />
                  <span className="font-semibold text-sm text-amber-800">Damage dispute</span>
                  <Badge variant="outline" className="text-xs border-amber-300 text-amber-700">
                    #{d.id}
                  </Badge>
                </div>
                {d.returnConfirmedAt && (
                  <span className="text-xs text-muted-foreground flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    Reported {format(new Date(d.returnConfirmedAt), "MMM d, yyyy")}
                  </span>
                )}
              </div>

              <CardContent className="pt-5 pb-4 space-y-4">
                <div className="flex items-start gap-4">
                  {d.itemImage ? (
                    <img
                      src={d.itemImage}
                      alt={d.itemName}
                      className="w-16 h-16 rounded-lg object-cover border flex-shrink-0"
                    />
                  ) : (
                    <div className="w-16 h-16 rounded-lg bg-gray-100 flex items-center justify-center flex-shrink-0">
                      <Package className="h-6 w-6 text-gray-400" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-base">{d.itemName}</p>
                    <div className="mt-1 flex flex-wrap gap-3 text-sm text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <User className="h-3 w-3" />
                        <span className="font-medium text-foreground">Owner:</span> {d.ownerName}
                      </span>
                      <span className="flex items-center gap-1">
                        <User className="h-3 w-3" />
                        <span className="font-medium text-foreground">Borrower:</span> {d.borrowerName}
                      </span>
                    </div>
                    <div className="mt-2 flex items-center gap-4 flex-wrap">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-muted-foreground">Condition rating:</span>
                        <StarRating rating={d.returnConditionRating} />
                      </div>
                      {d.trustDepositAmount && (
                        <div className="flex items-center gap-1 text-sm">
                          <DollarSign className="h-3.5 w-3.5 text-muted-foreground" />
                          <span className="font-medium">${parseFloat(d.trustDepositAmount).toFixed(2)}</span>
                          <span className="text-muted-foreground">deposit</span>
                          <Badge
                            variant="outline"
                            className={`text-xs ml-1 ${
                              d.depositStatus === "disputed"
                                ? "border-amber-300 text-amber-700"
                                : "border-gray-300 text-gray-600"
                            }`}
                          >
                            {d.depositStatus ?? "unknown"}
                          </Badge>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-red-100 bg-red-50 px-4 py-3 space-y-2">
                  <p className="text-xs font-semibold text-red-700 uppercase tracking-wide">
                    Owner's damage report
                  </p>
                  <p className="text-sm text-red-900">
                    {d.returnDisputeReason || d.returnConditionNotes || (
                      <span className="italic text-muted-foreground">No description provided.</span>
                    )}
                  </p>
                  {d.returnDisputePhotoUrl && (
                    <div>
                      <p className="text-xs text-red-600 font-medium mb-1">Photo evidence:</p>
                      <a href={d.returnDisputePhotoUrl} target="_blank" rel="noopener noreferrer">
                        <img
                          src={d.returnDisputePhotoUrl}
                          alt="Damage evidence"
                          className="h-32 w-32 object-cover rounded-lg border border-red-200 hover:opacity-90 transition-opacity cursor-pointer"
                        />
                      </a>
                    </div>
                  )}
                </div>

                {d.returnConditionNotes && d.returnConditionNotes !== d.returnDisputeReason && (
                  <div className="rounded-lg border border-gray-100 bg-gray-50 px-4 py-3 space-y-1">
                    <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                      Additional notes
                    </p>
                    <p className="text-sm text-gray-700">{d.returnConditionNotes}</p>
                  </div>
                )}

                <div className="flex flex-col gap-2 pt-1 sm:flex-row">
                  <Button
                    className="flex-1 bg-green-600 hover:bg-green-700 text-white"
                    onClick={() => setResolving({ id: d.id })}
                    disabled={resolveMutation.isPending}
                  >
                    <CheckCircle className="h-4 w-4 mr-2" />
                    Refund / release to borrower
                  </Button>
                  <p className="flex-1 text-sm text-muted-foreground self-center" data-testid="text-award-via-claims">
                    Use the claims flow to award the deposit.
                  </p>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      <Dialog open={!!resolving} onOpenChange={(open) => !open && setResolving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Refund deposit to borrower?
            </DialogTitle>
            <DialogDescription>
              The borrower's security deposit will be refunded in full (or the temporary hold released if it was never charged). This confirms the item was returned in acceptable condition. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setResolving(null)}>
              Cancel
            </Button>
            <Button
              className="bg-green-600 hover:bg-green-700"
              onClick={() => resolving && resolveMutation.mutate(resolving)}
              disabled={resolveMutation.isPending}
            >
              {resolveMutation.isPending ? "Processing…" : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!deciding} onOpenChange={(open) => !open && setDeciding(null)}><DialogContent><DialogHeader><DialogTitle>Review claim #{deciding?.id}</DialogTitle><DialogDescription>The security deposit was charged when the claim was opened. Approving retains the amount below and refunds the remainder; rejecting refunds the full charged deposit.</DialogDescription></DialogHeader>
        <Label className="text-sm font-medium">Decision<select data-testid="select-claim-decision" className="mt-1 w-full h-10 border rounded px-2" value={decision} onChange={e => setDecision(e.target.value as "approve" | "reject")}><option value="approve">Approve — retain amount, refund remainder</option><option value="reject">Reject — refund full deposit</option></select></Label>
        {decision === "approve" && <Label className="text-sm font-medium">Amount to retain (maximum ${Number(deciding?.depositAmount || 0).toFixed(2)})<Input data-testid="input-approved-amount" type="number" min="0.01" max={Number(deciding?.depositAmount || 0)} step="0.01" value={approvedAmount} onChange={e => setApprovedAmount(e.target.value)} /></Label>}
        <Label className="text-sm font-medium">Decision reason<Textarea data-testid="input-decision-reason" value={decisionReason} onChange={e => setDecisionReason(e.target.value)} /></Label>
        <DialogFooter><Button variant="outline" onClick={() => setDeciding(null)}>Cancel</Button><Button data-testid="button-confirm-claim-decision" disabled={!decisionReason.trim() || (decision === "approve" && (!approvedAmount || Number(approvedAmount) > Number(deciding?.depositAmount || 0))) || decisionMutation.isPending} onClick={() => decisionMutation.mutate()}>{decisionMutation.isPending ? "Saving…" : "Record decision"}</Button></DialogFooter></DialogContent></Dialog>
    </AdminLayout>
  );
}
