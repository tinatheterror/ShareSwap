import { describe, it, expect } from "vitest";
// The documents the website and apps show (docs/legal), read as text, so what they say about money matches what the product does.
import terms from "../../../../../docs/legal/terms-of-service.md?raw";
import guidelines from "../../../../../docs/legal/community-guidelines.md?raw";
import privacy from "../../../../../docs/legal/privacy-policy.md?raw";

// The text a member reads: the counsel notes in the opening quote block are not part of it.
const body = (doc: string) => doc.split("\n").filter((l) => !l.startsWith(">")).join("\n");
const para = (doc: string, heading: string) => {
  const line = body(doc).split("\n").find((l) => l.startsWith(`**${heading}.**`));
  if (!line) throw new Error(`no "${heading}" paragraph`);
  return line;
};

describe("Terms of Service: launch facts", () => {
  it("says an in-person deposit is for borrows only, with no fee and no platform protection", () => {
    const deposits = para(terms, "Deposits");
    expect(deposits).toContain("available on borrows only (a rental is always paid in the app)");
    expect(deposits).toContain("no processing fee, ShareSwap is not responsible for it, and no platform protection applies");
  });

  it("gives 48 hours to pay after acceptance, with reminders at 24 and 6 hours", () => {
    expect(para(terms, "Deposits")).toContain("48 hours from acceptance to pay, or the request expires (we send reminders 24 hours and 6 hours before it does)");
  });

  it("keeps the processing fee when the requester cancels and refunds it on an owner cancellation, a block or an expiry, in 5–10 business days", () => {
    const fee = para(terms, "Processing fee");
    expect(fee).toContain("it is refunded in full if the owner cancels, if a block ends the request, or if the request expires");
    expect(fee).toContain("Refunds can take 5–10 business days to appear on your card");
    expect(fee).not.toMatch(/The fee is not refundable/);
    expect(para(terms, "Refunds and cancellations")).toContain("the processing fee is kept");
  });

  it("penalises only an owner who cancels after the deposit is paid, by 5 trust points", () => {
    const refunds = para(terms, "Refunds and cancellations");
    expect(refunds).toContain("An owner who cancels a borrow or rental after the deposit has been paid loses 5 trust points");
    expect(refunds).toContain("A borrower or renter who cancels has no trust-score penalty");
  });

  it("describes extensions: borrows free, rentals paid only if the owner accepts, 1 to 3 days once, not refundable once applied", () => {
    const refunds = para(terms, "Refunds and cancellations");
    expect(refunds).toContain("only when the owner accepts it; a borrow extension is free, and the owner accepts or declines it too");
    expect(refunds).toContain("1, 2 or 3 extra days, once per request");
    expect(refunds).toContain("declined automatically (at the return date if it was made before it, or 24 hours after it was made if it was made late");
    expect(refunds).toContain("its charge, including the processing fee, is not refundable");
    expect(refunds).not.toContain("deposit hold");
  });

  it("opens claims from 24 hours overdue, gives 48 hours to respond, and leaves rental earnings alone", () => {
    const claims = body(terms).split("## Claims and disputes")[1].split("\n## ")[0];
    expect(claims).toContain("once the item is 24 hours overdue");
    expect(claims).toContain("respond within 48 hours");
    expect(claims).toContain("the owner's rental earnings are not affected either way");
  });

  it("releases earnings after the handoff and 3 days after payment, paid out through Stripe Connect", () => {
    const payouts = para(terms, "Payouts");
    expect(payouts).toContain("after the handoff is confirmed and at least 3 days after the renter's payment");
    expect(payouts).toContain("Stripe Connect");
  });

  it("states the plans: Free and Member only, Member through Stripe on the web and the stores in the apps, no rental platform fee until June 1, 2027", () => {
    const subs = para(terms, "Subscriptions");
    expect(subs).toContain("Free costs nothing and includes 3 borrows per month and unlimited swaps, gifts and rentals");
    expect(subs).toContain("Member costs CA$4.99 per month");
    expect(subs).toContain("through Stripe");
    expect(subs).toContain("App Store or Google Play");
    expect(subs).not.toMatch(/\bPro\b/);
    expect(body(terms)).toContain("from June 1, 2027, a platform fee on rentals (5%, taken from the owner's earnings; there is none before then)");
  });

  it("mentions no hidden feature", () => {
    expect(body(terms)).not.toMatch(/\bPro\b|courier|uber|games?\b|deposit hold/i);
  });
});

describe("Community Guidelines: launch facts", () => {
  it("does not forbid the in-person deposit on a borrow that the app allows", () => {
    expect(guidelines).not.toContain("or hold a deposit, outside ShareSwap");
    expect(guidelines).toContain("The only exception is an in-person deposit on a borrow that you agree in the app");
  });
});

describe("Privacy Policy: launch facts", () => {
  it("says we do not sell personal information", () => {
    expect(privacy).toContain("We do not sell your personal information or share it for advertising.");
  });

  it("says the web plan goes through Stripe and the app plan through Apple or Google, and names no Pro plan", () => {
    expect(privacy).toContain("subscriptions bought on the web");
    expect(privacy).toContain("If you buy the Member plan in the iPhone or Android app, Apple or Google takes the payment");
    expect(body(privacy)).not.toMatch(/\bPro\b/);
  });
});
