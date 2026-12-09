import { and, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { db, itemRequests, items, notifications, requestLifecycleEvents } from "@workspace/db";
import { depositOpenCopy, holdDepositOpensAt } from "./deposit-timing";
import { sendPushToUser } from "./push-notifications";

/**
 * Tells a borrower "You can now pay the deposit for <item>." the moment the Pay deposit button opens (12:00 AM Vancouver time the day before
 * the start date) for an in-app borrow with a deposit hold. A borrower whose request was accepted after that moment (the button was open at
 * acceptance) is not told again: the acceptance message already asks them to pay. The notice is claimed with a lifecycle event's
 * idempotency key, so the timer and several instances cannot repeat it. The owner is not told about an unpaid deposit.
 */
export const DEPOSIT_OPEN_EVERY_MS = 10 * 60_000;
export const EVENT_DEPOSIT_OPEN_NOTIFIED = "DEPOSIT_OPEN_NOTIFIED";
export const depositOpenKey = (requestId: number) => `deposit-open-${requestId}`;

export async function sendDepositOpenNotifications(
  now: Date = new Date(),
  options: { onlyRequestIds?: number[]; push?: typeof sendPushToUser } = {},
): Promise<number> {
  const push = options.push ?? sendPushToUser;
  try {
    const rows = await db
      .select({ request: itemRequests, itemName: items.name })
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(and(
        eq(itemRequests.status, "ACCEPTED"),
        eq(itemRequests.requestType, "BORROW"),
        eq(itemRequests.depositMethod, "in_app"),
        isNotNull(itemRequests.acceptedAt),
        isNotNull(itemRequests.startDate),
        // The button opens a day before the start, so nothing starting more than two days away can be open yet.
        lte(itemRequests.startDate, new Date(now.getTime() + 2 * 24 * 3_600_000)),
        ...(options.onlyRequestIds ? [inArray(itemRequests.id, options.onlyRequestIds)] : []),
      ));
    let sent = 0;
    for (const { request, itemName } of rows) {
      if (request.depositPaymentIntentId || request.requesterId === null) continue;
      const opensAt = holdDepositOpensAt(request);
      if (!opensAt || opensAt.getTime() > now.getTime()) continue;
      if (request.acceptedAt && request.acceptedAt.getTime() >= opensAt.getTime()) continue;
      const claimed = await db.insert(requestLifecycleEvents).values({
        requestId: request.id, eventType: EVENT_DEPOSIT_OPEN_NOTIFIED, idempotencyKey: depositOpenKey(request.id),
        details: { opensAt: opensAt.toISOString() },
      }).onConflictDoNothing().returning({ id: requestLifecycleEvents.id });
      if (claimed.length === 0) continue;
      const copy = depositOpenCopy(itemName);
      await db.insert(notifications).values({ userId: request.requesterId, itemId: request.itemId, requestId: request.id, isRead: false, ...copy } as any);
      await push(request.requesterId, { title: copy.title, body: copy.message, data: { requestId: request.id, type: copy.type } }, "requests");
      sent += 1;
    }
    return sent;
  } catch (error) {
    console.error("[deposit] could not send the deposit-open notifications:", error);
    return 0;
  }
}
