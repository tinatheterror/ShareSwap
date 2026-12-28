import {
  APPLE_MANAGE_URL, GOOGLE_MANAGE_URL, buysThroughStore, classifyPurchaseError, currentPlanState, isStoreSource, manageAction, memberPriceLabel, purchaseDisclosure, restoreMessage, storeBillingRow, storeNotice, storePriceLabel,
} from "../subscriptionSource";

describe("buysThroughStore", () => {
  it("is the iOS and Android apps with RevenueCat set up, never the web build", () => {
    expect(buysThroughStore("ios", true)).toBe(true);
    expect(buysThroughStore("android", true)).toBe(true);
    expect(buysThroughStore("web", true)).toBe(false);
    expect(buysThroughStore("ios", false)).toBe(false);
  });
});

describe("manageAction", () => {
  it("a store plan is managed in its store, with the store's own page", () => {
    expect(manageAction("apple", "ios")).toEqual({ kind: "store", label: "Manage in App Store", url: APPLE_MANAGE_URL });
    expect(manageAction("google", "android")).toEqual({ kind: "store", label: "Manage in Google Play", url: GOOGLE_MANAGE_URL });
    expect(manageAction("apple", "android").kind).toBe("store");
  });
  it("a web plan on iOS or Android is words only: no button, no link", () => {
    for (const os of ["ios", "android"]) {
      const action = manageAction("stripe", os);
      expect(action).toEqual({ kind: "text", text: "You subscribed on the web. Manage your plan at shareswap.app." });
      expect(JSON.stringify(action)).not.toMatch(/https?:/);
    }
  });
  it("only the web build opens Stripe's portal", () => {
    expect(manageAction("stripe", "web")).toEqual({ kind: "portal", label: "Manage billing" });
  });
  it("Free has nothing to manage", () => {
    expect(manageAction(null, "ios")).toEqual({ kind: "none" });
    expect(manageAction(undefined, "android")).toEqual({ kind: "none" });
  });
  it("the store pages are https and the Play one names the app", () => {
    expect(APPLE_MANAGE_URL.startsWith("https://")).toBe(true);
    expect(GOOGLE_MANAGE_URL).toContain("package=com.shareswap.mobile");
  });
});

describe("isStoreSource", () => {
  it("is true for Apple and Google only", () => {
    expect(["apple", "google", "stripe", null, undefined].map((s) => isStoreSource(s as never))).toEqual([true, true, false, false, false]);
  });
});

describe("storeBillingRow and storeNotice", () => {
  const fmt = () => "January 5";
  it("says when the plan renews, or ends once it has been cancelled", () => {
    expect(storeBillingRow({ expiresAt: "2027-01-05T00:00:00Z", willRenew: true, formatDate: fmt })).toEqual({ label: "Renews on", date: "January 5" });
    expect(storeBillingRow({ expiresAt: "2027-01-05T00:00:00Z", willRenew: false, formatDate: fmt })).toEqual({ label: "Ends on", date: "January 5" });
    expect(storeBillingRow({ expiresAt: null })).toBeNull();
  });
  it("warns about a payment problem, naming where to fix it", () => {
    expect(storeNotice({ source: "apple", billingIssue: true })).toBe("We couldn't charge your Apple ID. Update the payment method there to keep your Member plan.");
    expect(storeNotice({ source: "google", billingIssue: true })).toContain("Google Play account");
  });
  it("says a cancelled plan is kept until the end date, and is silent when all is well", () => {
    expect(storeNotice({ source: "apple", willRenew: false, expiresAt: "2027-01-05T00:00:00Z", formatDate: fmt })).toBe("Your Member plan won't renew. You keep it until January 5.");
    expect(storeNotice({ source: "apple", willRenew: true, expiresAt: "2027-01-05T00:00:00Z" })).toBeNull();
    expect(storeNotice({ source: "stripe", billingIssue: true })).toBeNull();
  });
});

describe("purchaseDisclosure", () => {
  it("carries the store's price and the auto-renew terms Apple requires", () => {
    const text = purchaseDisclosure("ios", "$4.99");
    expect(text).toContain("$4.99 per month");
    expect(text).toContain("charged to your Apple ID");
    expect(text).toContain("at least 24 hours before the end of the current period");
    expect(text).toContain("App Store account settings");
  });
  it("is Google's wording on Android, and does not invent a price before the store has answered", () => {
    const text = purchaseDisclosure("android", null);
    expect(text).toContain("Google Play account");
    expect(text).toContain("the monthly price shown");
    expect(text).not.toContain("$");
  });
});

describe("classifyPurchaseError", () => {
  it("cancelling the store sheet is not an error", () => {
    expect(classifyPurchaseError({ userCancelled: true })).toEqual({ status: "cancelled" });
    expect(classifyPurchaseError({ code: "1" })).toEqual({ status: "cancelled" });
    expect(classifyPurchaseError({ code: 1 })).toEqual({ status: "cancelled" });
  });
  it("a purchase waiting for approval (Ask to Buy) is pending, and one the member already owns is not a failure", () => {
    expect(classifyPurchaseError({ code: "20" })).toEqual({ status: "pending" });
    expect(classifyPurchaseError({ code: "6" })).toEqual({ status: "already_owned" });
  });
  it("anything else is an error that says nothing was charged and shows no store internals", () => {
    const outcome = classifyPurchaseError({ code: "2", message: "BillingResponseCode 5: secret details" });
    expect(outcome.status).toBe("error");
    expect(JSON.stringify(outcome)).toContain("not been charged");
    expect(JSON.stringify(outcome)).not.toContain("secret details");
    expect(classifyPurchaseError(undefined).status).toBe("error");
  });
  it("uses the codes it is given", () => {
    expect(classifyPurchaseError({ code: "99" }, { cancelled: "99", alreadyPurchased: "x", pending: "y" })).toEqual({ status: "cancelled" });
  });
});

describe("the store's price, with its currency", () => {
  it("adds the ISO code to the store's own text, once", () => {
    expect(storePriceLabel({ priceString: "$3.99", currencyCode: "USD" })).toBe("$3.99 USD");
    expect(storePriceLabel({ priceString: "$4.99", currencyCode: "cad" })).toBe("$4.99 CAD");
    expect(storePriceLabel({ priceString: "CAD 4.99", currencyCode: "CAD" })).toBe("CAD 4.99");
    expect(storePriceLabel({ priceString: "$4.99", currencyCode: null })).toBe("$4.99");
  });
  it("iOS and Android show the store's price or nothing, never a number of our own", () => {
    for (const os of ["ios", "android"]) {
      expect(memberPriceLabel(os, { priceString: "$3.99", currencyCode: "USD" })).toBe("$3.99 USD");
      expect(memberPriceLabel(os, null)).toBeNull();
      expect(memberPriceLabel(os, undefined)).toBeNull();
    }
    expect(memberPriceLabel("web", null)).toBe("$4.99");
  });
});

describe("currentPlanState: one reading of the plan for the Subscription screen and the Profile card", () => {
  const appleMember = { subscriptionTier: "member", source: "apple" as const, stripeSubscriptionStatus: null, storeExpiresAt: "2027-01-05T00:00:00.000Z", storeWillRenew: true, monthlyBorrowResetAt: "2027-01-23T00:00:00.000Z" };
  const fmt = (iso: string) => iso.slice(0, 10);
  it("a plan bought in the App Store is Active with 'Renews on <date>', not 'Free' with a borrow reset date (the Profile card bug)", () => {
    const state = currentPlanState(appleMember);
    expect(state.tier).toBe("member");
    expect(state.onStore).toBe(true);
    expect(state.hasActivePaidSub).toBe(true);
    expect(state.billing?.label).toBe("Renews on");
    expect(state.billing).not.toEqual(expect.objectContaining({ label: "Resets on" }));
    expect(storeBillingRow({ expiresAt: appleMember.storeExpiresAt, willRenew: true, formatDate: fmt })).toEqual({ label: "Renews on", date: "2027-01-05" });
  });
  it("a cancelled store plan is still Active until its end date and says 'Ends on'", () => {
    const state = currentPlanState({ ...appleMember, storeWillRenew: false });
    expect(state.hasActivePaidSub).toBe(true);
    expect(state.billing?.label).toBe("Ends on");
  });
  it("a web plan is Active when Stripe says so, with 'Next billing'", () => {
    const state = currentPlanState({ subscriptionTier: "member", source: "stripe", stripeSubscriptionStatus: "active", currentPeriodEnd: "2027-01-05T00:00:00.000Z" });
    expect([state.onStore, state.hasActivePaidSub, state.billing?.label]).toEqual([false, true, "Next billing"]);
  });
  it("a Free member is not Active and sees when the borrow window ends", () => {
    const state = currentPlanState({ subscriptionTier: "free", source: null, monthlyBorrowResetAt: "2027-01-09T00:00:00.000Z" });
    expect([state.hasActivePaidSub, state.billing?.label]).toEqual([false, "Resets on"]);
  });
  it("no answer yet reads as Free", () => {
    expect(currentPlanState(undefined)).toEqual({ tier: "free", onStore: false, hasActivePaidSub: false, billing: null });
  });
});

describe("restoreMessage", () => {
  it("says what happened, in the account's own words", () => {
    expect(restoreMessage({ found: true, alreadyMember: true, os: "ios" }).message).toBe("You're all set. Your Member plan is active.");
    expect(restoreMessage({ found: true, alreadyMember: false, os: "ios" }).message).toBe("Your Member plan is back.");
    expect(restoreMessage({ found: false, alreadyMember: false, os: "ios" }).message).toBe("We couldn't find a Member plan on this Apple account.");
    expect(restoreMessage({ found: false, alreadyMember: true, os: "android" }).message).toBe("We couldn't find a Member plan on this Google account.");
  });
});
