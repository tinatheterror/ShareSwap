import { formatCalendarDate } from "@/lib/utils";
import { depositConfirmedStampLabel, depositReleasedStampLabel, returnCompleteLabel } from "@/lib/deposit-copy";

/**
 * An inbox row whose last message is a chat event says what happened, worded exactly like that event's chat stamp (chat-widget.tsx), so the
 * row and the chat agree. Nothing here ever returns an internal event code: an event with no wording (or an unknown one) reads
 * "New update on your request". Returns null when the last message is not an event: the row shows the message.
 */
export const INBOX_EVENT_FALLBACK = "New update on your request";

export type InboxEventItem = {
  previewEventType?: string | null;
  previewSentByMe?: boolean | null;
  previewEventMeta?: Record<string, unknown> | null;
  preview?: string | null;
};

/** An internal event code ("request_cancelled") rather than words. */
const isRawCode = (text: string | null | undefined) => !text || /^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(text.trim());

export function inboxEventPreview(item: InboxEventItem, partnerName: string): string | null {
  const type = item.previewEventType;
  if (!type) return null;
  const iActor = item.previewSentByMe === true;
  const actor = iActor ? "You" : partnerName;
  const meta = (item.previewEventMeta ?? {}) as Record<string, any>;
  const words = (() => {
    switch (type) {
      case "request_accepted": return `✅ ${actor} accepted the request`;
      case "request_declined": return `❌ ${actor} declined the request`;
      case "request_cancelled": return `🚫 ${actor} cancelled the request`;
      case "terms_accepted": return `✅ ${actor} accepted the new terms`;
      case "terms_declined": return `❌ ${actor} declined the new terms`;
      case "counter_proposed": return `🔄 ${actor} proposed new terms`;
      case "handoff_confirmed": return "🤝 Handoff confirmed";
      case "deposit_confirmed": return depositConfirmedStampLabel({ mode: meta.mode, refundable: meta.refundable === true });
      case "deposit_released":
        return depositReleasedStampLabel({ depositMode: meta.depositMode, amount: meta.amount, processingFeeRefunded: meta.processingFeeRefunded === true, rentalFeeRefunded: meta.rentalFeeRefunded === true, isOwnerView: iActor });
      case "return_complete": return returnCompleteLabel(meta.returnDeposit, iActor);
      case "extension_accepted": {
        const date = meta.requestedEndDate ? formatCalendarDate(meta.requestedEndDate, "MMM d, yyyy") : null;
        return `✅ Extension accepted${date && date !== "–" ? ` — new return date: ${date}` : ""}`;
      }
      case "extension_declined": return "❌ Extension declined";
      case "extension_requested": {
        const days = Number(meta.days);
        return days > 0 ? `⏳ ${iActor ? "You requested" : `${partnerName} requested`} +${days} day${days !== 1 ? "s" : ""}` : null;
      }
      // A claim's chat card is the server's own copy, kept as the message text.
      case "claim_opened":
      case "claim_resolved": return isRawCode(item.preview) ? null : (item.preview as string);
      default: return null;
    }
  })();
  return words && !isRawCode(words) ? words : INBOX_EVENT_FALLBACK;
}
