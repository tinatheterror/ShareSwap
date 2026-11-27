import { db, itemRequests, users } from "@workspace/db";
import { and, eq, gte, isNotNull, ne, sql } from "drizzle-orm";
import { BLOCKED_CANCEL_REASON } from "./cancel-service";

// Members who cancel often are flagged for the admins. That is all it does: nothing happens to the member automatically (no score change,
// no restriction, no message to them). It replaces the old -5 trust-score cancellation penalty.
//
// What counts: a request the member cancelled AFTER it had been accepted (cancelled_from_status is anything but PENDING; withdrawing a
// pending request is free and never counts), within the last 30 days. A cancel that a block forced (reason user_blocked) does not count.

export const CANCELLATION_FLAG_THRESHOLD = 3;
export const CANCELLATION_FLAG_WINDOW_DAYS = 30;

export interface CancellationFlag {
  userId: number;
  username: string;
  displayName: string | null;
  /** Cancellations after acceptance in the window. */
  cancellations: number;
  lastCancelledAt: string;
  requestIds: number[];
}

/** Members with CANCELLATION_FLAG_THRESHOLD or more post-acceptance cancellations in the rolling window, most cancellations first. */
export async function listCancellationFlags(now: Date = new Date()): Promise<CancellationFlag[]> {
  const since = new Date(now.getTime() - CANCELLATION_FLAG_WINDOW_DAYS * 24 * 3_600_000);
  const rows = await db
    .select({
      userId: itemRequests.cancelledBy,
      username: users.username,
      displayName: users.displayName,
      requestId: itemRequests.id,
      cancelledAt: itemRequests.cancelledAt,
    })
    .from(itemRequests)
    .innerJoin(users, eq(users.id, itemRequests.cancelledBy))
    .where(and(
      eq(itemRequests.status, "CANCELLED"),
      isNotNull(itemRequests.cancelledBy),
      isNotNull(itemRequests.cancelledAt),
      gte(itemRequests.cancelledAt, since),
      isNotNull(itemRequests.cancelledFromStatus),
      ne(itemRequests.cancelledFromStatus, "PENDING"),
      sql`COALESCE(${itemRequests.cancelReason}, '') <> ${BLOCKED_CANCEL_REASON}`,
    ));

  const byUser = new Map<number, CancellationFlag>();
  for (const row of rows) {
    if (row.userId === null || row.cancelledAt === null) continue;
    const entry = byUser.get(row.userId) ?? {
      userId: row.userId, username: row.username, displayName: row.displayName ?? null, cancellations: 0, lastCancelledAt: row.cancelledAt.toISOString(), requestIds: [],
    };
    entry.cancellations += 1;
    entry.requestIds.push(row.requestId);
    if (row.cancelledAt.toISOString() > entry.lastCancelledAt) entry.lastCancelledAt = row.cancelledAt.toISOString();
    byUser.set(row.userId, entry);
  }
  return [...byUser.values()]
    .filter((flag) => flag.cancellations >= CANCELLATION_FLAG_THRESHOLD)
    .sort((a, b) => b.cancellations - a.cancellations || (a.lastCancelledAt < b.lastCancelledAt ? 1 : -1));
}
