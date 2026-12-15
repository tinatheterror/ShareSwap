import {
  db,
  itemRequests,
  items,
  messages,
  notifications,
} from "@workspace/db";
import { isHoldBorrow } from "./deposit-timing";
import { and, eq, gte, inArray, lt } from "drizzle-orm";
import * as depositCopy from "./deposit-copy";
import { notifyAvailabilitySubscribers } from "./availability-subscribers";

// Handoff deadline transition, shared by the web-polled endpoint
// (POST /api/requests/check-handoff-deadlines) and the server interval:
//   - ACCEPTED, in-app deposit unpaid 48h after acceptance -> CANCELLED (not a borrow with a deposit HOLD: that cannot be paid until the day before it starts)
// A handoff is confirmed by the code alone, so there is no auto-confirm and no flagging: a request nobody handed over expires
// at its handoff cutoff (request-expiry-service.ts).
//
// The transition is claimed with UPDATE ... WHERE status = <expected> inside a transaction and its side effects only run if
// that claim changed a row, so the endpoint, the interval and several server instances can overlap safely.

export const DEPOSIT_PAYMENT_TIMEOUT_MS = 48 * 3_600_000;
export const HANDOFF_SWEEP_INTERVAL_MS = 60_000;
/** The interval only acts on transitions whose deadline passed within this window. */
export const HANDOFF_SWEEP_MAX_DEADLINE_AGE_MS = 3 * 24 * 3_600_000;

export type HandoffSweepMode = "off" | "dry-run" | "live";

/** Anything other than an explicit "off" or "live" is a dry run, never a live one. */
export function resolveHandoffSweepMode(raw: string | undefined): HandoffSweepMode {
  const value = raw?.trim().toLowerCase();
  if (value === "live") return "live";
  if (value === "off") return "off";
  return "dry-run";
}

export type HandoffTransition = "deposit_timeout";

export interface HandoffDeadlineCandidate {
  requestId: number;
  transition: HandoffTransition;
  requestType: string;
  itemName: string;
  deadline: Date;
  detail: string;
}

/** The request types the scheduled sweep looks at. */
export const HANDOFF_SWEEP_REQUEST_TYPES = ["BORROW", "RENT", "SWAP", "GIFT"] as const;

export interface HandoffDeadlineOptions {
  now?: Date;
  /** Select and report candidates only; change nothing. */
  dryRun?: boolean;
  /** Only act on transitions whose deadline passed within this window. Unset = no limit. */
  maxDeadlineAgeMs?: number;
  /** Restrict to these requests (tests, so they never touch unrelated rows). */
  onlyRequestIds?: number[];
  /**
   * Only act on requests of these types. Unset = every type. The deposit timeout only ever applies to RENT and BORROW, so
   * asking for other types alone skips it.
   */
  requestTypes?: readonly string[];
}

export interface HandoffDeadlineResult {
  depositExpiredCount: number;
  dryRun: boolean;
  /** Dry runs: what would change. Live runs: empty. */
  candidates: HandoffDeadlineCandidate[];
}

// The borrow price formula lives in sharecoin-funds.ts, the one place that decides what a ShareCoin action costs.
import { calcBorrowShareCoinCost, releaseHold } from "./sharecoin-funds";
export { calcBorrowShareCoinCost };

const short = (name: string, max: number) => (name.length > max ? name.slice(0, max) + "…" : name);

export async function processHandoffDeadlines(
  options: HandoffDeadlineOptions = {},
): Promise<HandoffDeadlineResult> {
  const now = options.now ?? new Date();
  const dryRun = options.dryRun === true;
  const earliestDeadline =
    options.maxDeadlineAgeMs === undefined
      ? null
      : new Date(now.getTime() - options.maxDeadlineAgeMs);
  const scope = options.onlyRequestIds
    ? [inArray(itemRequests.id, options.onlyRequestIds)]
    : [];

  const result: HandoffDeadlineResult = {
    depositExpiredCount: 0,
    dryRun,
    candidates: [],
  };

  // ── Deposit timeout: ACCEPTED requests where deposit not paid within 48hrs ──
  const depositDeadline = new Date(now.getTime() - DEPOSIT_PAYMENT_TIMEOUT_MS);
  const earliestAccepted = earliestDeadline
    ? new Date(earliestDeadline.getTime() - DEPOSIT_PAYMENT_TIMEOUT_MS)
    : null;
  const depositTypes = (["RENT", "BORROW"] as const).filter((t) => !options.requestTypes || options.requestTypes.includes(t));
  const depositExpiredAll = depositTypes.length === 0 ? [] : await db
    .select()
    .from(itemRequests)
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .where(
      and(
        eq(itemRequests.status, "ACCEPTED"),
        eq(itemRequests.depositMethod, "in_app"),
        inArray(itemRequests.requestType, [...depositTypes]),
        lt(itemRequests.acceptedAt, depositDeadline),
        ...(earliestAccepted ? [gte(itemRequests.acceptedAt, earliestAccepted)] : []),
        ...scope,
      ),
    );
  // A borrow whose deposit is a HOLD cannot be paid until the day before it starts (deposit-timing.ts), so waiting 48 hours from
  // acceptance would cancel most of them before the button opens. They are not timed out here; the handoff cutoff still ends them.
  const depositExpired = depositExpiredAll.filter((row) => !isHoldBorrow(row.item_requests));

  for (const row of depositExpired) {
    const reqId = row.item_requests.id;
    const ownerId2 = row.items.ownerId!;
    const requesterId2 = row.item_requests.requesterId!;

    if (dryRun) {
      result.candidates.push({
        requestId: reqId,
        transition: "deposit_timeout",
        requestType: row.item_requests.requestType,
        itemName: row.items.name,
        deadline: new Date(row.item_requests.acceptedAt!.getTime() + DEPOSIT_PAYMENT_TIMEOUT_MS),
        detail: "ACCEPTED -> CANCELLED (in-app deposit not paid within 48h); item set available; no hold exists to release",
      });
      result.depositExpiredCount++;
      continue;
    }

    const cancelled = await db.transaction(async (tx) => {
      const [claimed] = await tx.update(itemRequests)
        .set({ status: "CANCELLED", unarchivedAt: new Date() })
        .where(and(eq(itemRequests.id, reqId), eq(itemRequests.status, "ACCEPTED")))
        .returning({ id: itemRequests.id });
      if (!claimed) return false;
      // The coins reserved for this borrow or swap are free again.
      await releaseHold(tx, reqId, "deposit_timeout");

      await tx.update(items)
        .set({ isAvailable: true, updatedAt: new Date() })
        .where(eq(items.id, row.items.id));

      await tx.insert(messages).values({
        content: depositCopy.TRANSACTION_EXPIRED_HOLD_CHAT,
        senderId: ownerId2,
        receiverId: requesterId2,
        messageType: "system",
        requestId: reqId,
      });

      const itemShort = short(row.items.name, 22);
      await tx.insert(notifications).values([
        { userId: ownerId2, type: "request_expired", title: "Transaction Expired", message: depositCopy.transactionExpiredHoldBody(itemShort), itemId: row.items.id, requestId: reqId },
        { userId: requesterId2, type: "request_expired", title: "Transaction Expired", message: depositCopy.transactionExpiredHoldBody(itemShort), itemId: row.items.id, requestId: reqId },
      ]);
      return true;
    });

    if (cancelled) {
      result.depositExpiredCount++;
      // The item is free again: anyone waiting for it is told (after the cancellation committed).
      await notifyAvailabilitySubscribers(row.items.id, row.items.name);
    }
  }

  return result;
}

// ── Interval wrapper ───────────────────────────────────────────────────────────

const reportedCandidates = new Set<string>();

function describeCandidate(candidate: HandoffDeadlineCandidate): string {
  return (
    `request ${candidate.requestId} (${candidate.requestType}, "${short(candidate.itemName, 40)}") ` +
    `${candidate.transition} — deadline ${candidate.deadline.toISOString()}: ${candidate.detail}`
  );
}

/**
 * One interval tick. "dry-run" only logs (each candidate once per process, so a
 * minute-by-minute sweep does not repeat itself); "live" applies the transitions.
 */
export async function runHandoffDeadlineSweep(
  mode: Exclude<HandoffSweepMode, "off">,
  log: (line: string) => void = (line) => console.log(line),
  options: Pick<HandoffDeadlineOptions, "now" | "onlyRequestIds" | "requestTypes"> = {},
): Promise<HandoffDeadlineResult> {
  const result = await processHandoffDeadlines({
    ...options,
    dryRun: mode === "dry-run",
    maxDeadlineAgeMs: HANDOFF_SWEEP_MAX_DEADLINE_AGE_MS,
  });

  if (mode === "dry-run") {
    if (reportedCandidates.size > 5000) reportedCandidates.clear();
    for (const candidate of result.candidates) {
      const key = `${candidate.requestId}:${candidate.transition}`;
      if (reportedCandidates.has(key)) continue;
      reportedCandidates.add(key);
      log(`[handoff-deadlines] DRY-RUN would change ${describeCandidate(candidate)}`);
    }
  } else if (result.depositExpiredCount > 0) {
    log(`[handoff-deadlines] applied: depositCancelled=${result.depositExpiredCount}`);
  }
  return result;
}

/** Test hook: forget which dry-run candidates were already reported. */
export function resetHandoffSweepReportState(): void {
  reportedCandidates.clear();
}
