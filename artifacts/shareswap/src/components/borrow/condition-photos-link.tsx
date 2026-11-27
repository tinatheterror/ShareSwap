import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { conditionPhotosUrl } from "@/lib/condition-photos";
import { ConditionPhotosDialog } from "./condition-photos-dialog";

/** Under the request card of a borrow or rental, until the item is back: the optional pickup photos, kept as evidence for a later claim. */
export function ConditionPhotosLink({ request }: { request: { id: number; status: string; requestType: string } }) {
  const [open, setOpen] = useState(false);
  const eligible = (request.requestType === "BORROW" || request.requestType === "RENT")
    && ["ACCEPTED", "DEPOSIT_CONFIRMED", "IN_PROGRESS"].includes(request.status);
  // The status is part of the key so the answer is read again as soon as the request moves on.
  const { data } = useQuery<{ canAdd: boolean; max: number }>({
    queryKey: [conditionPhotosUrl(request.id), request.status],
    enabled: eligible,
    staleTime: 0,
  });
  if (!eligible || !data?.canAdd) return null;
  return (
    <>
      <div className="mt-2 flex flex-col items-center gap-1">
        <button type="button" className="text-xs text-primary hover:underline" onClick={() => setOpen(true)} data-testid="add-condition-photos">Add condition photos (optional)</button>
      </div>
      <ConditionPhotosDialog open={open} onOpenChange={setOpen} requestId={request.id} />
    </>
  );
}
