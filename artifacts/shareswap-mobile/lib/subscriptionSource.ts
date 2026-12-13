// Where a member's plan is paid for, and what the Subscription screen does about it. The server says (GET /api/subscription/status):
//   source "stripe"  bought on the web (Stripe)
//   source "apple"   bought in the iOS app (App Store, through RevenueCat)
//   source "google"  bought in the Android app (Google Play, through RevenueCat)
// A store subscription can only be managed or cancelled in that store; ShareSwap cannot do it for the member.

export type PlanSource = "stripe" | "apple" | "google" | null;
export type AppOS = "ios" | "android" | "web" | string;

export const APPLE_MANAGE_URL = "https://apps.apple.com/account/subscriptions";
export const GOOGLE_MANAGE_URL = "https://play.google.com/store/account/subscriptions?package=com.shareswap.mobile";

export const isStoreSource = (source: PlanSource | undefined): source is "apple" | "google" => source === "apple" || source === "google";

/** Whether this device sells Member through the store: the native apps only, never the web build, and only when RevenueCat is set up. */
export function buysThroughStore(os: AppOS, purchasesAvailable: boolean): boolean {
  return (os === "ios" || os === "android") && purchasesAvailable;
}

export type ManageAction =
  | { kind: "none" }
  | { kind: "store"; label: string; url: string }
  | { kind: "portal"; label: string }
  /** Words only, no button and no link. */
  | { kind: "text"; text: string };

/**
 * What the "manage" part of the plan card offers. A web (Stripe) subscription in the iOS and Android apps gets words only: the apps must not
 * send people to buy or manage outside the store with a button or link, so they just say where the plan lives.
 */
export function manageAction(source: PlanSource | undefined, os: AppOS): ManageAction {
  if (source === "apple") return { kind: "store", label: "Manage in App Store", url: APPLE_MANAGE_URL };
  if (source === "google") return { kind: "store", label: "Manage in Google Play", url: GOOGLE_MANAGE_URL };
  if (source === "stripe") {
    return os === "ios" || os === "android" ? { kind: "text", text: "You subscribed on the web. Manage your plan at shareswap.app." } : { kind: "portal", label: "Manage billing" };
  }
  return { kind: "none" };
}

const defaultDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric" });

/** The billing row of a store plan: when it renews, or when it ends if it has been cancelled. Nothing without a date. */
export function storeBillingRow(opts: { expiresAt?: string | null; willRenew?: boolean | null; formatDate?: (iso: string) => string }): { label: string; date: string } | null {
  if (!opts.expiresAt) return null;
  const formatDate = opts.formatDate ?? defaultDate;
  return { label: opts.willRenew === false ? "Ends on" : "Renews on", date: formatDate(opts.expiresAt) };
}

/** The note under a store plan, when something needs the member's attention. Null when all is well and the plan renews. */
export function storeNotice(opts: { source: PlanSource | undefined; willRenew?: boolean | null; billingIssue?: boolean | null; expiresAt?: string | null; formatDate?: (iso: string) => string }): string | null {
  if (!isStoreSource(opts.source)) return null;
  const formatDate = opts.formatDate ?? defaultDate;
  const where = opts.source === "apple" ? "your Apple ID" : "your Google Play account";
  if (opts.billingIssue) return `We couldn't charge ${where}. Update the payment method there to keep your Member plan.`;
  if (opts.willRenew === false && opts.expiresAt) return `Your Member plan won't renew. You keep it until ${formatDate(opts.expiresAt)}.`;
  return null;
}

/** The terms shown next to the buy button (App Store guideline 3.1.2 and Google Play's subscription rules). */
export function purchaseDisclosure(os: AppOS, priceString: string | null): string {
  const price = priceString ? `${priceString} per month` : "the monthly price shown";
  if (os === "ios") {
    return `Member costs ${price}. Payment is charged to your Apple ID at confirmation of purchase. The subscription renews automatically each month unless it is cancelled at least 24 hours before the end of the current period, and your account is charged for renewal within 24 hours before the period ends. Manage or cancel it in your App Store account settings.`;
  }
  return `Member costs ${price}. Payment is charged to your Google Play account. The subscription renews automatically each month until you cancel it in the Google Play Store, and cancelling takes effect at the end of the current period.`;
}

export type PurchaseOutcome = { status: "purchased" } | { status: "cancelled" } | { status: "pending" } | { status: "already_owned" } | { status: "error"; message: string };

/** RevenueCat's PURCHASES_ERROR_CODE values for the cases we treat specially (they are strings in the SDK). */
export const PURCHASE_ERROR_CODES = { cancelled: "1", alreadyPurchased: "6", pending: "20" } as const;

/** What a failed purchase means to the member: cancelling the sheet is not an error, a pending approval is not a failure. */
export function classifyPurchaseError(error: unknown, codes: { cancelled: string; alreadyPurchased: string; pending: string } = PURCHASE_ERROR_CODES): PurchaseOutcome {
  const e = (error ?? {}) as { userCancelled?: boolean; code?: unknown; message?: unknown };
  const code = e.code === undefined || e.code === null ? "" : String(e.code);
  if (e.userCancelled || code === codes.cancelled) return { status: "cancelled" };
  if (code === codes.pending) return { status: "pending" };
  if (code === codes.alreadyPurchased) return { status: "already_owned" };
  return { status: "error", message: "We couldn't complete the purchase. You have not been charged. Please try again." };
}
