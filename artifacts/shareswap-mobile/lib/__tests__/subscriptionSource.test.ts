import {
  APPLE_MANAGE_URL, GOOGLE_MANAGE_URL, buysThroughStore, classifyPurchaseError, isStoreSource, manageAction, purchaseDisclosure, storeBillingRow, storeNotice,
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
  it("a web plan on iOS is words only: no button, no link", () => {
    const action = manageAction("stripe", "ios");
    expect(action).toEqual({ kind: "text", text: "You subscribed on the web. Manage your plan at shareswap.app." });
    expect(JSON.stringify(action)).not.toMatch(/https?:/);
  });
  it("a web plan elsewhere opens Stripe's portal", () => {
    expect(manageAction("stripe", "android")).toEqual({ kind: "portal", label: "Manage billing" });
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
