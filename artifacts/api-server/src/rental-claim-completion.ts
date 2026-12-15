import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, itemRequests, items, notifications, rentalPayouts, requestLifecycleEvents } from "@workspace/db";
import { releaseItemAfterClaimClosed } from "./item-claim-availability";
import { sendPushToUser } from "./push-notifications";
import { earningsNotBefore } from "./rental-earnings-hold";
import { releaseHeldRentalPayout, type PayoutReadinessStripe } from "./rental-payout-service";

/**
 * A rental whose return was reported damaged is DISPUTED, and its earnings stay held while that lasts (the release job skips it).
 * The claim the report opened is decided in the claims queue, and neither deciding it nor settling it moves the request, so without
 * this the rental stayed DISPUTED for good, its earnings held for good and its item unavailable for good.
 *
 * Once every claim on the rental is resolved, whichever way it went, the rental is COMPLETED (the same end state the admin's "release the
 * deposit to the borrower" decision gives it), the item is listed again and the owner's held earnings are released. The rental took place
 * either way: a claim decides who gets the deposit, not whether the owner is paid for the rental. The owner is told: "Rental Payment
 * Ready" when the money is released, or a notice with the date when the earnings hold since the renter's charge is still running.
 *
 * A claim is resolved when it is SETTLED, or REJECTED with its deposit release finished. A rental with a deposit operation in flight is
 * left alone. Safe to repeat (the status change claims each rental once), and it never throws.
 */
const CLAIMS_RESOLVED = sql`EXISTS (SELECT 1 FROM security_claims c WHERE c.request_id = ${itemRequests.id})
  AND NOT EXISTS (
    SELECT 1 FROM security_claims c
    WHERE c.request_id = ${itemRequests.id} AND NOT (c.status = 'SETTLED' OR (c.status = 'REJECTED' AND c.settlement_status = 'SETTLED'))
  )`;

export interface ClaimCompletionResult { completed: number[]; released: number[]; told: number[] }

export async function completeRentalsWithResolvedClaims(options: {
  onlyRequestIds?: number[];
  now?: Date;
  stripe?: PayoutReadinessStripe;
  /** Sends the "claim resolved, earnings coming" push; tests inject a fake. */
  push?: typeof sendPushToUser;
} = {}): Promise<ClaimCompletionResult> {
  const now = options.now ?? new Date();
  const push = options.push ?? sendPushToUser;
  const result: ClaimCompletionResult = { completed: [], released: [], told: [] };
  try {
    const rows = await db
      .select({ id: itemRequests.id, early: itemRequests.isEarlyReturn, ownerId: items.ownerId, itemId: items.id, itemName: items.name })
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(and(
        eq(itemRequests.status, "DISPUTED"),
        eq(itemRequests.requestType, "RENT"),
        isNull(itemRequests.depositOperationToken),
        CLAIMS_RESOLVED,
        ...(options.onlyRequestIds ? [inArray(itemRequests.id, options.onlyRequestIds)] : []),
      ));
    for (const row of rows) {
      try {
        const completed = await db.transaction(async (tx) => {
          await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${row.id} FOR UPDATE`);
          const [moved] = await tx.update(itemRequests).set({ status: row.early ? "COMPLETED_EARLY" : "COMPLETED" })
            .where(and(eq(itemRequests.id, row.id), eq(itemRequests.status, "DISPUTED"), isNull(itemRequests.depositOperationToken), CLAIMS_RESOLVED))
            .returning({ id: itemRequests.id });
          if (!moved) return false;
          await tx.insert(requestLifecycleEvents).values({
            requestId: row.id, eventType: "RENTAL_COMPLETED_AFTER_CLAIM", idempotencyKey: `rental-completed-after-claim-${row.id}`,
            details: { from: "DISPUTED", reason: "every claim on the rental is resolved" },
          }).onConflictDoNothing();
          await releaseItemAfterClaimClosed(tx, row.id);
          return true;
        });
        if (!completed) continue;
        result.completed.push(row.id);
        if (row.ownerId === null) continue;

        const [held] = await db.select({ net: rentalPayouts.netAmount, chargedAt: rentalPayouts.createdAt }).from(rentalPayouts)
          .where(and(eq(rentalPayouts.requestId, row.id), eq(rentalPayouts.status, "held"), eq(rentalPayouts.kind, "rental")))
          .orderBy(rentalPayouts.id).limit(1);
        if (!held) continue;
        const releasedNow = await releaseHeldRentalPayout({ requestId: row.id, ownerId: row.ownerId, itemId: row.itemId, itemName: row.itemName, logTag: "Claim resolved", now, stripe: options.stripe });
        if (releasedNow) { result.released.push(row.id); continue; }

        // The earnings hold since the renter's charge is still running: the release job pays them when it ends. Tell the owner when.
        const short = row.itemName.length > 20 ? `${row.itemName.slice(0, 20)}…` : row.itemName;
        const on = (held.chargedAt ? earningsNotBefore(held.chargedAt) : now).toLocaleDateString("en-CA", { dateStyle: "medium", timeZone: "America/Vancouver" });
        const title = "Claim resolved";
        const message = `The claim on "${short}" is resolved. Your $${Number(held.net).toFixed(2)} in rental earnings will be available on ${on}.`;
        await db.insert(notifications).values({ userId: row.ownerId, type: "rental_claim_resolved", title, message, itemId: row.itemId, requestId: row.id, isRead: false });
        Promise.resolve(push(row.ownerId, { title, body: message, data: { screen: "notifications", requestId: row.id, itemId: row.itemId } }, "payments")).catch(() => {});
        result.told.push(row.id);
      } catch (error) {
        console.error(`[claim-completion] could not complete rental ${row.id} after its claim was resolved:`, error);
      }
    }
  } catch (error) {
    console.error("[claim-completion] run failed:", error);
  }
  if (result.completed.length) console.log(`[claim-completion] completed ${result.completed.length} rental(s) with resolved claims, released earnings on ${result.released.length}, told ${result.told.length}`);
  return result;
}
