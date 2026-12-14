import { describe, expect, it } from "vitest";
import { IN_PROGRESS_BANNER, payoutAccountState } from "./connect-status";

const base = { connected: true, detailsSubmitted: true, payoutsEnabled: false };

describe("payoutAccountState", () => {
  it("shows Stripe needs more information whenever something is due, even if something is also pending", () => {
    expect(payoutAccountState({ ...base, requirementsDue: true })).toBe("needs_info");
    expect(payoutAccountState({ ...base, requirementsDue: true, pendingVerification: true })).toBe("needs_info");
  });
  it("shows the Almost done banner only when something is pending and nothing is due", () => {
    expect(payoutAccountState({ ...base, pendingVerification: true })).toBe("in_progress");
    expect(payoutAccountState({ ...base, requirementsDue: false, pendingVerification: true })).toBe("in_progress");
  });
  it("shows no banner when payouts are off but nothing is due or pending", () => {
    expect(payoutAccountState(base)).toBe("none");
  });
  it("keeps the connect and active states", () => {
    expect(payoutAccountState({ connected: false, detailsSubmitted: false, payoutsEnabled: false })).toBe("not_connected");
    expect(payoutAccountState({ connected: true, detailsSubmitted: false, payoutsEnabled: false, requirementsDue: true })).toBe("not_connected");
    expect(payoutAccountState({ ...base, payoutsEnabled: true, requirementsDue: true })).toBe("active");
  });
});

describe("IN_PROGRESS_BANNER", () => {
  it("has the agreed wording", () => {
    expect(IN_PROGRESS_BANNER.title).toBe("Almost done");
    expect(IN_PROGRESS_BANNER.body).toBe("Stripe is reviewing your details. Payouts turn on automatically, usually within a few minutes.");
  });
});
