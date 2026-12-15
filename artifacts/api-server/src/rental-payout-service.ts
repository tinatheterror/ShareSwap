import { and, eq, inArray, isNotNull, lte, notInArray, sql } from "drizzle-orm";
import { db, itemRequests, items, notifications, PLATFORM_CURRENCY, rentalPayouts, requestLifecycleEvents, users } from "@workspace/db";
import { sendPushToUser } from "./push-notifications";
import { stripeOutcomeIsIndeterminate } from "./stripe-outcome";
import { EARNINGS_HOLD_MS, earningsNotBefore } from "./rental-earnings-hold";
import { recordCurrency } from "./payment-currency";
import { openRecoveryDebtCents, payDebtsFromCredit, RecoveryDebtBlocksWithdrawal } from "./wallet-chargebacks";
import { recordWalletEntry, rentalEarningKey, toCents, withdrawalKey, withdrawalReversalKey } from "./wallet-ledger";

export type PayoutStripeClient = {
  transfers: { create(params: any, options?: any): Promise<{ id: string }> };
};

/** Statuses of a wallet withdrawal whose Stripe transfer has not been settled either way. */
const IN_FLIGHT = ["pending_payout", "manual_review"];
/** Stripe keeps an idempotency key for 24 hours; past that a replay could send the money a second time. */
const RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
export const MIN_PAYOUT = 10;

export const payoutIdempotencyKey = (payoutId: number) => `rental-payout-${payoutId}`;

export type PayoutRow = typeof rentalPayouts.$inferSelect;

export type PayoutFailure = { ok: false; status: number; code: string; error: string; payoutId?: number };
export type PayoutOutcome = { ok: true; payout: PayoutRow; transferId: string } | PayoutFailure;

const toDollars = (cents: number) => (cents / 100).toFixed(2);

/**
 * Takes the amount out of the wallet and records the withdrawal as pending_payout in one transaction.
 * The conditional UPDATE is what makes concurrent withdrawals safe: only a statement that still sees
 * enough balance matches a row, so two requests can never spend the same money.
 */
export async function reservePayout(userId: number, cents: number): Promise<PayoutRow | null> {
  const amount = toDollars(cents);
  return db.transaction(async (tx) => {
    const reserved = await tx
      .update(users)
      .set({ rentalBalance: sql`COALESCE(${users.rentalBalance}, 0) - ${amount}::numeric` })
      .where(and(eq(users.id, userId), sql`COALESCE(${users.rentalBalance}, 0) >= ${amount}::numeric`))
      .returning({ id: users.id });
    if (reserved.length === 0) return null;
    // The row is locked by the update above, and recording a recovery debt takes the same lock, so this read cannot miss one.
    const owed = await openRecoveryDebtCents(userId, tx);
    if (owed > 0) throw new RecoveryDebtBlocksWithdrawal(owed);
    const [row] = await tx.insert(rentalPayouts).values({
      userId,
      requestId: null,
      amount,
      rentalAmount: amount,
      platformFee: "0",
      processingFee: "0",
      netAmount: amount,
      status: "pending_payout",
    }).returning();
    await recordWalletEntry(tx, {
      userId, kind: "withdrawal", amountCents: -cents, currency: PLATFORM_CURRENCY, rentalPayoutId: row.id, idempotencyKey: withdrawalKey(row.id),
    });
    return row;
  });
}

/** Marks the withdrawal failed and puts the money back, once: only a row still in flight is restored. */
async function failAndRestore(row: PayoutRow): Promise<boolean> {
  return db.transaction(async (tx) => {
    const failed = await tx
      .update(rentalPayouts)
      .set({ status: "failed" })
      .where(and(eq(rentalPayouts.id, row.id), inArray(rentalPayouts.status, IN_FLIGHT)))
      .returning({ id: rentalPayouts.id });
    if (failed.length === 0) return false;
    await tx
      .update(users)
      .set({ rentalBalance: sql`COALESCE(${users.rentalBalance}, 0) + ${row.netAmount}::numeric` })
      .where(eq(users.id, row.userId));
    await recordWalletEntry(tx, {
      userId: row.userId, kind: "withdrawal_reversal", amountCents: toCents(row.netAmount), currency: PLATFORM_CURRENCY,
      rentalPayoutId: row.id, idempotencyKey: withdrawalReversalKey(row.id),
    });
    return true;
  });
}

/** Never throws: it runs inside a failure handler, and the log line is what an admin searches for. */
async function flagForManualReview(row: PayoutRow, error: unknown) {
  try {
    console.error(
      `[payout] transfer outcome unknown for rental payout ${row.id} (user ${row.userId}, $${row.netAmount}); ` +
        `balance not restored, idempotency key ${payoutIdempotencyKey(row.id)}:`,
      error,
    );
    await db.update(rentalPayouts).set({ status: "manual_review" })
      .where(and(eq(rentalPayouts.id, row.id), inArray(rentalPayouts.status, IN_FLIGHT)));
  } catch (flagError) {
    try { console.error(`[payout] could not flag rental payout ${row.id} for manual review:`, flagError); } catch { /* nothing left to do */ }
  }
}

/** A concurrent replay of the same key is "in progress", not a refusal, so it must never restore the balance. */
function transferIsUncertain(error: unknown) {
  const value = error as any;
  return stripeOutcomeIsIndeterminate(error) ||
    value?.type === "StripeIdempotencyError" || value?.code === "idempotency_key_in_use";
}

function definitiveFailure(row: PayoutRow, error: unknown): PayoutOutcome {
  const code = (error as any)?.code;
  if (code === "balance_insufficient") {
    return {
      ok: false, status: 503, code: "PAYOUT_UNAVAILABLE", payoutId: row.id,
      error: "Payouts are temporarily unavailable. Nothing was sent and your balance is unchanged. Please try again later.",
    };
  }
  return {
    ok: false, status: 502, code: "PAYOUT_FAILED", payoutId: row.id,
    error: "Your bank payout could not be completed. Nothing was sent and the money is back in your balance.",
  };
}

/**
 * Sends the Stripe transfer for a reserved withdrawal. The transfer's idempotency key is derived from the
 * payout row's id, so any retry of the same withdrawal replays instead of paying twice.
 *  - Success: the row becomes paid_out.
 *  - Definitive Stripe refusal (including insufficient platform balance): the row becomes failed and the
 *    balance is restored in the same transaction.
 *  - Unknown result: the balance stays reserved and the row is flagged manual_review.
 */
export async function sendPayout(
  row: PayoutRow,
  destination: string,
  stripe: PayoutStripeClient,
  now: Date = new Date(),
): Promise<PayoutOutcome> {
  let transfer: { id: string };
  try {
    transfer = await stripe.transfers.create(
      {
        amount: Math.round(parseFloat(row.netAmount) * 100),
        currency: PLATFORM_CURRENCY, // wallet balances are paid out in the platform currency
        destination,
        description: `ShareSwap payout ${now.toISOString().split("T")[0]}`,
        metadata: { rentalPayoutId: String(row.id), userId: String(row.userId) },
      },
      { idempotencyKey: payoutIdempotencyKey(row.id) },
    );
  } catch (error) {
    if (transferIsUncertain(error)) {
      await flagForManualReview(row, error);
      return {
        ok: false, status: 502, code: "PAYOUT_UNCONFIRMED", payoutId: row.id,
        error: "We could not confirm your payout. Your balance is on hold while we check, so please don't submit it again.",
      };
    }
    console.error(`[payout] transfer for rental payout ${row.id} was refused:`, error);
    await failAndRestore(row);
    return definitiveFailure(row, error);
  }

  try {
    const [paid] = await db
      .update(rentalPayouts)
      .set({ status: "paid_out", stripeTransferId: transfer.id, paidOutAt: now })
      .where(and(eq(rentalPayouts.id, row.id), inArray(rentalPayouts.status, IN_FLIGHT)))
      .returning();
    if (paid) return { ok: true, payout: paid, transferId: transfer.id };
  } catch (error) {
    console.error(`[payout] rental payout ${row.id} was sent (${transfer.id}) but its row could not be settled:`, error);
  }
  // The money has left; never restore it. The row is left for a retry, which replays the same transfer.
  return { ok: true, payout: { ...row, status: "paid_out", stripeTransferId: transfer.id, paidOutAt: now }, transferId: transfer.id };
}

/** Looks up an unsettled withdrawal of this user that may be retried, or says why it may not. */
export async function findRetryablePayout(userId: number, payoutId: number, now: Date): Promise<{ row: PayoutRow } | { failure: PayoutFailure }> {
  const [row] = await db.select().from(rentalPayouts).where(and(
    eq(rentalPayouts.id, payoutId),
    eq(rentalPayouts.userId, userId),
    inArray(rentalPayouts.status, IN_FLIGHT),
  ));
  if (!row || row.requestId !== null) {
    return { failure: { ok: false, status: 404, code: "PAYOUT_NOT_FOUND", error: "There is no unfinished payout to retry." } };
  }
  const age = now.getTime() - new Date(row.createdAt ?? now).getTime();
  if (age > RETRY_WINDOW_MS) {
    return {
      failure: {
        ok: false, status: 409, code: "PAYOUT_REVIEW_REQUIRED", payoutId: row.id,
        error: "This payout is being reviewed by our team and can't be retried automatically.",
      },
    };
  }
  return { row };
}

/**
 * Moves a rental's held earnings into the owner's available balance when the handoff completes.
 * The held row is claimed with a conditional UPDATE and the balances change in the same transaction,
 * so the owner is credited exactly once however often this is reached. With no held row there is
 * nothing to release: it logs and credits nothing rather than inventing an amount.
 */
/** The slice of the Stripe client the "Rental Payment Ready" wording needs. */
export type PayoutReadinessStripe = { accounts: { retrieve(id: string): Promise<{ payouts_enabled?: boolean | null }> } };

/**
 * Whether the owner can cash out now: false with no payout account or with payouts not enabled; true when Stripe says payouts are
 * enabled; null when it cannot be told (no Stripe client given, or Stripe did not answer), in which case the usual wording is used.
 */
export async function ownerCanCashOut(ownerId: number, stripe?: PayoutReadinessStripe): Promise<boolean | null> {
  try {
    const [owner] = await db.select({ accountId: users.stripeConnectedAccountId }).from(users).where(eq(users.id, ownerId)).limit(1);
    if (!owner?.accountId) return false;
    if (!stripe) return null;
    const account = await stripe.accounts.retrieve(owner.accountId);
    return account.payouts_enabled === true;
  } catch (error) {
    console.error(`[payout] could not check whether owner ${ownerId} can cash out:`, error);
    return null;
  }
}

/** The "Rental Payment Ready" text. An owner who cannot cash out yet is asked to connect their bank; everyone else keeps the usual line. */
export function rentalPaymentReadyMessage(args: { net: number; itemName: string; toBalanceDollars: string; paidToDebtsCents: number; canCashOut: boolean | null }): string {
  const { net, itemName, toBalanceDollars, paidToDebtsCents, canCashOut } = args;
  const connect = canCashOut === false ? " Connect your bank to cash out." : "";
  if (paidToDebtsCents > 0) {
    const short = itemName.length > 20 ? `${itemName.slice(0, 20)}…` : itemName;
    return `$${net.toFixed(2)} earned from "${short}". $${(paidToDebtsCents / 100).toFixed(2)} went to a payment dispute you owe, and $${toBalanceDollars} is in your wallet.${connect}`;
  }
  if (canCashOut === false) return `$${net.toFixed(2)} from ${itemName} is ready.${connect}`;
  const short = itemName.length > 20 ? `${itemName.slice(0, 20)}…` : itemName;
  return `$${net.toFixed(2)} earned from "${short}" — ready to withdraw.`;
}

/**
 * Releases the held earnings of a rental to the owner, once the hold since the renter's charge has passed (EARNINGS_HOLD_DAYS).
 * Called at handoff and by the scheduled release job: whichever comes second is the one that releases, so the owner gets the
 * money at handoff or after the hold, whichever is later. Returns false (and leaves the payout held) while the hold is running.
 */
export async function releaseHeldRentalPayout(args: {
  requestId: number; ownerId: number; itemId: number; itemName: string; logTag: string; now?: Date; stripe?: PayoutReadinessStripe;
}): Promise<boolean> {
  const { requestId, ownerId, itemId, itemName, logTag } = args;
  const now = args.now ?? new Date();
  // Asked before the transaction (a Stripe call must not sit inside it): only used for the wording of the notification.
  const canCashOut = await ownerCanCashOut(ownerId, args.stripe);
  // The notification written in the transaction, sent as a push once it has committed.
  let pushCopy: { title: string; body: string } | null = null;
  const released = await db.transaction(async (tx) => {
    const [paidRequest] = await tx.select({ paymentCurrency: itemRequests.paymentCurrency }).from(itemRequests).where(eq(itemRequests.id, requestId)).limit(1);
    const currency = recordCurrency(paidRequest ?? {});
    // Only an amount in the wallet's currency is ever credited to the wallet. Earnings charged in another currency (the USD
    // requests from before the move to CAD) are never added to a CAD balance: the payout goes to admin review ('needs_review',
    // listed by GET /api/admin/payouts-needing-review) to be paid out by hand, and the owner is told it is being processed.
    const creditable = currency === PLATFORM_CURRENCY;
    // One payout per call: a rental has its own payout and, once an extension is paid, one more per extension, each released on its own hold
    // (the release job finds every held payout, so a second one is simply the next call).
    const eligibleSince = new Date(now.getTime() - EARNINGS_HOLD_MS);
    const [row] = await tx
      .update(rentalPayouts)
      .set(creditable ? { status: "released", releasedAt: now } : { status: "needs_review" })
      .where(and(
        eq(rentalPayouts.requestId, requestId),
        eq(rentalPayouts.status, "held"),
        lte(rentalPayouts.createdAt, eligibleSince),
        sql`${rentalPayouts.id} = (SELECT MIN(p.id) FROM rental_payouts p WHERE p.request_id = ${requestId} AND p.status = 'held' AND p.created_at <= ${eligibleSince})`,
      ))
      .returning({ id: rentalPayouts.id, netAmount: rentalPayouts.netAmount });
    if (!row) return null;
    const net = parseFloat(row.netAmount || "0");
    if (!creditable) {
      await tx.insert(requestLifecycleEvents).values({
        requestId, eventType: "RENTAL_EARNINGS_NOT_CREDITED", idempotencyKey: `rental-earnings-not-credited-${row.id}`,
        details: { rentalPayoutId: row.id, ownerId, amount: net.toFixed(2), currency, reason: "earnings are not in the wallet currency; paid out by hand" },
      }).onConflictDoNothing();
      const shortName = itemName.length > 20 ? `${itemName.slice(0, 20)}…` : itemName;
      const message = `$${net.toFixed(2)} earned from "${shortName}". We are processing this payment and will pay it to you directly; you don't need to do anything.`;
      await tx.insert(notifications).values({
        userId: ownerId, type: "payment_processing", title: "Rental payment being processed", message, itemId, requestId, isRead: false,
      });
      pushCopy = { title: "Rental payment being processed", body: message };
      return net;
    }
    // The earnings first pay any chargeback debt the owner has (oldest first); only the rest reaches the wallet balance.
    const paidToDebts = await payDebtsFromCredit(tx, ownerId, toCents(net), currency, rentalEarningKey(row.id));
    const toBalance = ((toCents(net) - paidToDebts) / 100).toFixed(2);
    await tx.update(users).set({
      pendingRentalBalance: sql`GREATEST(0, COALESCE(${users.pendingRentalBalance}, 0) - ${net})`,
      rentalBalance: sql`COALESCE(${users.rentalBalance}, 0) + ${toBalance}::numeric`,
    }).where(eq(users.id, ownerId));
    await recordWalletEntry(tx, {
      userId: ownerId, kind: "rental_payout", amountCents: toCents(net), currency,
      requestId, rentalPayoutId: row.id, idempotencyKey: rentalEarningKey(row.id),
    });
    const message = rentalPaymentReadyMessage({ net, itemName, toBalanceDollars: toBalance, paidToDebtsCents: paidToDebts, canCashOut });
    await tx.insert(notifications).values({
      userId: ownerId, type: "payment_received", title: "Rental Payment Ready", message, itemId, requestId, isRead: false,
    });
    pushCopy = { title: "Rental Payment Ready", body: message };
    return net;
  });
  if (pushCopy) {
    const { title, body } = pushCopy as { title: string; body: string };
    sendPushToUser(ownerId, { title, body, data: { screen: "notifications" } }, "payments").catch(() => {});
  }
  if (released === null) {
    const [stillHeld] = await db.select({ createdAt: rentalPayouts.createdAt }).from(rentalPayouts)
      .where(and(eq(rentalPayouts.requestId, requestId), eq(rentalPayouts.status, "held"))).limit(1);
    if (stillHeld) {
      const until = stillHeld.createdAt ? earningsNotBefore(stillHeld.createdAt).toISOString() : "the hold passes";
      console.log(`[${logTag}] request ${requestId}: rental earnings stay held until ${until}; the scheduled release will credit them`);
      return false;
    }
    // Reaching here again for a payout that is already released is normal (a retry, a sweep, a second path),
    // so it is not an error. Only a request that never had a held payout is worth a log line.
    const [already] = await db.select({ id: rentalPayouts.id }).from(rentalPayouts)
      .where(and(eq(rentalPayouts.requestId, requestId), inArray(rentalPayouts.status, ["released", "needs_review"]))).limit(1);
    if (already) console.log(`[${logTag}] request ${requestId}: rental earnings were already released`);
    else console.error(`[${logTag}] request ${requestId} has no held rental payout; the owner was not credited (never held)`);
    return false;
  }
  console.log(`[${logTag}] Released rental earnings $${released.toFixed(2)} to owner ${ownerId}`);
  return true;
}

/**
 * Request statuses whose held payout is not released by the recovery pass: voided ones, and disputed or
 * flagged ones, where an admin decides who gets the money.
 */
export const VOIDED_REQUEST_STATUSES = [
  "CANCELLED", "DECLINED", "REJECTED", "EXPIRED", "DEPOSIT_FAILED",
  "DISPUTED", "HANDOFF_DISPUTED", "HANDOFF_FLAGGED",
];

export type StrandedPayout = { requestId: number; ownerId: number; itemId: number; itemName: string };

/**
 * Held payouts of rentals whose handoff has already happened (handoff_confirmed_at is set by every path that
 * completes one). Earnings are released at handoff, so a payout still held for such a rental was missed: the
 * auto-confirm sweep used to skip the release, and a crash between the handoff commit and the release does the same.
 */
export async function findStrandedHeldPayouts(options: { onlyRequestIds?: number[]; now?: Date } = {}): Promise<StrandedPayout[]> {
  if (options.onlyRequestIds && options.onlyRequestIds.length === 0) return [];
  const now = options.now ?? new Date();
  return db
    .select({ requestId: rentalPayouts.requestId, ownerId: items.ownerId, itemId: items.id, itemName: items.name })
    .from(rentalPayouts)
    .innerJoin(itemRequests, eq(itemRequests.id, rentalPayouts.requestId))
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .where(and(
      eq(rentalPayouts.status, "held"),
      // Only those whose hold since the renter's charge has passed; the others are released later by the same job.
      lte(rentalPayouts.createdAt, new Date(now.getTime() - EARNINGS_HOLD_MS)),
      eq(itemRequests.requestType, "RENT"),
      isNotNull(itemRequests.handoffConfirmedAt),
      notInArray(itemRequests.status, VOIDED_REQUEST_STATUSES),
      ...(options.onlyRequestIds ? [inArray(rentalPayouts.requestId, options.onlyRequestIds)] : []),
    )) as Promise<StrandedPayout[]>;
}

/**
 * Releases every held payout whose handoff has happened and whose hold has passed. Run on a timer (the earnings release job) as
 * well as after a missed handoff release. Safe to run any number of times, and alongside the handoff paths.
 */
export async function releaseStrandedRentalPayouts(
  options: { dryRun?: boolean; onlyRequestIds?: number[]; now?: Date; stripe?: PayoutReadinessStripe } = {},
): Promise<{ found: number; released: number }> {
  const now = options.now ?? new Date();
  const stranded = await findStrandedHeldPayouts({ onlyRequestIds: options.onlyRequestIds, now });
  if (options.dryRun) {
    for (const row of stranded) console.log(`[payout-recovery] dry run: would release the held payout of request ${row.requestId} to owner ${row.ownerId}`);
    return { found: stranded.length, released: 0 };
  }
  let released = 0;
  for (const row of stranded) {
    try {
      if (await releaseHeldRentalPayout({ ...row, logTag: "Payout recovery", now, stripe: options.stripe })) released++;
    } catch (error) {
      console.error(`[payout-recovery] could not release the held payout of request ${row.requestId}:`, error);
    }
  }
  return { found: stranded.length, released };
}

/** How often the earnings release job looks for earnings whose hold has passed. */
export const EARNINGS_RELEASE_INTERVAL_MS = 5 * 60 * 1000;

/**
 * The scheduled job: credits the held earnings of every rental whose handoff has happened and whose hold since the renter's charge
 * has passed. Never throws (it runs on a timer); a failure is logged and the next run tries again.
 */
export async function runRentalEarningsRelease(now: Date = new Date(), onlyRequestIds?: number[], stripe?: PayoutReadinessStripe): Promise<{ found: number; released: number }> {
  try {
    const result = await releaseStrandedRentalPayouts({ now, onlyRequestIds, stripe });
    if (result.found > 0) console.log(`[earnings-release] found=${result.found} released=${result.released}`);
    return result;
  } catch (error) {
    console.error("[earnings-release] run failed:", error);
    return { found: 0, released: 0 };
  }
}
