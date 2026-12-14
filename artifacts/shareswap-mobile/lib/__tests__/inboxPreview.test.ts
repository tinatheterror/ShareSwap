import { INBOX_EVENT_FALLBACK, inboxEventPreview } from "../inboxPreview";
import { depositConfirmedStamp, depositReleasedStamp } from "../depositCopy";

const CODE = /^[a-z0-9]+(_[a-z0-9]+)+$/;
const show = (previewEventType: string | null, extra: object = {}) => inboxEventPreview({ previewEventType, previewSentByMe: false, ...extra }, "Tina L.");

describe("inbox preview of a chat event: the chat stamp's wording", () => {
  test.each([
    ["request_accepted", "✅ Tina L. accepted the request"],
    ["request_declined", "❌ Tina L. declined the request"],
    ["request_cancelled", "🚫 Tina L. cancelled the request"],
    ["terms_accepted", "✅ Tina L. accepted the new terms"],
    ["terms_declined", "❌ Tina L. declined the new terms"],
    ["counter_proposed", "🔄 Tina L. proposed new terms"],
    ["handoff_confirmed", "🤝 Handoff confirmed"],
    ["extension_declined", "❌ Extension declined"],
  ])("%s", (type, words) => {
    expect(show(type)).toBe(words);
  });

  test("one's own action says You", () => {
    expect(inboxEventPreview({ previewEventType: "request_cancelled", previewSentByMe: true }, "Tina L.")).toBe("🚫 You cancelled the request");
    expect(inboxEventPreview({ previewEventType: "counter_proposed", previewSentByMe: true }, "Tina L.")).toBe("🔄 You proposed new terms");
  });

  test("deposit paid and refunded use the chat's deposit stamps", () => {
    expect(show("deposit_confirmed", { previewEventMeta: { mode: "refundable_charge" } })).toBe(depositConfirmedStamp({ mode: "refundable_charge" }));
    expect(show("deposit_confirmed", { previewEventMeta: { mode: "refundable_charge" } })).toBe("🔒 Deposit charged. Refunded after the item is returned.");
    const released = { depositMode: "refundable_charge", processingFeeRefunded: true };
    expect(show("deposit_released", { previewEventMeta: released })).toBe(depositReleasedStamp(released, false));
    expect(show("deposit_released", { previewEventMeta: released })).toContain("Deposit and processing fee refunded.");
    expect(show("deposit_released", { previewEventMeta: released, previewSentByMe: true })).toBe("✅ Deposit refunded.");
    const rentalReleased = { ...released, rentalFeeRefunded: true };
    expect(show("deposit_released", { previewEventMeta: rentalReleased })).toBe("✅ Rental fee, deposit and processing fee refunded. It may take 5–10 business days to show on your card.");
    expect(show("deposit_released", { previewEventMeta: rentalReleased, previewSentByMe: true })).toBe("✅ Rental fee and deposit refunded.");
    // A renter who cancelled keeps the processing fee: the rental fee and deposit came back.
    expect(show("deposit_released", { previewEventMeta: { depositMode: "refundable_charge", rentalFeeRefunded: true } })).toBe("✅ Rental fee and deposit refunded. It may take 5–10 business days to show on your card.");
  });

  test("extensions", () => {
    expect(show("extension_accepted", { previewEventMeta: { requestedEndDate: "2026-12-20T00:00:00.000Z" } })).toBe("✅ Extension accepted — new return date: Dec 20");
    expect(show("extension_accepted")).toBe("✅ Extension accepted");
    expect(show("extension_requested", { previewEventMeta: { days: 3 } })).toBe("⏳ Tina L. requested +3 days");
    expect(show("extension_requested", { previewEventMeta: { days: 1 }, previewSentByMe: true })).toBe("⏳ You requested +1 day");
  });

  test("a claim keeps the server's own wording, but never a code", () => {
    expect(show("claim_opened", { preview: "The owner opened a claim for Camping stove." })).toBe("The owner opened a claim for Camping stove.");
    expect(show("claim_resolved", { preview: "claim_resolved" })).toBe(INBOX_EVENT_FALLBACK);
  });

  test("an event with no wording, an unknown event or a missing type is the generic line, never a code", () => {
    expect(INBOX_EVENT_FALLBACK).toBe("New update on your request");
    for (const type of ["unknown", "request_expired", "return_confirmed", "some_future_event", "x"]) {
      expect(show(type, { preview: type })).toBe(INBOX_EVENT_FALLBACK);
    }
    expect(show("extension_requested")).toBe(INBOX_EVENT_FALLBACK);
  });

  test("no event type can show a code", () => {
    const types = ["request_accepted", "request_declined", "request_cancelled", "terms_accepted", "terms_declined", "counter_proposed", "handoff_confirmed",
      "deposit_confirmed", "deposit_released", "extension_accepted", "extension_declined", "extension_requested", "claim_opened", "claim_resolved", "unknown", "request_expired"];
    for (const type of types) for (const sent of [true, false]) {
      const out = inboxEventPreview({ previewEventType: type, previewSentByMe: sent, preview: type }, "Tina L.")!;
      expect(out).not.toMatch(CODE);
      expect(out.length).toBeGreaterThan(0);
    }
  });

  test("an ordinary message is left alone", () => {
    expect(show(null)).toBeNull();
    expect(inboxEventPreview({}, "Tina L.")).toBeNull();
  });
});
