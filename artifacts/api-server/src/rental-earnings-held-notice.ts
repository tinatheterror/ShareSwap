import { db, notifications } from "@workspace/db";
import { earningsNotBefore } from "./rental-earnings-hold";
import { sendPushToUser } from "./push-notifications";

/**
 * Tells the owner their rental earnings are on hold, right after the renter's charge creates the held payout: how much, and the earliest
 * date it can be available (the hold since the charge; it is paid at the handoff or that date, whichever is later). The in-app
 * notification is normal; the push is quiet (it shows but does not buzz), since nothing is asked of the owner and "Rental Payment Ready"
 * buzzes when the money arrives. Never throws.
 */
export async function notifyEarningsOnHold(args: {
  ownerId: number; itemId: number; itemName: string; requestId: number; netAmount: number; chargedAt?: Date;
  push?: typeof sendPushToUser;
}): Promise<void> {
  try {
    const short = args.itemName.length > 20 ? `${args.itemName.slice(0, 20)}…` : args.itemName;
    const on = earningsNotBefore(args.chargedAt ?? new Date()).toLocaleDateString("en-CA", { dateStyle: "medium", timeZone: "America/Vancouver" });
    const title = "Rental earnings on hold";
    const message = `Your $${args.netAmount.toFixed(2)} for "${short}" is on hold. It is available after the handoff, no earlier than ${on}.`;
    await db.insert(notifications).values({ userId: args.ownerId, type: "rental_earnings_on_hold", title, message, itemId: args.itemId, requestId: args.requestId, isRead: false });
    await Promise.resolve((args.push ?? sendPushToUser)(args.ownerId, { title, body: message, quiet: true, data: { screen: "notifications", requestId: args.requestId, itemId: args.itemId } }, "payments")).catch(() => {});
  } catch (error) {
    console.error("[earnings-on-hold] could not notify the owner:", error);
  }
}
