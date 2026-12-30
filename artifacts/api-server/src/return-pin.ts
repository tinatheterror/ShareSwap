import { randomInt, timingSafeEqual } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { db, extensionRequests, itemRequests, items, messages, notifications, returnPins, securityClaims } from "@workspace/db";
import { returnTiming, timezoneForRequest } from "./request-dates";
import { envFlagNotOff } from "./handoff-flags";
import { RETURN_PIN_RELEASE_JOB } from "./job-switches";

/**
 * The Return PIN. When a borrow or rental is handed over (the Pickup PIN is typed) the owner is given a 4-digit Return PIN. To hand the item
 * back the borrower types it. An in-app deposit is then refunded when the owner confirms the return, or by itself 48 hours later unless
 * the owner opens a claim (the existing "Open Dispute"). A deposit handled in person is completed at once.
 *
 * The PIN lives only in `return_pins`, which no request query selects, and only the owner's own route (`ownerReturnPinState`) returns it:
 * nothing sent to the borrower, no notification, no chat line and no log ever carries it.
 */

export const RETURN_PIN_JOB = RETURN_PIN_RELEASE_JOB;
/** How long the owner has to report a problem after the PIN is typed (in-app deposits). */
export const RETURN_PIN_WINDOW_HOURS = 48;
/** Wrong tries that lock entry for RETURN_PIN_LOCKOUT_MINUTES, and the total after which only support can unlock it. */
export const RETURN_PIN_TRIES_BEFORE_LOCK = 5;
export const RETURN_PIN_TRIES_BEFORE_SUPPORT = 10;
export const RETURN_PIN_LOCKOUT_MINUTES = 15;
export const RETURN_PIN_SUPPORT_EMAIL = "support@shareswap.app";
const HOUR_MS = 3_600_000;

/** RETURN_PIN: a Return PIN is made at pickup and used at return. On unless explicitly off (off, false, 0 or no; a typo is on). Read each time it is used. */
export const returnPinEnabled = (env: NodeJS.ProcessEnv = process.env) => envFlagNotOff(env.RETURN_PIN);

export type ReturnPinRow = typeof returnPins.$inferSelect;

export function generateReturnPin(): string {
  return String(randomInt(0, 10_000)).padStart(4, "0");
}

/**
 * Makes the Return PIN for a request that has just been handed over. Does nothing (and never throws) when the switch is off or one exists
 * already: a request without a Return PIN simply uses the old return flow.
 */
export async function createReturnPin(requestId: number, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (!returnPinEnabled(env)) return false;
  try {
    const created = await db.insert(returnPins).values({ requestId, pin: generateReturnPin() }).onConflictDoNothing().returning({ requestId: returnPins.requestId });
    return created.length > 0;
  } catch (error) {
    // The handoff has already happened; without a PIN the return falls back to the old flow. Never log the request's PIN or anything else.
    console.error(`[return-pin] could not create the Return PIN for request ${requestId}:`, (error as Error)?.message ?? "unknown error");
    return false;
  }
}

export async function getReturnPin(requestId: number): Promise<ReturnPinRow | null> {
  const [row] = await db.select().from(returnPins).where(eq(returnPins.requestId, requestId)).limit(1);
  return row ?? null;
}

/** Of these requests, the ones whose borrower has already typed the Return PIN (a return waiting for its refund, or done). */
export async function returnPinEnteredRequestIds(requestIds: number[]): Promise<Set<number>> {
  if (requestIds.length === 0) return new Set();
  const rows = await db.select({ id: returnPins.requestId }).from(returnPins)
    .where(and(inArray(returnPins.requestId, requestIds), isNotNull(returnPins.enteredAt)));
  return new Set(rows.map((r) => r.id));
}

/**
 * Whether a request is returned with its Return PIN. It has one, and either the switch is on or the borrower has already typed it (a return
 * already in its 48 hours always finishes the PIN way). With the switch off, a request not yet returned goes back to the old flow.
 */
export function usesReturnPin(row: Pick<ReturnPinRow, "enteredAt"> | null | undefined, enabled = returnPinEnabled()): boolean {
  return !!row && (enabled || !!row.enteredAt);
}

/** "Tue, Dec 31, 3:00 PM PST": the day, date and time (in the request's zone) the owner has to report a problem by. */
export function formatReportBy(date: Date, timeZone = timezoneForRequest()): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short", hourCycle: "h12" })
    .formatToParts(date).map((p) => [p.type, p.value])) as Record<string, string>;
  const period = (parts.dayPeriod ?? "").replace(/\./g, "").toUpperCase();
  return `${parts.weekday.replace(".", "")}, ${parts.month.replace(".", "")} ${parts.day}, ${parts.hour}:${parts.minute} ${period} ${parts.timeZoneName}`.replace(/\s+/g, " ").trim();
}

export const reportProblemLine = (when: Date) => `Report any problem by ${formatReportBy(when)}.`;

type Role = "owner" | "borrower";

/**
 * What the return screens need. `pin` is set for the owner only, and only while the item is out (the PIN is hidden once it has been typed).
 * The borrower's answer has no `pin` key at all.
 */
export function returnPinState(args: {
  row: ReturnPinRow | null;
  role: Role;
  status: string;
  depositMethod: string | null;
  /** The deposit was paid in the app (there is a payment to refund). */
  hasAppDeposit?: boolean;
  now?: Date;
  enabled?: boolean;
}) {
  const now = args.now ?? new Date();
  const { row } = args;
  const uses = usesReturnPin(row, args.enabled);
  const inPerson = args.depositMethod === "in_person";
  const lockedUntil = row?.lockedUntil && row.lockedUntil.getTime() > now.getTime() ? row.lockedUntil : null;
  const base = {
    usesReturnPin: uses,
    entered: !!row?.enteredAt,
    inPerson,
    // In-person deposits have no wait: only an in-app deposit has a day and time to report by.
    reportBy: row?.enteredAt && row.refundDueAt && !inPerson ? row.refundDueAt.toISOString() : null,
    reportByText: row?.enteredAt && row.refundDueAt && !inPerson ? formatReportBy(row.refundDueAt) : null,
    // A Return PIN return with an in-app deposit whose refund is still to come: the apps say "refund pending" only then.
    refundPending: !!row?.enteredAt && !inPerson && !!args.hasAppDeposit && args.status === "RETURN_REQUESTED",
    locked: !!lockedUntil,
    lockedUntil: lockedUntil ? lockedUntil.toISOString() : null,
    minutesRemaining: lockedUntil ? Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 60_000)) : 0,
    supportLocked: !!row?.supportLockedAt,
    supportEmail: RETURN_PIN_SUPPORT_EMAIL,
  };
  if (args.role === "owner" && uses && row && !row.enteredAt && args.status === "IN_PROGRESS") return { ...base, pin: row.pin };
  return base;
}

function pinsMatch(typed: string, stored: string): boolean {
  const a = Buffer.from(typed), b = Buffer.from(stored);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type EnterPinResult =
  | { ok: false; status: number; body: Record<string, unknown> }
  | {
      ok: true;
      inPerson: boolean;
      early: boolean;
      requestId: number;
      ownerId: number;
      borrowerId: number;
      itemId: number;
      itemName: string;
      refundDueAt: Date | null;
      notification: { title: string; message: string };
      chatMessage: typeof messages.$inferSelect;
    };

const shortName = (name: string) => (name.length > 20 ? `${name.slice(0, 20)}…` : name);

/**
 * The borrower types the Return PIN. A wrong PIN counts (5 lock entry for 15 minutes; 10 in total lock it until support steps in). A right one
 * marks the item returned, at that moment: lateness, trust points and the late stages all go by this time, not by when the owner confirms or
 * the 48 hours end.
 */
export async function enterReturnPin(args: { requestId: number; userId: number; pin: unknown; now?: Date; enabled?: boolean }): Promise<EnterPinResult> {
  const now = args.now ?? new Date();
  const enabled = args.enabled ?? returnPinEnabled();
  const fail = (status: number, body: Record<string, unknown>): EnterPinResult => ({ ok: false, status, body });
  const { requestId } = args;
  if (!Number.isInteger(requestId)) return fail(400, { error: "Invalid id" });
  const typed = typeof args.pin === "string" ? args.pin.trim() : typeof args.pin === "number" ? String(args.pin).padStart(4, "0") : "";
  if (!/^\d{4}$/.test(typed)) return fail(400, { error: "Enter the 4-digit Return PIN.", invalid: true });

  const [found] = await db.select({ request: itemRequests, item: items }).from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(eq(itemRequests.id, requestId)).limit(1);
  if (!found) return fail(404, { error: "Request not found" });
  if (found.request.requesterId !== args.userId) return fail(403, { error: "Only the borrower can enter the Return PIN" });
  const row = await getReturnPin(requestId);
  if (!row) return fail(409, { code: "NO_RETURN_PIN", error: "This item has no Return PIN." });
  if (row.enteredAt) return fail(409, { code: "RETURN_PIN_ALREADY_USED", error: "The Return PIN has already been entered." });
  if (!enabled) return fail(409, { code: "RETURN_PIN_OFF", error: "Returning with a Return PIN is not available right now." });
  if (found.request.status !== "IN_PROGRESS") return fail(400, { error: "Request is not in progress" });
  if (row.supportLockedAt) {
    return fail(423, { code: "RETURN_PIN_SUPPORT", supportLocked: true, supportEmail: RETURN_PIN_SUPPORT_EMAIL, error: "Too many wrong tries. Please contact support to finish this return." });
  }
  if (row.lockedUntil && row.lockedUntil.getTime() > now.getTime()) {
    const minutes = Math.max(1, Math.ceil((row.lockedUntil.getTime() - now.getTime()) / 60_000));
    return fail(429, { error: `Too many tries. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`, rateLimited: true, lockedUntil: row.lockedUntil.toISOString(), minutesRemaining: minutes });
  }

  if (!pinsMatch(typed, row.pin)) {
    // One statement, so tries made at the same moment cannot slip past a limit: the 5th wrong try sets the 15-minute lock and starts the count
    // over, the 10th wrong try in total locks it for support.
    const [counted] = await db.update(returnPins).set({
      wrongTotal: sql`${returnPins.wrongTotal} + 1`,
      wrongSinceLock: sql`CASE WHEN ${returnPins.wrongSinceLock} + 1 >= ${RETURN_PIN_TRIES_BEFORE_LOCK} THEN 0 ELSE ${returnPins.wrongSinceLock} + 1 END`,
      lockedUntil: sql`CASE WHEN ${returnPins.wrongTotal} + 1 < ${RETURN_PIN_TRIES_BEFORE_SUPPORT} AND ${returnPins.wrongSinceLock} + 1 >= ${RETURN_PIN_TRIES_BEFORE_LOCK} THEN ${now.toISOString()}::timestamptz + ${RETURN_PIN_LOCKOUT_MINUTES} * interval '1 minute' ELSE ${returnPins.lockedUntil} END`,
      supportLockedAt: sql`CASE WHEN ${returnPins.wrongTotal} + 1 >= ${RETURN_PIN_TRIES_BEFORE_SUPPORT} THEN ${now.toISOString()}::timestamptz ELSE ${returnPins.supportLockedAt} END`,
    }).where(and(eq(returnPins.requestId, requestId), isNull(returnPins.enteredAt))).returning({
      wrongTotal: returnPins.wrongTotal, wrongSinceLock: returnPins.wrongSinceLock, lockedUntil: returnPins.lockedUntil, supportLockedAt: returnPins.supportLockedAt,
    });
    if (counted?.supportLockedAt) {
      return fail(423, { code: "RETURN_PIN_SUPPORT", supportLocked: true, supportEmail: RETURN_PIN_SUPPORT_EMAIL, error: "Too many wrong tries. Please contact support to finish this return." });
    }
    if (counted?.lockedUntil && counted.lockedUntil.getTime() > now.getTime()) {
      return fail(429, { error: `Too many tries. Try again in ${RETURN_PIN_LOCKOUT_MINUTES} minutes.`, rateLimited: true, lockedUntil: counted.lockedUntil.toISOString(), minutesRemaining: RETURN_PIN_LOCKOUT_MINUTES });
    }
    return fail(400, { error: "That PIN didn't match", incorrect: true, attemptsRemaining: RETURN_PIN_TRIES_BEFORE_LOCK - (counted?.wrongSinceLock ?? 0) });
  }

  const ownerId = found.item.ownerId!;
  const borrowerId = found.request.requesterId!;
  const inPerson = found.request.depositMethod === "in_person";

  const outcome = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${requestId} FOR UPDATE`);
    const [current] = await tx.select().from(itemRequests).where(eq(itemRequests.id, requestId)).limit(1);
    if (!current || current.status !== "IN_PROGRESS") return { conflict: true as const };
    const early = returnTiming(current, now).isEarlyReturn;
    // Returning takes precedence over any unanswered extension, as it does without a PIN.
    await tx.update(extensionRequests).set({ status: "declined", respondedAt: now })
      .where(and(eq(extensionRequests.requestId, requestId), eq(extensionRequests.status, "pending")));
    const refundDueAt = inPerson ? now : new Date(now.getTime() + RETURN_PIN_WINDOW_HOURS * HOUR_MS);
    const [claimedPin] = await tx.update(returnPins).set({ enteredAt: now, refundDueAt, wrongSinceLock: 0, lockedUntil: null })
      .where(and(eq(returnPins.requestId, requestId), isNull(returnPins.enteredAt))).returning({ requestId: returnPins.requestId });
    if (!claimedPin) return { conflict: true as const };
    const [updated] = await tx.update(itemRequests).set({
      status: "RETURN_REQUESTED",
      returnRequestedAt: now,
      // The return time: lateness, trust points and the late stages are read off this, never off the end of the 48 hours.
      actualReturnAt: now,
      isEarlyReturn: early,
      overdueStage: "ACTIVE",
      overdueStageChangedAt: now,
    }).where(and(eq(itemRequests.id, requestId), eq(itemRequests.status, "IN_PROGRESS"))).returning({ id: itemRequests.id });
    if (!updated) throw new Error("Request is no longer in progress.");

    // The notification the owner already gets when an item is returned, once, with the one added sentence for an in-app deposit.
    const title = early ? "EARLY RETURN INITIATED" : "Return initiated";
    const base = early
      ? `"${found.item.name}" is being returned early. Confirm receipt in chat.`
      : `"${found.item.name}" has been returned. Confirm receipt in chat.`;
    const message = inPerson ? base : `${base} ${reportProblemLine(refundDueAt)}`;
    await tx.insert(notifications).values({ userId: ownerId, type: "return_initiated", title, message, itemId: found.item.id, requestId, isRead: false });
    // A line in the chat for both people. It names no one and never carries the PIN.
    const [chatMessage] = await tx.insert(messages).values({
      content: early ? "📦 Item returned early with the Return PIN." : "📦 Item returned with the Return PIN.",
      senderId: borrowerId, receiverId: ownerId, messageType: "system", requestId,
    }).returning();
    return { conflict: false as const, early, refundDueAt, title, message, chatMessage };
  });
  if (outcome.conflict) return fail(409, { error: "The return changed. Refresh and try again." });
  return {
    ok: true, inPerson, early: outcome.early, requestId, ownerId, borrowerId, itemId: found.item.id, itemName: found.item.name,
    refundDueAt: inPerson ? null : outcome.refundDueAt, notification: { title: outcome.title, message: outcome.message }, chatMessage: outcome.chatMessage,
  };
}

const ACTIVE_CLAIM_STATUSES = ["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW", "APPROVED", "PROCESSING"];

/** Returns whose 48 hours are over (or in-person returns that did not finish at once), still waiting, with no claim open. Oldest first. */
export async function findDueReturnPinReleases(now: Date, limit = 25, onlyRequestIds?: number[]): Promise<number[]> {
  const rows = await db.select({ id: itemRequests.id }).from(returnPins)
    .innerJoin(itemRequests, eq(itemRequests.id, returnPins.requestId))
    .where(and(
      isNotNull(returnPins.enteredAt),
      isNotNull(returnPins.refundDueAt),
      lte(returnPins.refundDueAt, now),
      eq(itemRequests.status, "RETURN_REQUESTED"),
      sql`NOT EXISTS (SELECT 1 FROM ${securityClaims} c WHERE c.request_id = ${itemRequests.id} AND c.status IN (${sql.join(ACTIVE_CLAIM_STATUSES.map((s) => sql`${s}`), sql`, `)}))`,
      ...(onlyRequestIds ? [inArray(itemRequests.id, onlyRequestIds)] : []),
    ))
    .orderBy(asc(returnPins.refundDueAt)).limit(limit);
  return rows.map((r) => r.id);
}

/** For the job alerts: PIN returns still waiting an hour after their refund was due, with no claim open. */
export async function findStuckReturnPinRefunds(olderThan: Date, limit = 50): Promise<{ requestId: number; since: Date }[]> {
  const rows = await db.select({ id: itemRequests.id, since: returnPins.refundDueAt }).from(returnPins)
    .innerJoin(itemRequests, eq(itemRequests.id, returnPins.requestId))
    .where(and(
      isNotNull(returnPins.enteredAt), isNotNull(returnPins.refundDueAt), lte(returnPins.refundDueAt, olderThan),
      eq(itemRequests.status, "RETURN_REQUESTED"),
      sql`NOT EXISTS (SELECT 1 FROM ${securityClaims} c WHERE c.request_id = ${itemRequests.id} AND c.status IN (${sql.join(ACTIVE_CLAIM_STATUSES.map((s) => sql`${s}`), sql`, `)}))`,
    ))
    .orderBy(asc(returnPins.refundDueAt)).limit(limit);
  return rows.map((r) => ({ requestId: r.id, since: r.since! }));
}

export type ReleaseOutcome = "released" | "claim_open" | "busy" | "failed";

export interface ReturnPinReleaseResult { checked: number; released: number; skipped: number; failed: number }

/**
 * The 48-hour timer. For each return that is due, `release` does the refund and finishing (confirmApprovedReturn: one lock per request, one
 * Stripe key per refund, no rating written). It never refunds a request with a claim open, never refunds twice, and a failed refund leaves the
 * return open to be retried by the next run. The caller throws when `failed` is not 0 so the run is recorded as failed and the job alerts see it.
 */
export async function runReturnPinRelease(deps: { now: Date; release: (requestId: number) => Promise<ReleaseOutcome>; limit?: number; dryRun?: boolean; log?: (line: string) => void; /** Tests only: act on just these requests. */ onlyRequestIds?: number[] }): Promise<ReturnPinReleaseResult> {
  const ids = await findDueReturnPinReleases(deps.now, deps.limit ?? 25, deps.onlyRequestIds);
  const result: ReturnPinReleaseResult = { checked: ids.length, released: 0, skipped: 0, failed: 0 };
  for (const requestId of ids) {
    if (deps.dryRun) { deps.log?.(`DRY-RUN would refund the deposit of request ${requestId}`); result.skipped += 1; continue; }
    let outcome: ReleaseOutcome;
    try { outcome = await deps.release(requestId); } catch (error) {
      console.error(`[return-pin] refund of request ${requestId} failed:`, (error as Error)?.message ?? "unknown error");
      outcome = "failed";
    }
    if (outcome === "released") result.released += 1;
    else if (outcome === "failed") result.failed += 1;
    else result.skipped += 1;
  }
  return result;
}

/** Statuses to leave to the return PIN, for sweeps that must not touch a request waiting out its 48 hours. */
export const returnPinWaitingSql = sql`EXISTS (SELECT 1 FROM return_pins rp WHERE rp.request_id = ${itemRequests.id} AND rp.entered_at IS NOT NULL)`;
