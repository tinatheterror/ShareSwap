import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db, itemRequests, items, messages, notifications, requestLifecycleEvents, securityClaims } from "@workspace/db";
import { sendPushToUser } from "./push-notifications";
import { RETURN_AUTO_CONFIRM_JOB } from "./job-switches";
import type { JobMode } from "./scheduled-job-options";

export { RETURN_AUTO_CONFIRM_JOB };

/**
 * Return auto-confirm. A borrower or renter marks an item returned; only the owner can confirm it, and until they do the request stays in
 * RETURN_REQUESTED with the deposit held. If the owner has not confirmed within 48 hours of the return being marked, this sweep confirms
 * it for them as "Returned in the same condition" (rating 5, no dispute), completes the request and releases the deposit, exactly as the
 * owner's own confirmation would.
 *
 *   - 24 hours after the return was marked, the owner is told they have 24 hours left (once).
 *   - At 48 hours the return is confirmed, the request's history gets a RETURN_AUTO_CONFIRMED event and a chat line, and the owner is told.
 *   - The item's listing condition is never touched: the confirmation is about this return, not the item.
 *   - A request with an active claim is left alone: a claim holds the deposit for review.
 *
 * It is the handoff auto-confirm's pattern: a sweep run by a timer through guardedJob, with a job_switches row (RETURN_AUTO_CONFIRM_JOB)
 * or the RETURN_AUTO_CONFIRM_MODE environment variable (off | dry-run | live) deciding whether it acts. Unlike the handoff sweep it is OFF
 * unless set: a dry run only logs what it would do.
 *
 * Every step is claimed with a lifecycle event's idempotency key, so the timer, several instances and a rerun cannot repeat a notice.
 */
export const RETURN_AUTO_CONFIRM_AFTER_HOURS = 48;
/** The owner is reminded this long after the return was marked (24 hours before it is auto-confirmed). */
export const RETURN_AUTO_CONFIRM_REMINDER_AFTER_HOURS = 24;
export const RETURN_AUTO_CONFIRM_EVERY_MS = 60_000;

const HOUR_MS = 3_600_000;
const REQUEST_TYPES = ["BORROW", "RENT"];
const ACTIVE_CLAIM_STATUSES = ["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW", "APPROVED", "PROCESSING"];

export const EVENT_REMINDER_SENT = "RETURN_AUTO_CONFIRM_REMINDER_SENT";
export const EVENT_STARTED = "RETURN_AUTO_CONFIRM_STARTED";
export const EVENT_CONFIRMED = "RETURN_AUTO_CONFIRMED";

/** RETURN_AUTO_CONFIRM_MODE: off (default), dry-run or live. Anything else is off, never live. */
export function resolveReturnAutoConfirmEnvMode(raw: string | undefined): JobMode {
  const value = raw?.trim().toLowerCase();
  return value === "live" ? "live" : value === "dry-run" ? "dry-run" : "off";
}

/** Written on the return as its condition note, so the request's history says it was not the owner who confirmed it. */
export const RETURN_AUTO_CONFIRM_NOTE = `Confirmed automatically: the owner did not respond within ${RETURN_AUTO_CONFIRM_AFTER_HOURS} hours of the return being marked.`;
export const RETURN_AUTO_CONFIRM_CHAT = `✅ Return confirmed automatically as returned in the same condition: the owner did not respond within ${RETURN_AUTO_CONFIRM_AFTER_HOURS} hours of the return being marked.`;

const shortName = (name: string) => (name.length > 30 ? `${name.slice(0, 30)}…` : name);
const who = (requestType: string) => (requestType === "RENT" ? "renter" : "borrower");

export function returnAutoConfirmReminderCopy(itemName: string, requestType: string) {
  return {
    type: "return_auto_confirm_reminder",
    title: "Confirm the return, or it will be confirmed for you",
    message: `The ${who(requestType)} marked "${shortName(itemName)}" as returned. Confirm it or report a problem within ${RETURN_AUTO_CONFIRM_AFTER_HOURS - RETURN_AUTO_CONFIRM_REMINDER_AFTER_HOURS} hours. If you do nothing, it will be confirmed automatically as returned in the same condition and the deposit released.`,
  };
}

export function returnAutoConfirmedOwnerCopy(itemName: string) {
  return {
    type: "return_auto_confirmed",
    title: "Return confirmed automatically",
    message: `"${shortName(itemName)}" was confirmed as returned in the same condition because you did not respond within ${RETURN_AUTO_CONFIRM_AFTER_HOURS} hours. The deposit was released and the item's condition on your listing is unchanged.`,
  };
}

export interface ReturnAutoConfirmDeps {
  /** Confirms the return as the owner's "same condition" confirmation would. Resolves with the service's status. */
  confirm: (requestId: number, note: string) => Promise<{ status: string; error?: string }>;
}

export interface ReturnAutoConfirmResult {
  checked: number;
  reminded: number;
  autoConfirmed: number;
  announced: number;
  failed: number;
  wouldRemind: number;
  wouldConfirm: number;
}

export interface ReturnAutoConfirmOptions {
  onlyRequestIds?: number[];
  log?: (line: string) => void;
  /** Tests: do not push. */
  push?: typeof sendPushToUser;
}

const reminderKey = (requestId: number, returnRequestedAt: Date) => `return-auto-confirm-reminder-${requestId}-${returnRequestedAt.getTime()}`;
const startedKey = (requestId: number, returnRequestedAt: Date) => `return-auto-confirm-start-${requestId}-${returnRequestedAt.getTime()}`;
const confirmedKey = (requestId: number, returnRequestedAt: Date) => `return-auto-confirmed-${requestId}-${returnRequestedAt.getTime()}`;

export async function runReturnAutoConfirmSweep(
  deps: ReturnAutoConfirmDeps,
  mode: "dry-run" | "live",
  now: Date = new Date(),
  options: ReturnAutoConfirmOptions = {},
): Promise<ReturnAutoConfirmResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  const push = options.push ?? sendPushToUser;
  const live = mode === "live";
  const result: ReturnAutoConfirmResult = { checked: 0, reminded: 0, autoConfirmed: 0, announced: 0, failed: 0, wouldRemind: 0, wouldConfirm: 0 };

  // 1. Returns waiting for the owner: reminded at 24 hours, confirmed at 48.
  const waiting = await db
    .select({
      id: itemRequests.id, requestType: itemRequests.requestType, returnRequestedAt: itemRequests.returnRequestedAt,
      ownerId: items.ownerId, itemId: items.id, itemName: items.name,
    })
    .from(itemRequests)
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .where(and(
      eq(itemRequests.status, "RETURN_REQUESTED"),
      inArray(itemRequests.requestType, REQUEST_TYPES),
      isNotNull(itemRequests.returnRequestedAt),
      sql`NOT EXISTS (SELECT 1 FROM ${securityClaims} c WHERE c.request_id = ${itemRequests.id} AND c.status IN (${sql.join(ACTIVE_CLAIM_STATUSES.map((s) => sql`${s}`), sql`, `)}))`,
      // A return made with the Return PIN has its own 48 hours (return-pin.ts): this sweep never confirms it as "same condition".
      sql`NOT EXISTS (SELECT 1 FROM return_pins rp WHERE rp.request_id = ${itemRequests.id} AND rp.entered_at IS NOT NULL)`,
      ...(options.onlyRequestIds ? [inArray(itemRequests.id, options.onlyRequestIds)] : []),
    ));
  result.checked = waiting.length;

  for (const row of waiting) {
    const markedAt = row.returnRequestedAt!;
    const ageHours = (now.getTime() - markedAt.getTime()) / HOUR_MS;

    if (ageHours >= RETURN_AUTO_CONFIRM_AFTER_HOURS) {
      if (!live) {
        result.wouldConfirm += 1;
        log(`[return-auto-confirm] DRY-RUN would auto-confirm request ${row.id}: return marked ${Math.floor(ageHours)}h ago`);
        continue;
      }
      await db.insert(requestLifecycleEvents).values({
        requestId: row.id, eventType: EVENT_STARTED, idempotencyKey: startedKey(row.id, markedAt),
        details: { returnRequestedAt: markedAt.toISOString(), afterHours: RETURN_AUTO_CONFIRM_AFTER_HOURS },
      }).onConflictDoNothing();
      try {
        const confirmed = await deps.confirm(row.id, RETURN_AUTO_CONFIRM_NOTE);
        if (confirmed.status === "completed") result.autoConfirmed += 1;
        else {
          result.failed += 1;
          log(`[return-auto-confirm] request ${row.id} not confirmed this run (${confirmed.status}${confirmed.error ? `: ${confirmed.error}` : ""}); it is tried again`);
        }
      } catch (error) {
        result.failed += 1;
        console.error(`[return-auto-confirm] request ${row.id} failed:`, error);
      }
      continue;
    }

    if (ageHours >= RETURN_AUTO_CONFIRM_REMINDER_AFTER_HOURS && row.ownerId !== null) {
      if (!live) {
        result.wouldRemind += 1;
        log(`[return-auto-confirm] DRY-RUN would remind the owner of request ${row.id}: return marked ${Math.floor(ageHours)}h ago`);
        continue;
      }
      const claimed = await db.insert(requestLifecycleEvents).values({
        requestId: row.id, eventType: EVENT_REMINDER_SENT, idempotencyKey: reminderKey(row.id, markedAt),
        details: { returnRequestedAt: markedAt.toISOString(), hoursLeft: RETURN_AUTO_CONFIRM_AFTER_HOURS - RETURN_AUTO_CONFIRM_REMINDER_AFTER_HOURS },
      }).onConflictDoNothing().returning({ id: requestLifecycleEvents.id });
      if (claimed.length === 0) continue;
      const copy = returnAutoConfirmReminderCopy(row.itemName, row.requestType);
      await db.insert(notifications).values({ userId: row.ownerId, itemId: row.itemId, requestId: row.id, isRead: false, ...copy } as any);
      await push(row.ownerId, { title: copy.title, body: copy.message, data: { requestId: row.id, type: copy.type } }, "requests");
      result.reminded += 1;
    }
  }

  // 2. Returns the sweep started confirming that have completed (this run, or later through return recovery): say so once.
  if (live) {
    const completed = await db
      .select({
        id: itemRequests.id, returnRequestedAt: itemRequests.returnRequestedAt, requesterId: itemRequests.requesterId,
        ownerId: items.ownerId, itemId: items.id, itemName: items.name,
      })
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(and(
        inArray(itemRequests.status, ["COMPLETED", "COMPLETED_EARLY"]),
        isNotNull(itemRequests.returnRequestedAt),
        sql`EXISTS (SELECT 1 FROM ${requestLifecycleEvents} e WHERE e.request_id = ${itemRequests.id} AND e.event_type = ${EVENT_STARTED})`,
        sql`NOT EXISTS (SELECT 1 FROM ${requestLifecycleEvents} e WHERE e.request_id = ${itemRequests.id} AND e.event_type = ${EVENT_CONFIRMED})`,
        ...(options.onlyRequestIds ? [inArray(itemRequests.id, options.onlyRequestIds)] : []),
      ));
    for (const row of completed) {
      const claimed = await db.insert(requestLifecycleEvents).values({
        requestId: row.id, eventType: EVENT_CONFIRMED, idempotencyKey: confirmedKey(row.id, row.returnRequestedAt!),
        details: { returnRequestedAt: row.returnRequestedAt!.toISOString(), afterHours: RETURN_AUTO_CONFIRM_AFTER_HOURS, conditionConfirmedAs: "same condition" },
      }).onConflictDoNothing().returning({ id: requestLifecycleEvents.id });
      if (claimed.length === 0) continue;
      if (row.ownerId !== null && row.requesterId !== null) {
        await db.insert(messages).values({ content: RETURN_AUTO_CONFIRM_CHAT, senderId: row.ownerId, receiverId: row.requesterId, messageType: "system", requestId: row.id });
      }
      if (row.ownerId !== null) {
        const copy = returnAutoConfirmedOwnerCopy(row.itemName);
        await db.insert(notifications).values({ userId: row.ownerId, itemId: row.itemId, requestId: row.id, isRead: false, ...copy } as any);
        await push(row.ownerId, { title: copy.title, body: copy.message, data: { requestId: row.id, type: copy.type } }, "requests");
      }
      result.announced += 1;
    }
  }
  return result;
}
