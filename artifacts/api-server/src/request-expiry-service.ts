import {
  db,
  itemRequests,
  items,
  messages,
  notifications,
  rentalPayouts,
  requestLifecycleEvents,
  users,
} from "@workspace/db";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  claimDepositTerminalAction,
  releaseDepositTerminalClaim,
  resolveClaimedDepositIntents,
  type DepositRenewalStripeClient,
} from "./deposit-renewal-service";
import * as depositCopy from "./deposit-copy";
import { READ_EXPIRY_OFF, type ExpiryReadPolicy, type ReadCheckSummary } from "./job-switches";
import { computeHandoffCutoff, timezoneForRequest } from "./request-dates";
import { buildRefundLedgerRows, insertRefundLedger, refundUpfrontCharges, type LedgerRow } from "./request-refunds";
import { classifyDepositState, expiredReasonFor } from "./deposit-state";
import * as copy from "./request-expiry-copy";
import { runExchangeExpirySweep } from "./exchange-expiry-service";
import { releaseHold } from "./sharecoin-funds";
import { handoffOwnerWarningEnabled } from "./handoff-flags";
import { publicName } from "./public-identity";

// A BORROW/RENT request that nobody handed off before its late-handoff cutoff
// moves to EXPIRED (final, and separate from CANCELLED/DECLINED).
//
//   - Only ACCEPTED and DEPOSIT_CONFIRMED expire. AWAITING_HANDOFF_CONFIRM means
//     someone already confirmed, so it is never expired here.
//   - The cutoff is derived from the agreed dates (see computeHandoffCutoff);
//     nothing here moves dates or recalculates ShareCoins.
//   - Money is only ever released: the deposit authorization is cancelled (never
//     captured) and any rental fee charged up front is refunded in full.
//
// Expiry is checked wherever a request is read or redeemed (expireRequestIfDue,
// guardHandoffWindow, expireDueRequestsForUser) and, separately, by
// runRequestExpirySweep. The read-path check follows the "request-expiry-on-read" switch
// (deps.readPolicy): live expires, dry-run only logs, off does nothing, and a switch that
// cannot be read counts as off. guardHandoffWindow refuses handoffs after the cutoff in every
// mode: the switch only decides whether the request is also moved to EXPIRED. Nothing in this module schedules itself: the sweep only
// runs if something calls it (scripts/run-scheduled-jobs.ts, from a Scheduled Deployment).
//
// Races are settled by the same fence the cancel flow uses. The expiry claims the
// row (claimDepositTerminalAction: row lock + operation token), re-checks status
// and cutoff under that lock, and every handoff route refuses to move a request
// that carries an operation token. Whichever side commits first wins; the loser
// changes nothing.

export const EXPIRABLE_STATUSES = ["ACCEPTED", "DEPOSIT_CONFIRMED"] as const;
export const EXPIRABLE_REQUEST_TYPES = ["BORROW", "RENT"] as const;
/** The "hand off soon" reminder goes out this long before the cutoff. */
export const HANDOFF_REMINDER_LEAD_MS = 4 * 3_600_000;
/** Per-read cap so listing a user's requests never turns into a long batch of Stripe calls. */
const MAX_LAZY_EXPIRIES_PER_CALL = 10;

export type ExpiryRequest = typeof itemRequests.$inferSelect;

export interface RequestExpiryDeps {
  stripe: DepositRenewalStripeClient;
  /** Runs after an expiry commits; failures are ignored. */
  onItemFreed?: (itemId: number, itemName: string) => void | Promise<void>;
  /** Native push; failures are ignored. */
  push?: (
    userId: number,
    payload: { title: string; body: string; data?: Record<string, unknown> },
  ) => void | Promise<void>;
  /**
   * What the read-path check may do right now (live / dry-run / off, and an optional max cutoff age).
   * Absent means off: a caller that does not say never expires anything on read.
   */
  readPolicy?: () => Promise<ExpiryReadPolicy>;
  /** Told what each read-path check did (not called when it is off); failures are ignored. */
  onReadCheck?: (summary: ReadCheckSummary) => void | Promise<void>;
  /** Dry-run lines; defaults to console.log. */
  log?: (line: string) => void;
}

/** Fail closed: a missing or throwing policy is off. */
async function currentReadPolicy(deps: RequestExpiryDeps): Promise<ExpiryReadPolicy> {
  if (!deps.readPolicy) return READ_EXPIRY_OFF;
  try {
    return await deps.readPolicy();
  } catch {
    return READ_EXPIRY_OFF;
  }
}

/** With a max cutoff age, requests whose cutoff passed longer ago are left to the silent cleanup. */
function withinReadMaxAge(cutoff: Date, now: Date, policy: ExpiryReadPolicy): boolean {
  return policy.maxCutoffAgeMs === null || cutoff.getTime() >= now.getTime() - policy.maxCutoffAgeMs;
}

const MAX_REPORTED_DRY_RUN_REQUESTS = 2000;
const reportedDryRun = new Set<number>();

/** Read-path dry-run: logs only, once per request per process (an inbox is read over and over). */
function logReadDryRun(deps: RequestExpiryDeps, requestId: number, cutoff: Date) {
  if (reportedDryRun.has(requestId)) return;
  if (reportedDryRun.size >= MAX_REPORTED_DRY_RUN_REQUESTS) reportedDryRun.clear();
  reportedDryRun.add(requestId);
  (deps.log ?? console.log)(
    `[request-expiry] DRY-RUN (on read) would expire request ${requestId} — cutoff ${cutoff.toISOString()}`,
  );
}

async function reportReadCheck(deps: RequestExpiryDeps, summary: ReadCheckSummary) {
  if (!deps.onReadCheck || summary.mode === "off") return;
  try {
    await deps.onReadCheck(summary);
  } catch {
    // Bookkeeping only.
  }
}

const isExpirableStatus = (status: string | null | undefined) =>
  (EXPIRABLE_STATUSES as readonly string[]).includes(status ?? "");
const isExpirableType = (type: string | null | undefined) =>
  (EXPIRABLE_REQUEST_TYPES as readonly string[]).includes(type ?? "");

type CutoffFields = Pick<
  ExpiryRequest,
  "startDate" | "endDate" | "counterStartDate" | "counterEndDate"
>;

/** Agreed dates are the counter-proposal when there is one, as everywhere else. */
export function requestHandoffCutoff(request: CutoffFields): Date | null {
  return computeHandoffCutoff(
    request.counterStartDate || request.startDate,
    request.counterEndDate || request.endDate,
    timezoneForRequest(request),
  );
}

/** True when this request is BORROW/RENT, still unfulfilled, and past its cutoff. */
export function isDueForExpiry(
  request: CutoffFields & Pick<ExpiryRequest, "status" | "requestType">,
  now: Date,
): boolean {
  if (!isExpirableStatus(request.status) || !isExpirableType(request.requestType)) return false;
  const cutoff = requestHandoffCutoff(request);
  return cutoff !== null && now.getTime() > cutoff.getTime();
}

export type ExpireOutcome =
  | { status: "expired"; requestId: number; cutoff: Date }
  | { status: "not_applicable" | "not_due"; requestId: number }
  | { status: "busy"; requestId: number; reason: string }
  | { status: "failed"; requestId: number; error: string };

export interface ExpireOptions {
  /**
   * Historical cleanup: money is still released and the item still frees up, but nobody is
   * notified (no bell notification, push or availability alert). The request is stamped as
   * expired at its cutoff, and its chat messages are dated then, so an old chat does not
   * look new or restart the 7-day archive clock.
   */
  silent?: boolean;
}

/**
 * Expire one request if (and only if) it is due. Safe to call on every read and
 * redemption, from several processes at once, and again after a failure.
 */
export async function expireRequestIfDue(
  requestId: number,
  deps: RequestExpiryDeps,
  now: Date = new Date(),
  options: ExpireOptions = {},
): Promise<ExpireOutcome> {
  const silent = options.silent === true;
  const [row] = await db
    .select()
    .from(itemRequests)
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .where(eq(itemRequests.id, requestId))
    .limit(1);
  if (!row) return { status: "not_applicable", requestId };
  if (!isExpirableStatus(row.item_requests.status) || !isExpirableType(row.item_requests.requestType)) {
    return { status: "not_applicable", requestId };
  }
  if (!requestHandoffCutoff(row.item_requests)) return { status: "not_applicable", requestId };
  if (!isDueForExpiry(row.item_requests, now)) return { status: "not_due", requestId };

  const claim = await claimDepositTerminalAction(requestId, "cancel", now);
  if (claim.status !== "claimed") {
    return { status: "busy", requestId, reason: claim.reason };
  }
  const request = claim.request;

  // Re-check under the row lock: a handoff, cancellation or date change may have won.
  if (!isExpirableStatus(request.status)) {
    await releaseDepositTerminalClaim(claim);
    return { status: "not_applicable", requestId };
  }
  const cutoff = requestHandoffCutoff(request);
  if (!cutoff || !isDueForExpiry(request, now)) {
    await releaseDepositTerminalClaim(claim);
    return { status: "not_due", requestId };
  }

  let feeRefunded = false;
  let depositFeeRefunded = false;
  let rentalFeeRefunded = false;
  let ledger: LedgerRow[] = [];
  try {
    // Fees first, the deposit last: if the last step fails, the request still has its deposit
    // protection and a retry finishes the job (every call is keyed, "already done" is success).
    const upfront = await refundUpfrontCharges(request, deps.stripe, { keyPrefix: "expire" });
    feeRefunded = upfront.length > 0;
    const releases = await resolveClaimedDepositIntents(claim, deps.stripe, "cancel", {
      cancelIdempotencyKey: (paymentIntentId) => `expire-${requestId}-${paymentIntentId}`,
    });
    depositFeeRefunded = releases.some((r) => (r.refundedFeeCents ?? 0) > 0);
    // A paid rental came back whole (paid on its own, or as part of the combined payment): the stamp names the rental fee.
    rentalFeeRefunded =
      request.requestType === "RENT" &&
      (depositFeeRefunded || releases.some((r) => (r.rentalRefundedCents ?? 0) > 0) || upfront.some((refund) => refund.kind === "rental_refund" && Boolean(refund.refundId)));
    ledger = await buildRefundLedgerRows(deps.stripe, request, upfront, releases);
  } catch (error) {
    // Drop the claim so the next read or sweep retries; every Stripe call above
    // uses a deterministic idempotency key, so the retry cannot double-act.
    await releaseDepositTerminalClaim(claim).catch(() => {});
    const message = error instanceof Error ? error.message : String(error);
    // The request stays unexpired and its deposit untouched in our records; logged here so
    // every caller (read, redeem, sweep) leaves a trace.
    console.error(
      `[request-expiry] could not expire request ${requestId} (deposit intent ${request.depositPaymentIntentId ?? "none"}); left unexpired, will retry: ${message}`,
    );
    return { status: "failed", requestId, error: message };
  }

  const ownerId = row.items.ownerId!;
  const borrowerId = request.requesterId!;
  const hadDeposit = Boolean(request.depositPaymentIntentId);

  const finalized = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(itemRequests)
      .set({
        status: copy.REQUEST_EXPIRED_STATUS,
        expiredAt: silent ? cutoff : now,
        // Whether a deposit was already paid, for a future no-show report.
        expiredReason: expiredReasonFor(classifyDepositState(request)),
        // The handoff code dies with the request.
        handoffPin: null,
        depositStatus: hadDeposit ? "released" : null,
        depositReleasedAt: hadDeposit ? now : null,
        depositPreviousPaymentIntentId: null,
        depositRenewalStatus: null,
        depositOperationToken: null,
        depositOperationType: null,
      })
      .where(
        and(
          eq(itemRequests.id, requestId),
          inArray(itemRequests.status, [...EXPIRABLE_STATUSES]),
          eq(itemRequests.depositRenewalStatus, "terminal_action"),
          eq(itemRequests.depositOperationToken, claim.operationToken),
          request.depositPaymentIntentId
            ? eq(itemRequests.depositPaymentIntentId, request.depositPaymentIntentId)
            : isNull(itemRequests.depositPaymentIntentId),
        ),
      )
      .returning({ id: itemRequests.id });
    if (!claimed) return false;

    // The coins reserved for this borrow or swap are free again.
    await releaseHold(tx, requestId, "expired");
    await insertRefundLedger(tx, requestId, "expiry", ledger);

    // The item frees up for other neighbours.
    await tx.update(items).set({ isAvailable: true, updatedAt: now }).where(eq(items.id, row.items.id));

    // Void any held rental payout and reverse the owner's pending balance.
    const [heldPayout] = await tx
      .select({ id: rentalPayouts.id, netAmount: rentalPayouts.netAmount, userId: rentalPayouts.userId })
      .from(rentalPayouts)
      .where(and(eq(rentalPayouts.requestId, requestId), eq(rentalPayouts.status, "held")))
      .limit(1);
    if (heldPayout) {
      await tx.update(rentalPayouts).set({ status: "cancelled" }).where(eq(rentalPayouts.id, heldPayout.id));
      const reverseAmount = parseFloat(heldPayout.netAmount || "0");
      if (reverseAmount > 0) {
        await tx
          .update(users)
          .set({ pendingRentalBalance: sql`GREATEST(0, COALESCE(${users.pendingRentalBalance}, 0) - ${reverseAmount})` })
          .where(eq(users.id, heldPayout.userId));
      }
    }

    await tx.insert(messages).values({
      content: copy.expiredChat(cutoff),
      senderId: ownerId,
      receiverId: borrowerId,
      messageType: "system",
      requestId,
      ...(silent ? { createdAt: cutoff, isRead: true } : {}),
    });
    if (hadDeposit && request.depositMethod !== "in_person") {
      await tx.insert(messages).values({
        content:
          request.depositMode === "refundable_charge"
            ? depositCopy.refundableRefundedChat(request.trustDepositAmount ?? 0, depositFeeRefunded, rentalFeeRefunded)
            : depositCopy.holdReleasedChat(request.trustDepositAmount ?? 0),
        senderId: ownerId,
        receiverId: borrowerId,
        messageType: "system",
        requestId,
        ...(silent ? { createdAt: cutoff, isRead: true } : {}),
      });
    }

    const borrowerNotice = copy.expiredBorrowerNotice(row.items.name, cutoff, {
      depositReleased: hadDeposit,
      feeRefunded,
    });
    const ownerNotice = copy.expiredOwnerNotice(row.items.name, cutoff);
    if (silent) return { borrowerNotice, ownerNotice };
    await tx.insert(notifications).values([
      { userId: borrowerId, type: copy.REQUEST_EXPIRED_NOTIFICATION_TYPE, title: borrowerNotice.title, message: borrowerNotice.message, itemId: row.items.id, requestId },
      { userId: ownerId, type: copy.REQUEST_EXPIRED_NOTIFICATION_TYPE, title: ownerNotice.title, message: ownerNotice.message, itemId: row.items.id, requestId },
    ]);
    return { borrowerNotice, ownerNotice };
  });

  if (!finalized) {
    // The claim was superseded between the Stripe calls and the commit. Nothing
    // was changed here; whoever superseded it owns the row now.
    return { status: "busy", requestId, reason: "Request changed before it could expire" };
  }

  if (!silent && deps.push) {
    const data = { screen: "chat", requestId, itemId: row.items.id };
    await Promise.resolve(deps.push(borrowerId, { title: finalized.borrowerNotice.title, body: finalized.borrowerNotice.message, data })).catch(() => {});
    await Promise.resolve(deps.push(ownerId, { title: finalized.ownerNotice.title, body: finalized.ownerNotice.message, data })).catch(() => {});
  }
  if (!silent && deps.onItemFreed) {
    await Promise.resolve(deps.onItemFreed(row.items.id, row.items.name)).catch(() => {});
  }
  return { status: "expired", requestId, cutoff };
}

export type HandoffWindowGuard =
  | { blocked: false }
  | {
      blocked: true;
      code: typeof copy.REQUEST_EXPIRED_CODE;
      error: string;
      cutoff: Date | null;
      /** True once the request is stored as EXPIRED; false while it is past its cutoff but still being expired. */
      expired: boolean;
    };

/**
 * Call before accepting any handoff, payment or code redemption on a request.
 * Blocks the action whenever the window is closed, in every read-path mode, even if the
 * expiry itself could not (or may not) complete: dry-run and off never change the request,
 * and a Stripe outage cannot reopen the window. Whether the request is also expired
 * follows the read policy: live expires it, dry-run only logs, off does nothing.
 */
export async function guardHandoffWindow(
  requestId: number,
  deps: RequestExpiryDeps,
  now: Date = new Date(),
): Promise<HandoffWindowGuard> {
  const [request] = await db.select().from(itemRequests).where(eq(itemRequests.id, requestId)).limit(1);
  if (!request) return { blocked: false };
  if (request.status === copy.REQUEST_EXPIRED_STATUS) {
    const cutoff = requestHandoffCutoff(request);
    return { blocked: true, code: copy.REQUEST_EXPIRED_CODE, error: copy.requestExpiredError(cutoff), cutoff, expired: true };
  }
  if (!isDueForExpiry(request, now)) return { blocked: false };

  const cutoff = requestHandoffCutoff(request);
  const policy = await currentReadPolicy(deps);
  let expired = false;
  let wouldExpire = 0;
  if (cutoff && policy.mode !== "off" && withinReadMaxAge(cutoff, now, policy)) {
    if (policy.mode === "live") {
      const outcome = await expireRequestIfDue(requestId, deps, now);
      expired = outcome.status === "expired";
    } else {
      logReadDryRun(deps, requestId, cutoff);
      wouldExpire = 1;
    }
  }
  await reportReadCheck(deps, { mode: policy.mode, expired: expired ? 1 : 0, wouldExpire });
  return {
    blocked: true,
    code: copy.REQUEST_EXPIRED_CODE,
    error: copy.requestExpiredError(cutoff),
    cutoff,
    expired,
  };
}

/**
 * Read-time check for a user's own requests (as borrower or owner). Follows the read policy:
 * off returns 0 without touching the database, dry-run only logs what would expire.
 */
export async function expireDueRequestsForUser(
  userId: number,
  deps: RequestExpiryDeps,
  now: Date = new Date(),
): Promise<number> {
  const policy = await currentReadPolicy(deps);
  if (policy.mode === "off") return 0;
  const rows = await db
    .select({
      id: itemRequests.id,
      status: itemRequests.status,
      requestType: itemRequests.requestType,
      startDate: itemRequests.startDate,
      endDate: itemRequests.endDate,
      counterStartDate: itemRequests.counterStartDate,
      counterEndDate: itemRequests.counterEndDate,
    })
    .from(itemRequests)
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .where(
      and(
        inArray(itemRequests.status, [...EXPIRABLE_STATUSES]),
        inArray(itemRequests.requestType, [...EXPIRABLE_REQUEST_TYPES]),
        or(eq(itemRequests.requesterId, userId), eq(items.ownerId, userId)),
      ),
    );

  const due = rows
    .filter((r) => isDueForExpiry(r, now))
    .filter((r) => {
      const cutoff = requestHandoffCutoff(r);
      return cutoff !== null && withinReadMaxAge(cutoff, now, policy);
    });
  let expired = 0;
  let wouldExpire = 0;
  if (policy.mode === "dry-run") {
    for (const row of due.slice(0, MAX_LAZY_EXPIRIES_PER_CALL)) {
      logReadDryRun(deps, row.id, requestHandoffCutoff(row)!);
      wouldExpire++;
    }
  } else {
    for (const row of due.slice(0, MAX_LAZY_EXPIRIES_PER_CALL)) {
      try {
        const outcome = await expireRequestIfDue(row.id, deps, now);
        if (outcome.status === "expired") expired++;
      } catch (error) {
        console.error(`[request-expiry] error expiring request ${row.id}:`, error);
      }
    }
  }
  await reportReadCheck(deps, { mode: policy.mode, expired, wouldExpire });
  return expired;
}

// ── Sweep ─────────────────────────────────────────────────────────────────────

export interface RequestExpiryCandidate {
  requestId: number;
  action: "expire" | "remind";
  itemName: string;
  cutoff: Date;
}

export interface RequestExpirySweepOptions {
  now?: Date;
  /** Select and report only; change nothing (no expiry and no reminders). */
  dryRun?: boolean;
  /** Report what would expire but do not expire it. Reminders still go out unless `reminders` is false. */
  expireDryRun?: boolean;
  /**
   * The owner-only warning 24 hours before the cutoff when the code has not been entered (borrows and rentals, courier included).
   * Sent only when expiry is live (not `dryRun`, not `expireDryRun`). Separate from `reminders`; defaults to the HANDOFF_OWNER_WARNING switch (on).
   */
  ownerWarning?: boolean;
  /** Send the "hand off soon" reminder. Default true. When false, reminder candidates are not even reported. */
  reminders?: boolean;
  /**
   * Only expire requests whose cutoff passed no more than this long ago. Older ones are
   * left for the silent cleanup script so a first run never notifies about long-dead requests.
   * Unset = no limit.
   */
  maxCutoffAgeMs?: number;
  /** Restrict to these requests (tests, so they never touch unrelated rows). */
  onlyRequestIds?: number[];
}

export interface RequestExpirySweepResult {
  expiredCount: number;
  remindedCount: number;
  /** Owner warnings sent: "[name] hasn't entered the handoff code". */
  warnedCount?: number;
  failedCount: number;
  dryRun: boolean;
  candidates: RequestExpiryCandidate[];
}

/**
 * One pass over every unfulfilled BORROW/RENT request: expire what is past its
 * cutoff, and remind both people about what is inside the reminder window.
 * No in-process timer calls this; scripts/run-scheduled-jobs.ts does, with expiry in dry-run
 * and reminders on until someone switches it live (SCHEDULED_JOBS_EXPIRY_MODE).
 */
export async function runRequestExpirySweep(
  deps: RequestExpiryDeps,
  options: RequestExpirySweepOptions = {},
): Promise<RequestExpirySweepResult> {
  const now = options.now ?? new Date();
  const dryRun = options.dryRun === true;
  const expireDryRun = dryRun || options.expireDryRun === true;
  const remindersEnabled = options.reminders !== false;
  const ownerWarningEnabled = options.ownerWarning ?? handoffOwnerWarningEnabled();
  const oldestCutoffMs =
    options.maxCutoffAgeMs === undefined ? null : now.getTime() - options.maxCutoffAgeMs;
  const result: RequestExpirySweepResult = {
    expiredCount: 0,
    remindedCount: 0,
    failedCount: 0,
    dryRun: expireDryRun,
    candidates: [],
  };

  const rows = await db
    .select()
    .from(itemRequests)
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .where(
      and(
        inArray(itemRequests.status, [...EXPIRABLE_STATUSES]),
        inArray(itemRequests.requestType, [...EXPIRABLE_REQUEST_TYPES]),
        ...(options.onlyRequestIds ? [inArray(itemRequests.id, options.onlyRequestIds)] : []),
      ),
    );

  for (const row of rows) {
    const request = row.item_requests;
    const cutoff = requestHandoffCutoff(request);
    if (!cutoff) continue;
    const nowMs = now.getTime();

    if (nowMs > cutoff.getTime()) {
      if (oldestCutoffMs !== null && cutoff.getTime() < oldestCutoffMs) continue;
      result.candidates.push({ requestId: request.id, action: "expire", itemName: row.items.name, cutoff });
      if (expireDryRun) continue;
      const outcome = await expireRequestIfDue(request.id, deps, now);
      if (outcome.status === "expired") result.expiredCount++;
      if (outcome.status === "failed") result.failedCount++;
      continue;
    }

    // Only when the expiry job is live: in dry-run (expireDryRun) nobody is warned.
    if (ownerWarningEnabled && !expireDryRun && nowMs >= cutoff.getTime() - copy.HANDOFF_CODE_WARNING_LEAD_MS) {
      if (await sendOwnerCodeWarning(request, row.items, cutoff, deps)) result.warnedCount = (result.warnedCount ?? 0) + 1;
    }

    if (!remindersEnabled) continue;
    const reminderDue = nowMs >= cutoff.getTime() - HANDOFF_REMINDER_LEAD_MS && !request.expiryReminderSentAt;
    if (!reminderDue) continue;
    result.candidates.push({ requestId: request.id, action: "remind", itemName: row.items.name, cutoff });
    if (dryRun) continue;
    if (await sendHandoffReminder(request, row.items, cutoff, deps, now)) result.remindedCount++;
  }

  // Accepted swaps and gifts have no dates or deposit; they expire at the end of the 7th day after acceptance
  // (exchange-expiry-service.ts).
  const swaps = await runExchangeExpirySweep(deps, {
    now,
    dryRun,
    expireDryRun: options.expireDryRun,
    reminders: options.reminders,
    maxCutoffAgeMs: options.maxCutoffAgeMs,
    onlyRequestIds: options.onlyRequestIds,
  });
  result.expiredCount += swaps.expiredCount;
  result.remindedCount += swaps.remindedCount;
  result.failedCount += swaps.failedCount;
  result.candidates.push(...swaps.candidates);
  return result;
}

/**
 * "[name] hasn't entered the handoff code. If you've handed it over, ask them to enter it before [date, time], or the request will expire." To the owner only, once
 * per request and cutoff (the lifecycle event's idempotency key is the claim), and only while the code has not been used.
 * Courier deliveries are included.
 */
async function sendOwnerCodeWarning(
  request: ExpiryRequest,
  item: { id: number; name: string; ownerId: number | null },
  cutoff: Date,
  deps: RequestExpiryDeps,
): Promise<boolean> {
  if (!item.ownerId || !request.requesterId) return false;
  if (request.pinUsed === true) return false;
  const claimed = await db.insert(requestLifecycleEvents).values({
    requestId: request.id, eventType: "HANDOFF_CODE_WARNING_SENT", idempotencyKey: `handoff-code-warning-${request.id}-${cutoff.getTime()}`,
    details: { cutoff: cutoff.toISOString() },
  }).onConflictDoNothing().returning({ id: requestLifecycleEvents.id });
  if (claimed.length === 0) return false;

  const [requester] = await db.select({ displayName: users.displayName, username: users.username }).from(users).where(eq(users.id, request.requesterId)).limit(1);
  const notice = copy.handoffCodeWarning(publicName(requester) || (request.requestType === "RENT" ? "The renter" : "The borrower"), cutoff);
  await db.insert(notifications).values({
    userId: item.ownerId, type: copy.HANDOFF_CODE_WARNING_NOTIFICATION_TYPE, title: notice.title, message: notice.message, itemId: item.id, requestId: request.id,
  });
  if (deps.push) {
    await Promise.resolve(deps.push(item.ownerId, { title: notice.title, body: notice.message, data: { screen: "chat", requestId: request.id, itemId: item.id } })).catch(() => {});
  }
  return true;
}

/** At-most-once: the conditional update on expiry_reminder_sent_at is the claim. */
async function sendHandoffReminder(
  request: ExpiryRequest,
  item: { id: number; name: string; ownerId: number | null },
  cutoff: Date,
  deps: RequestExpiryDeps,
  now: Date,
): Promise<boolean> {
  const notice = copy.handoffReminder(item.name, cutoff);
  const recipients = [request.requesterId, item.ownerId].filter((id): id is number => typeof id === "number");

  const sent = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(itemRequests)
      .set({ expiryReminderSentAt: now })
      .where(
        and(
          eq(itemRequests.id, request.id),
          isNull(itemRequests.expiryReminderSentAt),
          inArray(itemRequests.status, [...EXPIRABLE_STATUSES]),
        ),
      )
      .returning({ id: itemRequests.id });
    if (!claimed) return false;
    await tx.insert(notifications).values(
      recipients.map((userId) => ({
        userId,
        type: copy.HANDOFF_REMINDER_NOTIFICATION_TYPE,
        title: notice.title,
        message: notice.message,
        itemId: item.id,
        requestId: request.id,
      })),
    );
    return true;
  });

  if (sent && deps.push) {
    for (const userId of recipients) {
      await Promise.resolve(
        deps.push(userId, {
          title: notice.title,
          body: notice.message,
          data: { screen: "chat", requestId: request.id, itemId: item.id },
        }),
      ).catch(() => {});
    }
  }
  return sent;
}
