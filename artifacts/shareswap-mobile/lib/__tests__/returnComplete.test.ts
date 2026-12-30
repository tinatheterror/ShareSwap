jest.mock("@/lib/api", () => ({ apiGet: jest.fn() }), { virtual: true });
jest.mock("@tanstack/react-query", () => ({ useQuery: jest.fn() }));

import { returnCompleteStamp } from "../depositCopy";
import { inboxEventPreview } from "../inboxPreview";
import { REFUND_PENDING_BADGE, REFUND_PENDING_SHORT, REFUND_PENDING_TEXT } from "../returnPin";

const BORROWER = {
  refunded: "✅ Return complete. Your deposit was refunded. It may take 5–10 business days to show on your card.",
  in_person: "✅ Return complete. Get your deposit back from the owner if you haven't already.",
};
const OWNER = {
  refunded: "✅ Return complete. The deposit was refunded to the borrower.",
  in_person: "✅ Return complete. Give the deposit back if you haven't already.",
};

describe("the Return complete line, per viewer (mobile)", () => {
  it("the borrower and the owner each see their own version", () => {
    expect(returnCompleteStamp("refunded", false)).toBe(BORROWER.refunded);
    expect(returnCompleteStamp("refunded", true)).toBe(OWNER.refunded);
    expect(returnCompleteStamp("in_person", false)).toBe(BORROWER.in_person);
    expect(returnCompleteStamp("in_person", true)).toBe(OWNER.in_person);
    expect(returnCompleteStamp("none", false)).toBe("✅ Return complete.");
    expect(returnCompleteStamp("none", true)).toBe("✅ Return complete.");
  });

  it("an older message with no deposit kind shows the neutral line, and nothing claims a condition", () => {
    expect(returnCompleteStamp(undefined, false)).toBe("✅ Return complete.");
    for (const kind of ["refunded", "in_person", "none"]) {
      for (const owner of [true, false]) expect(returnCompleteStamp(kind, owner)).not.toMatch(/condition/i);
    }
  });

  it("inbox previews use the same version for whoever is looking (the owner sent it)", () => {
    const meta = { previewEventMeta: { returnDeposit: "in_person" } };
    expect(inboxEventPreview({ previewEventType: "return_complete", previewSentByMe: false, ...meta }, "Tina L.")).toBe(BORROWER.in_person);
    expect(inboxEventPreview({ previewEventType: "return_complete", previewSentByMe: true, ...meta }, "Tina L.")).toBe(OWNER.in_person);
  });
});

describe("refund pending wording (mobile)", () => {
  it("does not promise when the money arrives", () => {
    expect(REFUND_PENDING_TEXT).toBe("Item returned. Your deposit refund will be sent when the owner confirms, or automatically after 48 hours, unless they report a problem. Banks can take 5–10 business days.");
    expect(REFUND_PENDING_SHORT).not.toMatch(/within 48 hours/);
    expect(REFUND_PENDING_BADGE).toBe("Refund pending");
  });
});
