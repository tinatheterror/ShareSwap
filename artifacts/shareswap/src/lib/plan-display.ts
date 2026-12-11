/**
 * What the plan screens offer. The Pro plan is hidden for launch (the server says so with `proAvailable`); a member who already has Pro still
 * sees their own plan. The Free card's rental fee line comes from the server so it follows the real fee dates.
 */
import { COURIER_AVAILABLE } from "./courier";

export type Tier = "free" | "member" | "pro";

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
