import { proPlanFeatures, freePlanFeatures, paidTierCards, showMostPopular, SUBSCRIPTION_FOOTER, billingRow, cardLabel, keepPlanLabel, pendingChangeLabel, planButtonAction, sheetCopy } from "../subscriptionPlan";

describe("planButtonAction", () => {
  it("opens the in-app confirm sheet for any paid plan the user is not on, whether or not they already pay", () => {
    expect(planButtonAction("member", "pro")).toBe("confirm-sheet");
    expect(planButtonAction("pro", "member")).toBe("confirm-sheet");
    expect(planButtonAction("free", "member")).toBe("confirm-sheet");
    expect(planButtonAction("free", "pro")).toBe("confirm-sheet");
  });
  it("never routes a plan button to the billing portal", () => {
    const all = (["free", "member", "pro"] as const).flatMap((c) => (["free", "member", "pro"] as const).map((t) => planButtonAction(c, t)));
    expect(new Set(all)).toEqual(new Set(["current", "free", "confirm-sheet"]));
  });
  it("does nothing for the current plan or the free plan", () => {
    expect(planButtonAction("member", "member")).toBe("current");
    expect(planButtonAction("member", "free")).toBe("free");
  });
});

describe("sheetCopy", () => {
  const card = { brand: "visa", last4: "4242" };
  it("Member upgrading to Pro: price in CAD, the card, and the amount due today from Stripe's preview", () => {
    const c = sheetCopy({ currentTier: "member", target: "pro", card, preview: { tier: "pro", priceCents: 999, amountDueTodayCents: 321, change: "upgrade" } });
    expect(c.headline).toBe("Upgrade to Pro: CA$9.99/month, charged to Visa •••• 4242");
    expect(c.detail).toBe("Due today: CA$3.21, prorated for the rest of this billing period. Then CA$9.99/month.");
    expect(c.confirmLabel).toBe("Pay CA$3.21 and upgrade");
  });
  it("falls back to a plain proration note when there is no preview", () => {
    const c = sheetCopy({ currentTier: "member", target: "pro", card });
    expect(c.headline).toBe("Upgrade to Pro: CA$9.99/month, charged to Visa •••• 4242");
    expect(c.detail).toBe("Your first charge is prorated for the rest of this billing period.");
  });
  it("Pro choosing Member: the title carries the date and the price after it; no card, since nothing is charged now", () => {
    const c = sheetCopy({ currentTier: "pro", target: "member", card, preview: { tier: "member", priceCents: 499, amountDueTodayCents: 0, change: "downgrade", effectiveAt: "2026-11-23T19:37:47.000Z" }, formatDate: () => "November 23" });
    expect(c.title).toBe("Switch to Member on November 23");
    expect(c.headline).toBe("Switch to Member on November 23: CA$4.99/month after that");
    expect(c.headline).not.toContain("charged to");
    expect(c.showCard).toBe(false);
    expect(c.detail).toBe("Nothing is charged or refunded now, and you keep your current plan until then.");
    expect(c.confirmLabel).toBe("Switch to Member at period end");
  });
  it("without a date the downgrade says it takes effect when the billing period ends", () => {
    const c = sheetCopy({ currentTier: "pro", target: "member", card });
    expect(c.headline).toBe("Switch to Member: CA$4.99/month after that");
    expect(c.detail).toBe("Takes effect when your current billing period ends. Nothing is charged or refunded now.");
    expect(c.detail).not.toContain("on the end");
  });
  it("a first subscription says Subscribe and what is due now", () => {
    const c = sheetCopy({ currentTier: "free", target: "member", card, preview: { tier: "member", priceCents: 499, amountDueTodayCents: 499, change: "new" } });
    expect(c.headline).toBe("Subscribe to Member: CA$4.99/month, charged to Visa •••• 4242");
    expect(c.detail).toBe("Due today: CA$4.99.");
  });
  it("omits the card when none is on file", () => {
    expect(sheetCopy({ currentTier: "free", target: "pro", card: null }).headline).toBe("Subscribe to Pro: CA$9.99/month");
  });
});

describe("cardLabel", () => {
  it("names the brand and last four", () => {
    expect(cardLabel({ brand: "amex", last4: "0005" })).toBe("American Express •••• 0005");
    expect(cardLabel(null)).toBeNull();
  });
});

describe("pendingChangeLabel", () => {
  it("names the plan and the date a scheduled downgrade starts", () => {
    expect(pendingChangeLabel({ tier: "member", effectiveAt: "2026-11-20T00:00:00.000Z" }, () => "November 20")).toBe("Switching to Member on November 20");
  });
  it("is empty when nothing is pending", () => {
    expect(pendingChangeLabel(null)).toBeNull();
    expect(pendingChangeLabel(undefined)).toBeNull();
  });
});

describe("keepPlanLabel", () => {
  it("is named after the plan the user is on", () => {
    expect(keepPlanLabel("pro")).toBe("Keep Pro");
    expect(keepPlanLabel("member")).toBe("Keep Member");
  });
});

describe("billingRow", () => {
  const fmt = (iso: string) => iso.slice(0, 10);
  it("a paid plan shows Next billing from Stripe's period end, never the borrow-reset date (the August 5 bug)", () => {
    expect(billingRow({ hasActivePaidSub: true, currentPeriodEnd: "2026-11-23T19:37:47.000Z", monthlyBorrowResetAt: "2026-08-05T00:00:00.000Z", formatDate: fmt })).toEqual({ label: "Next billing", date: "2026-11-23" });
  });
  it("a paid plan without a period end shows no row", () => {
    expect(billingRow({ hasActivePaidSub: true, currentPeriodEnd: null, monthlyBorrowResetAt: "2026-08-05T00:00:00.000Z" })).toBeNull();
  });
  it("a free plan with no live borrow window shows no row", () => {
    expect(billingRow({ hasActivePaidSub: false, monthlyBorrowResetAt: null })).toBeNull();
  });
  it("a free plan shows the day the borrow window ends (the server sends the end)", () => {
    expect(billingRow({ hasActivePaidSub: false, monthlyBorrowResetAt: "2026-08-05T00:00:00.000Z", formatDate: fmt })).toEqual({ label: "Resets on", date: "2026-08-05" });
  });
});

describe("plan screens with Pro hidden", () => {
  it("offers only Member while the server says Pro is not available (or says nothing)", () => {
    expect(paidTierCards("free", false)).toEqual(["member"]);
    expect(paidTierCards("free", undefined)).toEqual(["member"]);
  });
  it("offers Member and Pro once Pro is available, minus the plan the member is already on", () => {
    expect(paidTierCards("free", true)).toEqual(["member", "pro"]);
    expect(paidTierCards("member", true)).toEqual(["pro"]);
  });
  it("shows no card for a plan the member is already on, and never adds Pro for a Member", () => {
    expect(paidTierCards("member", false)).toEqual([]);
  });
  it("has the Most Popular badge only when there is more than one paid plan", () => {
    expect(showMostPopular(false)).toBe(false);
    expect(showMostPopular(undefined)).toBe(false);
    expect(showMostPopular(true)).toBe(true);
  });
  it("puts the server's rental fee line on the Free plan and nothing when the server has not said", () => {
    expect(freePlanFeatures("No rental fees until June 2027")).toEqual(["3 borrows per month", "Unlimited swaps & gifts & rentals", "No rental fees until June 2027"]);
    expect(freePlanFeatures(undefined)).toEqual(["3 borrows per month", "Unlimited swaps & gifts & rentals"]);
  });
  it("uses the shorter footer", () => {
    expect(SUBSCRIPTION_FOOTER).toBe("Subscriptions renew monthly · Cancel anytime");
  });
});

describe("Pro plan lines without courier", () => {
  it("leaves out the courier fee line while courier delivery is not available", () => {
    expect(proPlanFeatures()).toEqual(["Unlimited borrows", "4% rental service fee instead of 5%"]);
  });
  it("brings the courier line back with courier delivery", () => {
    expect(proPlanFeatures(true)).toEqual(["Unlimited borrows", "4% rental service fee instead of 5%", "$1.50 courier fee waived for 5 deliveries a month"]);
  });
});
