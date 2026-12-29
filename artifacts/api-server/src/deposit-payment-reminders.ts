import { and, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { db, itemRequests, items, notifications, requestLifecycleEvents } from "@workspace/db";
import { DEPOSIT_PAYMENT_TIMEOUT_MS } from "./handoff-deadline-service";
import { isHoldBorrow } from "./deposit-timing";
import { sendPushToUser } from "./push-notifications";

/**
 * Reminders to pay the deposit. An in-app borrow or rental that is still ACCEPTED with no deposit paid is cancelled 48 hours after it was
 * accepted (handoff-deadline-service.ts), so the borrower or renter is told twice before that, each time once:
 *   - 24 hours before the cancellation: "Reminder: pay your deposit for <item> within 24 hours or the request will expire."
 *   - 6 hours before:                   "Last chance: your request for <item> expires in 6 hours. Pay your deposit to keep it."
 * Both go to the phone (the "requests" push category) and into the notifications list; tapping either opens the request's chat, because both
 * carry the request id. Nothing is sent once the deposit is paid or the request is no longer ACCEPTED, after the cancellation time, or for a
 * borrow whose deposit is a hold (not timed out: it cannot be paid until the day before it starts). A reminder is claimed with a lifecycle
 * event's idempotency key, so the timer and several instances cannot repeat it, and a stage that was missed (the server was down) is not sent
 * late with the wrong number of hours. The owner is not told.
 */
export const DEPOSIT_PAYMENT_REMINDER_EVERY_MS = 5 * 60_000;
export const DEPOSIT_PAYMENT_REMINDER_TYPE = "deposit_payment_reminder";
const HOUR_MS = 3_600_000;

export type DepositReminderStage = "24h" | "6h";
export const DEPOSIT_REMINDER_STAGES: ReadonlyArray<{ stage: DepositReminderStage; hoursLeft: number }> = [
  { stage: "24h", hoursLeft: 24 },
  { stage: "6h", hoursLeft: 6 },
];
export const depositPaymentReminderEvent = (stage: DepositReminderStage) => `DEPOSIT_PAYMENT_REMINDER_${stage.toUpperCase()}`;
export const depositPaymentReminderKey = (stage: DepositReminderStage, requestId: number) => `deposit-payment-reminder-${stage}-${requestId}`;

const shortName = (name: string) => (name.length > 30 ? `${name.slice(0, 30)}…` : name);

export function depositPaymentReminderCopy(stage: DepositReminderStage, itemName: string) {
  const name = shortName(itemName);
  return stage === "24h"
    ? { type: DEPOSIT_PAYMENT_REMINDER_TYPE, title: "Reminder: pay your deposit", message: `Reminder: pay your deposit for ${name} within 24 hours or the request will expire.` }
    : { type: DEPOSIT_PAYMENT_REMINDER_TYPE, title: "Last chance to keep your request", message: `Last chance: your request for ${name} expires in 6 hours. Pay your deposit to keep it.` };
}

/** Which reminder is due now, or null: the 24-hour one from 24 hours before the cancellation until the 6-hour one is due, the 6-hour one until the cancellation. */
export function dueDepositReminderStage(acceptedAt: Date, now: Date): DepositReminderStage | null {
  const cancelAt = acceptedAt.getTime() + DEPOSIT_PAYMENT_TIMEOUT_MS;
  const left = cancelAt - now.getTime();
  if (left <= 0) return null;
  if (left <= 6 * HOUR_MS) return "6h";
  if (left <= 24 * HOUR_MS) return "24h";
  return null;
}

export async function sendDepositPaymentReminders(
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
        inArray(itemRequests.requestType, ["BORROW", "RENT"]),
        eq(itemRequests.depositMethod, "in_app"),
        isNull(itemRequests.depositPaymentIntentId),
        isNotNull(itemRequests.acceptedAt),
        // Only requests accepted within the last 48 hours can still be waiting to expire.
        lte(itemRequests.acceptedAt, new Date(now.getTime() - 24 * HOUR_MS)),
        ...(options.onlyRequestIds ? [inArray(itemRequests.id, options.onlyRequestIds)] : []),
      ));
    let sent = 0;
    for (const { request, itemName } of rows) {
      if (request.requesterId === null || !request.acceptedAt) continue;
      if (isHoldBorrow(request)) continue;
      const stage = dueDepositReminderStage(request.acceptedAt, now);
      if (!stage) continue;
      const claimed = await db.insert(requestLifecycleEvents).values({
        requestId: request.id, eventType: depositPaymentReminderEvent(stage), idempotencyKey: depositPaymentReminderKey(stage, request.id),
        details: { cancelAt: new Date(request.acceptedAt.getTime() + DEPOSIT_PAYMENT_TIMEOUT_MS).toISOString() },
      }).onConflictDoNothing().returning({ id: requestLifecycleEvents.id });
      if (claimed.length === 0) continue;
      const copy = depositPaymentReminderCopy(stage, itemName);
      await db.insert(notifications).values({ userId: request.requesterId, itemId: request.itemId, requestId: request.id, isRead: false, ...copy } as any);
      await push(request.requesterId, { title: copy.title, body: copy.message, data: { requestId: request.id, itemId: request.itemId, type: copy.type } }, "requests");
      sent += 1;
    }
    return sent;
  } catch (error) {
    console.error("[deposit] could not send the deposit payment reminders:", error);
    // Thrown so the run is recorded as failed (the job alerts watch it); the next run tries again, and what was sent is already claimed.
    throw error;
  }
}
