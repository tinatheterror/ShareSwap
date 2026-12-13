/** An inbox row whose last message is a request event ("request_cancelled") says what happened, worded like the chat stamp. null: show the message. */
export function inboxEventPreview(item: { previewEventType?: string | null; previewSentByMe?: boolean | null }, partnerName: string): string | null {
  if (item.previewEventType === "request_cancelled") return `🚫 ${item.previewSentByMe ? "You" : partnerName} cancelled the request`;
  return null;
}
