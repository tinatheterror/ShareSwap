import {
  KEEP_BOOKING,
  cancelAction,
  cancelDialog,
  cancelNoticeFor,
  cancelToast,
  depositPlaced,
  interpretCancelError,
  interpretCancelSuccess,
  isServerDecidedCancel,
  refundBannerFromChat,
  submitCancel,
  type CancelRole,
} from "@workspace/api-client-react/cancel-flow";

const TYPES = ["BORROW", "RENT", "SWAP", "GIFT"];
const STATUSES = ["PENDING", "ACCEPTED", "DEPOSIT_CONFIRMED", "IN_PROGRESS", "COMPLETED", "CANCELLED", "EXPIRED"];
const ROLES: CancelRole[] = ["requester", "owner"];

describe("cancel flow: who sees a Cancel button, and what it does", () => {
  it("BORROW and RENT ask first for the requester (pending, accepted, deposit in place)", () => {
    for (const requestType of ["BORROW", "RENT"]) {
      for (const status of ["PENDING", "ACCEPTED", "DEPOSIT_CONFIRMED"]) {
        expect(cancelAction({ requestType, status, role: "requester" })).toBe("confirm");
      }
      for (const status of ["IN_PROGRESS", "COMPLETED", "CANCELLED", "EXPIRED"]) {
        expect(cancelAction({ requestType, status, role: "requester" })).toBe("none");
      }
    }
  });

  it("owners can cancel an accepted BORROW or RENT (option a), never a pending one (they decline it)", () => {
    for (const requestType of ["BORROW", "RENT"]) {
      expect(cancelAction({ requestType, status: "ACCEPTED", role: "owner" })).toBe("confirm");
      expect(cancelAction({ requestType, status: "DEPOSIT_CONFIRMED", role: "owner" })).toBe("confirm");
      expect(cancelAction({ requestType, status: "PENDING", role: "owner" })).toBe("none");
      expect(cancelAction({ requestType, status: "IN_PROGRESS", role: "owner" })).toBe("none");
    }
  });

  it("SWAP and GIFT keep a confirmation, and an owner can cancel an accepted SWAP or GIFT", () => {
    expect(cancelAction({ requestType: "GIFT", status: "ACCEPTED", role: "owner" })).toBe("confirm");
    expect(cancelAction({ requestType: "GIFT", status: "PENDING", role: "owner" })).toBe("none");
    expect(cancelAction({ requestType: "SWAP", status: "ACCEPTED", role: "owner" })).toBe("confirm");
    expect(cancelAction({ requestType: "SWAP", status: "PENDING", role: "owner" })).toBe("none");
    expect(cancelAction({ requestType: "SWAP", status: "IN_PROGRESS", role: "owner" })).toBe("none");
    for (const requestType of ["SWAP", "GIFT"]) {
      expect(cancelAction({ requestType, status: "ACCEPTED", role: "requester" })).toBe("confirm");
      expect(cancelAction({ requestType, status: "DEPOSIT_CONFIRMED", role: "requester" })).toBe("confirm");
      expect(cancelAction({ requestType, status: "PENDING", role: "requester" })).toBe("direct");
    }
  });

  it("a SWAP or GIFT cannot be cancelled once either person has confirmed the handoff, but a pending one can still be withdrawn", () => {
    for (const requestType of ["SWAP", "GIFT"]) {
      for (const role of ["owner", "requester"] as const) {
        expect(cancelAction({ requestType, status: "ACCEPTED", role, handoffConfirmed: false })).toBe("confirm");
        expect(cancelAction({ requestType, status: "ACCEPTED", role, handoffConfirmed: true })).toBe("none");
      }
      expect(cancelAction({ requestType, status: "PENDING", role: "requester", handoffConfirmed: true })).toBe("direct");
    }
    // BORROW and RENT are not affected by the flag.
    expect(cancelAction({ requestType: "BORROW", status: "ACCEPTED", role: "owner", handoffConfirmed: true })).toBe("confirm");
  });

  it("only BORROW and RENT are decided by the server", () => {
    expect(TYPES.filter(isServerDecidedCancel)).toEqual(["BORROW", "RENT"]);
  });
});

describe("cancel flow: dialogs", () => {
  it("a paid BORROW or RENT says what is refunded, never a penalty for the requester", () => {
    for (const requestType of ["BORROW", "RENT"]) {
      for (const platform of ["web", "mobile"] as const) {
        const requester = cancelDialog({ requestType, status: "DEPOSIT_CONFIRMED", role: "requester", depositPlaced: true }, platform)!;
        expect(requester.title).toBe("Cancel this booking?");
        expect(requester.message).toBe("Any deposit hold is released and everything you paid is refunded, except the processing fee if one was charged.");
        expect(requester.keepLabel).toBe(KEEP_BOOKING);
        expect(requester.confirmLabel).toBe("Cancel");
        expect(requester.primary).toBe("confirm");
        expect(JSON.stringify(requester)).not.toMatch(/penalt|Trust Score/i);

        const owner = cancelDialog({ requestType, status: "DEPOSIT_CONFIRMED", role: "owner", depositPlaced: true }, platform)!;
        expect(owner.title).toBe("Cancel this request?");
        expect(owner.message).toBe("The borrower will get a full refund.");
      }
      // Nothing to confirm when there is no Cancel button.
      for (const status of ["IN_PROGRESS", "COMPLETED", "CANCELLED", "EXPIRED"]) {
        expect(cancelDialog({ requestType, status, role: "requester" }, "web")).toBeNull();
      }
    }
  });

  it("with no in-app deposit paid, a BORROW or RENT asks only \"Cancel this booking?\" with Keep booking and Cancel, and no body text", () => {
    const only = { title: "Cancel this booking?", message: "", keepLabel: "Keep booking", confirmLabel: "Cancel", primary: "confirm" };
    const mismatches: string[] = [];
    for (const requestType of ["BORROW", "RENT"]) {
      for (const platform of ["web", "mobile"] as const) {
        for (const role of ["requester", "owner"] as CancelRole[]) {
          for (const status of ["PENDING", "ACCEPTED", "DEPOSIT_CONFIRMED"]) {
            if (role === "owner" && status === "PENDING") continue; // an owner declines a pending request, there is no cancel
            for (const placed of [undefined, false]) {
              // DEPOSIT_CONFIRMED with nothing said about the deposit counts as paid; an in-person one says so with depositPlaced: false.
              if (placed === undefined && status === "DEPOSIT_CONFIRMED") continue;
              const spec = cancelDialog({ requestType, status, role, depositPlaced: placed }, platform);
              if (JSON.stringify(spec) !== JSON.stringify(only)) mismatches.push(`${requestType}/${status}/${role}/${platform}/${placed}`);
            }
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("the owner's trust-point line only appears once the in-app deposit is paid", () => {
    for (const requestType of ["BORROW", "RENT"]) {
      expect(cancelDialog({ requestType, status: "ACCEPTED", role: "owner", depositPlaced: false }, "web")).not.toHaveProperty("hint");
      expect(cancelDialog({ requestType, status: "DEPOSIT_CONFIRMED", role: "owner", depositPlaced: true }, "web")).toHaveProperty("hint");
    }
  });

  it('"Cancel this gift?" appears for an owner\'s accepted GIFT and nowhere else', () => {
    const hits: string[] = [];
    for (const requestType of TYPES) {
      for (const status of STATUSES) {
        for (const role of ROLES) {
          for (const platform of ["web", "mobile"] as const) {
            const spec = cancelDialog({ requestType, status, role }, platform);
            if (spec?.title === "Cancel this gift?") hits.push(`${requestType}/${status}/${role}/${platform}`);
          }
        }
      }
    }
    expect(hits).toEqual(["GIFT/ACCEPTED/owner/mobile"]);
  });

  it("an owner cancelling an accepted SWAP is asked first, with no penalty warning", () => {
    for (const platform of ["mobile", "web"] as const) {
      expect(cancelDialog({ requestType: "SWAP", status: "ACCEPTED", role: "owner" }, platform)).toMatchObject({
        title: "Cancel this swap?",
        message: "",
        keepLabel: "Keep swap",
        confirmLabel: "Cancel",
      });
    }
  });

  it("keeps each app's existing SWAP/GIFT wording", () => {
    expect(cancelDialog({ requestType: "SWAP", status: "ACCEPTED", role: "requester" }, "mobile")).toMatchObject({
      title: "Cancel request?", message: "The owner has already accepted your request.", keepLabel: "Keep booking", confirmLabel: "Cancel", primary: "confirm",
    });
    expect(cancelDialog({ requestType: "SWAP", status: "ACCEPTED", role: "requester" }, "web")?.title).toBe("Cancel this booking?");
    expect(cancelDialog({ requestType: "GIFT", status: "DEPOSIT_CONFIRMED", role: "requester" }, "web")?.message).toBe(
      "Your deposit hold will be released automatically — you will not be charged.",
    );
    expect(cancelDialog({ requestType: "GIFT", status: "ACCEPTED", role: "owner" }, "mobile")).toMatchObject({
      title: "Cancel this gift?", message: "The requester will be notified.", keepLabel: "Keep it",
    });
  });
});

describe("cancel flow: talking to the server", () => {
  it("a cancel sends only the reason: there is nothing to acknowledge", async () => {
    const sent: unknown[] = [];
    await submitCancel(async (body) => { sent.push(body); return { message: "Request cancelled." }; });
    await submitCancel(async (body) => { sent.push(body); return { message: "Request cancelled." }; }, { reason: "changed_plans" });
    expect(sent).toEqual([{}, { reason: "changed_plans" }]);
  });

  it("an old server's 409 PENALTY_ACK_REQUIRED is just a failure with its own wording", async () => {
    const error = Object.assign(new Error("Cancelling will result in a penalty."), { status: 409, code: "PENALTY_ACK_REQUIRED" });
    expect(await submitCancel(async () => { throw error; })).toMatchObject({ kind: "failed", code: "PENALTY_ACK_REQUIRED" });
  });

  it("other errors are failures with the server's wording, and say whether a retry is safe", () => {
    expect(interpretCancelError(Object.assign(new Error("We couldn't release your payment. Nothing was changed — please try again."), { code: "REFUND_FAILED", retryable: true }))).toEqual({
      kind: "failed", message: "We couldn't release your payment. Nothing was changed — please try again.", retryable: true, code: "REFUND_FAILED",
    });
    expect(interpretCancelError({})).toMatchObject({ kind: "failed", retryable: false });
  });

  it("success carries the server's sentence and whether it was already cancelled", () => {
    expect(interpretCancelSuccess({ message: "Request cancelled. Nothing was charged." })).toEqual({
      kind: "done", alreadyCancelled: false, message: "Request cancelled. Nothing was charged.",
    });
    expect(interpretCancelSuccess({ alreadyCancelled: true, message: "This request was already cancelled." })).toMatchObject({ alreadyCancelled: true });
    expect(interpretCancelSuccess({ success: true })).toMatchObject({ message: "Request cancelled." });
  });

  it("the toast leads with 'Request cancelled' and then what was released or refunded", () => {
    expect(cancelToast({ alreadyCancelled: false, message: "Request cancelled. Your $42 deposit hold was released. You were not charged. The $2.75 processing fee is not refunded." })).toEqual({
      title: "Request cancelled",
      description: "Your $42 deposit hold was released. You were not charged. The $2.75 processing fee is not refunded.",
    });
    expect(cancelToast({ alreadyCancelled: false, message: "Request cancelled." })).toEqual({ title: "Request cancelled", description: undefined });
    // A swap or a gift shows only its own sentence: no "Request cancelled" title.
    expect(cancelToast({ alreadyCancelled: false, message: "Swap cancelled." })).toEqual({ title: "Swap cancelled." });
    expect(cancelToast({ alreadyCancelled: false, message: "Gift cancelled." })).toEqual({ title: "Gift cancelled." });
    expect(cancelToast({ alreadyCancelled: false, message: "Gift cancelled. Your item is available again." })).toEqual({ title: "Gift cancelled." });
    expect(cancelToast({ alreadyCancelled: true, message: "This request was already cancelled." })).toEqual({ title: "Already cancelled" });
  });
});

describe("the owner's cancel dialog says it lowers their trust score, only when it applies", () => {
  const HINT = "Cancelling after the deposit is paid lowers your trust score by 5.";
  for (const platform of ["web", "mobile"] as const) {
    for (const requestType of ["BORROW", "RENT"]) {
      for (const status of ["ACCEPTED", "DEPOSIT_CONFIRMED"]) {
        test(`${platform} ${requestType} ${status}: owner with the deposit paid sees it; owner before payment does not`, () => {
          const paid = cancelDialog({ requestType, status, role: "owner", depositPlaced: true }, platform)!;
          expect(paid.message).toBe("The borrower will get a full refund.");
          expect(paid.hint).toBe(HINT);
          expect(cancelDialog({ requestType, status, role: "owner", depositPlaced: false }, platform)!.hint).toBeUndefined();
          expect(cancelDialog({ requestType, status, role: "owner" }, platform)!.hint).toBeUndefined();
        });
      }
      test(`${platform} ${requestType}: a borrower or renter is never told it costs trust points`, () => {
        const spec = cancelDialog({ requestType, status: "DEPOSIT_CONFIRMED", role: "requester", depositPlaced: true }, platform)!;
        expect(spec.hint).toBeUndefined();
        expect(JSON.stringify(spec)).not.toMatch(/trust score/i);
      });
    }
    test(`${platform}: a swap or gift owner is never told it costs trust points`, () => {
      for (const requestType of ["SWAP", "GIFT"]) {
        const spec = cancelDialog({ requestType, status: "ACCEPTED", role: "owner", depositPlaced: true }, platform);
        expect(JSON.stringify(spec)).not.toMatch(/trust score/i);
      }
    });
  }

  test("a deposit counts as placed once it is authorized or held in the app, never for an in-person deposit", () => {
    expect(depositPlaced({ depositMethod: "in_app", depositStatus: "held" })).toBe(true);
    expect(depositPlaced({ depositMethod: "in_app", depositStatus: "authorized" })).toBe(true);
    expect(depositPlaced({ depositMethod: "in_app", depositStatus: null })).toBe(false);
    expect(depositPlaced({ depositMethod: "in_app", depositStatus: "released" })).toBe(false);
    expect(depositPlaced({ depositMethod: "in_person", depositStatus: "held" })).toBe(false);
  });
});

describe("the refund banner after a cancel", () => {
  const BANNER = "Request cancelled. Your $20 rental fee, $25 deposit and $1.15 processing fee were refunded to your card. It may take 5–10 business days to appear.";
  const recent = new Date("2026-12-15T12:00:00Z").getTime();
  const event = (over: Record<string, unknown> = {}) => ({
    id: 5, senderId: 1, createdAt: "2026-12-15T11:00:00Z",
    metadata: { eventType: "request_cancelled", cancelledByRole: "owner", refundBanner: BANNER }, ...over,
  });
  const renter = { id: 2, isRequester: true };

  it("an owner who cancels a borrow or rental sees no banner; a swap, a gift and 'already cancelled' still do", () => {
    expect(cancelNoticeFor("owner", { alreadyCancelled: false, message: "Request cancelled. The renter's $20 rental payment was refunded." })).toBeNull();
    expect(cancelNoticeFor("owner", { alreadyCancelled: false, message: "Swap cancelled." })).toEqual({ title: "Swap cancelled." });
    expect(cancelNoticeFor("owner", { alreadyCancelled: true, message: "This request was already cancelled." })).toEqual({ title: "Already cancelled" });
  });

  it("a renter or borrower who cancels sees their banner with the amounts", () => {
    expect(cancelNoticeFor("requester", { alreadyCancelled: false, message: BANNER })).toEqual({
      title: "Request cancelled",
      description: "Your $20 rental fee, $25 deposit and $1.15 processing fee were refunded to your card. It may take 5–10 business days to appear.",
    });
  });

  it("the renter is shown the owner's cancellation, split into the title and the sentence", () => {
    expect(refundBannerFromChat([event()], renter, new Set(), recent)).toEqual({
      messageId: 5,
      title: "Request cancelled",
      description: "Your $20 rental fee, $25 deposit and $1.15 processing fee were refunded to your card. It may take 5–10 business days to appear.",
    });
  });

  it("nobody else is shown it: not the owner, not the person who cancelled, not twice, not when it is old, not when no money went back", () => {
    expect(refundBannerFromChat([event()], { id: 1, isRequester: false }, new Set(), recent)).toBeNull();
    expect(refundBannerFromChat([event({ senderId: 2 })], renter, new Set(), recent)).toBeNull();
    expect(refundBannerFromChat([event()], renter, new Set([5]), recent)).toBeNull();
    expect(refundBannerFromChat([event()], renter, new Set(), recent + 25 * 60 * 60 * 1000)).toBeNull();
    expect(refundBannerFromChat([event({ metadata: { eventType: "request_cancelled" } })], renter, new Set(), recent)).toBeNull();
    expect(refundBannerFromChat([event()], { id: undefined, isRequester: true }, new Set(), recent)).toBeNull();
    expect(refundBannerFromChat(undefined, renter, new Set(), recent)).toBeNull();
  });
});
