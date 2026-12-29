import { and, eq, gt, inArray, lte } from "drizzle-orm";
import { db, itemRequests, items, notifications, requestLifecycleEvents, securityClaims } from "@workspace/db";
import { sendPushToUser } from "./push-notifications";

/**
 * The borrower's side of a security claim: they are pushed as soon as the owner opens one ("respond within 48 hours"), and reminded once
 * when 24 hours are left to respond. Both go to the borrower's phone through the "requests" push category and, for the reminder, also into
 * their notifications. The reminder is claimed with a lifecycle event's idempotency key, so the timer and several instances cannot repeat it.
 */
export const CLAIM_RESPONSE_REMINDER_HOURS = 24;
export const CLAIM_RESPONSE_REMINDER_EVERY_MS = 10 * 60_000;
export const EVENT_CLAIM_RESPONSE_REMINDER = "CLAIM_RESPONSE_REMINDER_SENT";

const HOUR_MS = 3_600_000;
const shortName = (name: string) => (name.length > 30 ? `${name.slice(0, 30)}…` : name);

export const claimResponseReminderKey = (claimId: number) => `claim-response-reminder-${claimId}`;

export function claimOpenedPushCopy(itemName: string, hours = 48) {
  return {
    type: "security_claim_opened",
    title: "A claim was opened — you can respond",
    message: `The owner opened a claim for "${shortName(itemName)}". You have ${hours} hours to respond with your side and up to 5 photos.`,
  };
}

export function claimResponseReminderCopy(itemName: string, deadline: Date) {
  return {
    type: "security_claim_response_reminder",
    title: "24 hours left to respond to the claim",
    message: `You have until ${deadline.toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Vancouver" })} to respond to the claim for "${shortName(itemName)}". After that ShareSwap reviews it without your response.`,
  };
}

/** Pushes the borrower that a claim was opened on their borrow or rental. Never throws: a failed push must not undo the claim. */
export async function pushClaimOpenedToBorrower(claimId: number, push: typeof sendPushToUser = sendPushToUser): Promise<boolean> {
  try {
    const [row] = await db
      .select({ borrowerId: securityClaims.borrowerId, requestId: securityClaims.requestId, itemName: items.name, deadline: securityClaims.responseDeadlineAt, openedAt: securityClaims.createdAt })
      .from(securityClaims)
      .innerJoin(itemRequests, eq(itemRequests.id, securityClaims.requestId))
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(eq(securityClaims.id, claimId))
      .limit(1);
    if (!row) return false;
    const hours = row.deadline && row.openedAt ? Math.max(1, Math.round((row.deadline.getTime() - row.openedAt.getTime()) / HOUR_MS)) : 48;
    const copy = claimOpenedPushCopy(row.itemName, hours);
    await push(row.borrowerId, { title: copy.title, body: copy.message, data: { requestId: row.requestId, claimId, type: copy.type } }, "requests");
    return true;
  } catch (error) {
    console.error("[claims] could not push the borrower that a claim was opened:", error);
    return false;
  }
}

/** Reminds each borrower once, when 24 hours or less are left to respond to a claim. Returns how many were reminded. */
export async function sendClaimResponseReminders(
  now: Date = new Date(),
  options: { onlyClaimIds?: number[]; push?: typeof sendPushToUser } = {},
): Promise<number> {
  const push = options.push ?? sendPushToUser;
  try {
    const horizon = new Date(now.getTime() + CLAIM_RESPONSE_REMINDER_HOURS * HOUR_MS);
    const rows = await db
      .select({
        claimId: securityClaims.id, requestId: securityClaims.requestId, borrowerId: securityClaims.borrowerId,
        deadline: securityClaims.responseDeadlineAt, itemId: items.id, itemName: items.name,
      })
      .from(securityClaims)
      .innerJoin(itemRequests, eq(itemRequests.id, securityClaims.requestId))
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(and(
        eq(securityClaims.status, "CUSTOMER_RESPONSE_PENDING"),
        gt(securityClaims.responseDeadlineAt, now),
        lte(securityClaims.responseDeadlineAt, horizon),
        ...(options.onlyClaimIds ? [inArray(securityClaims.id, options.onlyClaimIds)] : []),
      ));
    let sent = 0;
    for (const row of rows) {
      const claimed = await db.insert(requestLifecycleEvents).values({
        requestId: row.requestId, eventType: EVENT_CLAIM_RESPONSE_REMINDER, idempotencyKey: claimResponseReminderKey(row.claimId),
        details: { claimId: row.claimId, deadline: row.deadline!.toISOString() },
      }).onConflictDoNothing().returning({ id: requestLifecycleEvents.id });
      if (claimed.length === 0) continue;
      const copy = claimResponseReminderCopy(row.itemName, row.deadline!);
      await db.insert(notifications).values({ userId: row.borrowerId, itemId: row.itemId, requestId: row.requestId, isRead: false, ...copy } as any);
      await push(row.borrowerId, { title: copy.title, body: copy.message, data: { requestId: row.requestId, claimId: row.claimId, type: copy.type } }, "requests");
      sent += 1;
    }
    return sent;
  } catch (error) {
    console.error("[claims] could not send response reminders:", error);
    // Thrown so the run is recorded as failed (the job alerts watch it); the next run tries again, and what was sent is already claimed.
    throw error;
  }
}
