import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiRequest } from "@/lib/queryClient";
import { extensionPriceLine, type ExtensionQuote } from "@/lib/extension-price";

/**
 * "Need more time?": the renter or borrower picks 1-3 extra days. A rental extension is paid, so the price is shown before sending
 * ("2 extra days: $20 + $1.15 fee. You'll only be charged if the owner accepts."); a borrow extension is free and shows none.
 */
export function ExtensionDialog({ open, onClose, requestId, requestType, currentEndDate, itemName, isPending, onRequest }: {
  open: boolean;
  onClose: () => void;
  requestId: number;
  requestType: string;
  currentEndDate: string | null;
  itemName: string;
  isPending: boolean;
  onRequest: (days: 1 | 2 | 3) => void;
}) {
  const [days, setDays] = useState<1 | 2 | 3 | null>(null);
  useEffect(() => { if (open) setDays(null); }, [open]);
  const paid = requestType === "RENT";
  const { data } = useQuery<{ paid: boolean; quotes: ExtensionQuote[] }>({
    queryKey: [`/api/requests/${requestId}/extension-quote`],
    queryFn: async () => (await apiRequest("GET", `/api/requests/${requestId}/extension-quote`)).json(),
    enabled: open && paid,
  });
  const quotes = paid && data?.paid ? data.quotes : null;
  const quote = days && quotes ? quotes.find((q) => q.days === days) ?? null : null;
  const newEnd = days && currentEndDate ? new Date(Math.max(new Date(currentEndDate).getTime(), Date.now()) + days * 86_400_000) : null;
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Need a bit more time?</DialogTitle>
          <DialogDescription>
            Choose up to 3 extra days for "{itemName}". The owner will be notified, and your request counts as advance notice if you return late.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          {([1, 2, 3] as const).map((d) => (
            <Button key={d} type="button" variant={days === d ? "default" : "outline"} className="flex-1" data-testid={`extension-days-${d}`} onClick={() => setDays(d)}>
              +{d} {d === 1 ? "day" : "days"}
            </Button>
          ))}
        </div>
        {newEnd && <p className="text-sm text-muted-foreground">New return date: <span className="font-semibold text-foreground">{format(newEnd, "MMM d")}</span></p>}
        {paid && (
          <p className="text-sm" data-testid="extension-price">
            {quote ? extensionPriceLine(quote) : "Pick the extra days to see the price. You'll only be charged if the owner accepts."}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button data-testid="button-request-extension" disabled={!days || isPending || (paid && !quote)} onClick={() => days && onRequest(days)}>
            {isPending ? "Sending…" : "Request extension"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
