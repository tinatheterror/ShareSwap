import { describe, expect, it } from "vitest";
import { returnCompleteLabel } from "./deposit-copy";
import { inboxEventPreview } from "./inbox-preview";
import { completeRefundLine } from "./admin-complete-copy";
import { refundPendingOr, REFUND_PENDING_BADGE, REFUND_PENDING_TEXT, REFUND_PENDING_SHORT } from "./return-pin";

const BORROWER = {
  refunded: "✅ Return complete. Your deposit was refunded. It may take 5–10 business days to show on your card.",
  in_person: "✅ Return complete. Get your deposit back from the owner if you haven't already.",
};
const OWNER = {
  refunded: "✅ Return complete. The deposit was refunded to the borrower.",
  in_person: "✅ Return complete. Give the deposit back if you haven't already.",
};

describe("the Return complete line, per viewer (web)", () => {
  it("the borrower and the owner each see their own version", () => {
    expect(returnCompleteLabel("refunded", false)).toBe(BORROWER.refunded);
    expect(returnCompleteLabel("refunded", true)).toBe(OWNER.refunded);
    expect(returnCompleteLabel("in_person", false)).toBe(BORROWER.in_person);
    expect(returnCompleteLabel("in_person", true)).toBe(OWNER.in_person);
    expect(returnCompleteLabel("none", false)).toBe("✅ Return complete.");
    expect(returnCompleteLabel("none", true)).toBe("✅ Return complete.");
  });
  it("an older message with no deposit kind shows the neutral line, and nothing claims a condition", () => {
    expect(returnCompleteLabel(undefined, false)).toBe("✅ Return complete.");
    for (const kind of ["refunded", "in_person", "none"]) for (const owner of [true, false]) expect(returnCompleteLabel(kind, owner)).not.toMatch(/condition/i);
  });
  it("inbox previews use the same version for whoever is looking (the owner sent it)", () => {
    const meta = { previewEventMeta: { returnDeposit: "refunded" } };
    expect(inboxEventPreview({ previewEventType: "return_complete", previewSentByMe: false, ...meta }, "Tina L.")).toBe(BORROWER.refunded);
    expect(inboxEventPreview({ previewEventType: "return_complete", previewSentByMe: true, ...meta }, "Tina L.")).toBe(OWNER.refunded);
  });
});

describe("refund pending wording (web)", () => {
  it("uses the new wording only for a Return PIN return with an in-app deposit", () => {
    expect(refundPendingOr({ refundPending: true }, "new", "old")).toBe("new");
    expect(refundPendingOr({ refundPending: false }, "new", "old")).toBe("old");
    expect(refundPendingOr(null, "new", "old")).toBe("old");
  });
  it("does not promise when the money arrives", () => {
    expect(REFUND_PENDING_TEXT).toBe("Item returned. Your deposit refund will be sent when the owner confirms, or automatically after 48 hours, unless they report a problem. Banks can take 5–10 business days.");
    expect(REFUND_PENDING_SHORT).not.toMatch(/within 48 hours/);
    expect(REFUND_PENDING_BADGE).toBe("Refund pending");
  });
});

describe("Admin Complete says what will be refunded before the admin confirms", () => {
  it("names the deposit and says the fee stays", () => {
    expect(completeRefundLine({ depositMethod: "in_app", depositMode: "refundable_charge", depositPaymentIntentId: "pi_1", trustDepositAmount: "100.00" }))
      .toBe("Will refund the $100.00 deposit to the borrower's card. The processing fee (and any rental fee) is kept.");
  });
  it("covers a hold, an in-person deposit and no deposit", () => {
    expect(completeRefundLine({ depositMethod: "in_app", depositMode: "authorization", depositPaymentIntentId: "pi_1" })).toMatch(/hold will be released/);
    expect(completeRefundLine({ depositMethod: "in_person", trustDepositAmount: "50" })).toMatch(/paid in person/);
    expect(completeRefundLine({ depositMethod: "in_app" })).toMatch(/no deposit was paid in the app/);
  });
});
