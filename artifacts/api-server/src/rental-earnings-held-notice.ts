import { db, notifications } from "@workspace/db";
import { sendPushToUser } from "./push-notifications";

/**
 * Tells the owner their rental earnings are on hold, right after the renter's charge creates the held payout, and how much. The in-app
 * notification is normal; the push is quiet (it shows but does not buzz), since nothing is asked of the owner and "Rental Payment Ready"
 * buzzes when the money arrives. Never throws.
 */
export async function notifyEarningsOnHold(args: {
  ownerId: number; itemId: number; itemName: string; requestId: number; netAmount: number;
  push?: typeof sendPushToUser;
}): Promise<void> {
  try {
    const short = args.itemName.length > 20 ? `${args.itemName.slice(0, 20)}…` : args.itemName;
    const title = "Rental earnings on hold";
    const message = `Rental earnings of $${args.netAmount.toFixed(2)} for "${short}" are on hold`;
    await db.insert(notifications).values({ userId: args.ownerId, type: "rental_earnings_on_hold", title, message, itemId: args.itemId, requestId: args.requestId, isRead: false });
    await Promise.resolve((args.push ?? sendPushToUser)(args.ownerId, { title, body: message, quiet: true, data: { screen: "notifications", requestId: args.requestId, itemId: args.itemId } }, "payments")).catch(() => {});
  } catch (error) {
    console.error("[earnings-on-hold] could not notify the owner:", error);
  }
}
