import { formatMoneyExact } from "./money";
import { COURIER_AVAILABLE } from "./courier";

export type Tier = "free" | "member" | "pro";

const RANK: Record<Tier, number> = { free: 0, member: 1, pro: 2 };
const MONTHLY_CENTS: Record<"member" | "pro", number> = { member: 499, pro: 999 };
const PLAN_NAMES: Record<Tier, string> = { free: "Free", member: "Member", pro: "Pro" };

/** What tapping a plan's button does. Only the portal buttons ("Manage billing") open Stripe's billing portal. */
export type PlanButtonAction = "current" | "free" | "confirm-sheet";

export function planButtonAction(currentTier: Tier, target: Tier): PlanButtonAction {
  if (target === currentTier) return "current";
  if (target === "free") return "free";
  return "confirm-sheet";
}

export interface PlanPreview {
  tier: "member" | "pro";
  priceCents: number;
  amountDueTodayCents: number | null;
  change: "new" | "upgrade" | "downgrade" | "same";
  effectiveAt?: string;
}

const BRAND_NAMES: Record<string, string> = { visa: "Visa", mastercard: "Mastercard", amex: "American Express", discover: "Discover", diners: "Diners Club", jcb: "JCB", unionpay: "UnionPay" };

export function cardLabel(card: { brand: string; last4: string } | null | undefined): string | null {
  if (!card) return null;
  return `${BRAND_NAMES[card.brand?.toLowerCase()] ?? card.brand} •••• ${card.last4}`;
}

const cad = (cents: number) => `CA${formatMoneyExact(cents / 100)}`;
const defaultDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric" });

export interface PendingPlanChange {
  tier: "member" | "pro";
  effectiveAt: string;
}

/** "Switching to Member on November 20": shown while a downgrade waits for the end of the paid period. */
export function pendingChangeLabel(pending: PendingPlanChange | null | undefined, formatDate: (iso: string) => string = defaultDate): string | null {
  if (!pending) return null;
  return `Switching to ${PLAN_NAMES[pending.tier]} on ${formatDate(pending.effectiveAt)}`;
}

/** "Keep Pro": the button that drops a pending downgrade, named after the plan the user is on. */
export function keepPlanLabel(currentTier: Tier): string {
  return currentTier === "free" ? "Keep my plan" : `Keep ${PLAN_NAMES[currentTier]}`;
}

export interface SheetCopy {
  title: string;
  /** e.g. "Upgrade to Pro: CA$9.99/month, charged to Visa •••• 4242" */
  headline: string;
  detail: string | null;
  confirmLabel: string;
  /** Whether the sheet names the card: not for a downgrade, where nothing is charged now. */
  showCard: boolean;
}

export function sheetCopy(opts: {
  currentTier: Tier;
  target: "member" | "pro";
  card: { brand: string; last4: string } | null;
  preview?: PlanPreview | null;
  formatDate?: (iso: string) => string;
}): SheetCopy {
  const { currentTier, target, card, preview } = opts;
  const formatDate = opts.formatDate ?? defaultDate;
  const name = PLAN_NAMES[target];
  const moving = currentTier !== "free" && currentTier !== target;
  const upgrading = moving && RANK[target] > RANK[currentTier];
  const price = cad(preview?.priceCents ?? MONTHLY_CENTS[target]);

  // A downgrade waits for the end of the paid period: nothing is charged now, so no card is named.
  if (moving && !upgrading) {
    const title = preview?.effectiveAt ? `Switch to ${name} on ${formatDate(preview.effectiveAt)}` : `Switch to ${name}`;
    return {
      title,
      headline: `${title}: ${price}/month after that`,
      detail: preview?.effectiveAt
        ? "Nothing is charged or refunded now, and you keep your current plan until then."
        : "Takes effect when your current billing period ends. Nothing is charged or refunded now.",
      confirmLabel: `Switch to ${name} at period end`,
      showCard: false,
    };
  }

  const title = upgrading ? `Upgrade to ${name}` : `Subscribe to ${name}`;
  const label = cardLabel(card);
  const headline = `${title}: ${price}/month${label ? `, charged to ${label}` : ""}`;
  let detail: string | null = null;
  if (upgrading) {
    detail =
      preview?.amountDueTodayCents != null
        ? `Due today: ${cad(preview.amountDueTodayCents)}, prorated for the rest of this billing period. Then ${price}/month.`
        : "Your first charge is prorated for the rest of this billing period.";
  } else if (preview?.amountDueTodayCents != null) {
    detail = `Due today: ${cad(preview.amountDueTodayCents)}.`;
  }
  const confirmLabel = upgrading && preview?.amountDueTodayCents != null ? `Pay ${cad(preview.amountDueTodayCents)} and upgrade` : `Confirm ${name}`;
  return { title, headline, detail, confirmLabel, showCard: true };
}

/**
 * The billing date row: a paid plan shows when it next renews (Stripe's current period end); a free plan shows
 * the day its current 30-day borrow window ends ("Resets on"). A paid plan with no period end shows nothing rather than the borrow-reset date,
 * which is not a billing date.
 */
export function billingRow(opts: {
  hasActivePaidSub: boolean;
  currentPeriodEnd?: string | null;
  /** The day the current 30-day borrow window ends (the server sends it, not the window start). */
  monthlyBorrowResetAt?: string | null;
  formatDate?: (iso: string) => string;
}): { label: string; date: string } | null {
  const formatDate = opts.formatDate ?? defaultDate;
  if (opts.hasActivePaidSub) return opts.currentPeriodEnd ? { label: "Next billing", date: formatDate(opts.currentPeriodEnd) } : null;
  return opts.monthlyBorrowResetAt ? { label: "Resets on", date: formatDate(opts.monthlyBorrowResetAt) } : null;
}

// ── What the plan screens offer ──
// The Pro plan is hidden for launch (the server says so with `proAvailable`); a member who already has Pro still sees their own plan.
// The Free card's rental fee line comes from the server so it follows the real fee dates.

export const SUBSCRIPTION_FOOTER = "Subscriptions renew monthly · Cancel anytime";

/** The paid plans that can be bought: Pro only when the server says it is available. */
export function offeredPaidTiers(proAvailable: boolean | undefined): ("member" | "pro")[] {
  return proAvailable ? ["member", "pro"] : ["member"];
}

/** The paid plans shown as cards: those on offer, minus the one the member is already on. */
export function paidTierCards(currentTier: Tier, proAvailable: boolean | undefined): ("member" | "pro")[] {
  return offeredPaidTiers(proAvailable).filter((t) => t !== currentTier);
}

/** "Most Popular" only means something when there is more than one paid plan to choose from. */
export function showMostPopular(proAvailable: boolean | undefined): boolean {
  return offeredPaidTiers(proAvailable).length > 1;
}

/** The Free plan's lines, with the rental fee line (server-supplied) last. */
export function freePlanFeatures(rentalFeeNote: string | null | undefined): string[] {
  return ["3 borrows per month", "Unlimited swaps & gifts & rentals", ...(rentalFeeNote ? [rentalFeeNote] : [])];
}

/** The Pro plan's lines. The courier line comes back with courier delivery. */
export function proPlanFeatures(courierAvailable: boolean = COURIER_AVAILABLE): string[] {
  return [
    "Unlimited borrows",
    "4% rental service fee instead of 5%",
    ...(courierAvailable ? ["$1.50 courier fee waived for 5 deliveries a month"] : []),
  ];
}
