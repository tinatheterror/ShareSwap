import { unlink } from "node:fs/promises";
import { notPassedOnItemSql } from "../passed-on-items";
import { deletePrivateFile } from "../storage";
import path from "node:path";
import { and, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { appleLinks, bannedAppleHashes, bannedEmailHashes, connectCleanupFailures, db, items, notifications, pool, requestLifecycleEvents, users } from "@workspace/db";
import { sendAccountDeletedEmail, sendAccountDeletionRequestedEmail } from "../mail";
import { publicName } from "../public-identity";
import { anonymizeUser } from "./anonymize";
import { queuePersonaRedactions, runPersonaRedactions, type PersonaClient } from "./persona-redaction";
import { AppleCleanupUnavailableError, type AppleCleanupTarget } from "./apple-cleanup";
import { hashBannedAppleSub } from "./banned-apple";
import { accountEmail, hashBannedEmail } from "./banned-email";
import { getDeletionEligibility, type DeletionBlocker } from "./eligibility";
import { DELETION_GRACE_DAYS, TERMINAL_REQUEST_STATUSES } from "./retention";
import { releaseHoldsForDeletion } from "../sharecoin-funds";

// The life of a deletion: request (the account stays usable for the grace period, so the person can withdraw a small
// balance or change their mind), cancel, and finalize (the manifest runs). Finalizing is idempotent: a second call on
// a deleted account does nothing, and a failed one changes nothing.

export class DeletionError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409, readonly blockers?: DeletionBlocker[]) {
    super(message);
    this.name = "DeletionError";
  }
}

/** What has to be ended on Stripe's side before the account's data is erased. */
export type StripeCleanupTarget = {
  userId: number;
  customerId: string | null;
  subscriptionId: string | null;
  connectedAccountId: string | null;
};

/** What stripeCleanup reports back. A Connect refusal does not stop the deletion; it is recorded for staff. */
export type StripeCleanupResult = { connectRefused?: string };

export type DeletionDeps = {
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  /** Ends the subscription and removes the Customer and Connect account. Must be safe to repeat. */
  stripeCleanup?: (target: StripeCleanupTarget) => Promise<StripeCleanupResult | void>;
  /** Revokes the person's Sign in with Apple grant. Must be safe to repeat; it throws AppleCleanupUnavailableError to make the deletion wait. */
  appleCleanup?: (target: AppleCleanupTarget) => Promise<void>;
  /** Removes the person's RevenueCat subscriber (their App Store / Google Play purchase record). Must be safe to repeat; a failure makes the deletion wait and retry. */
  revenueCatCleanup?: (userId: number) => Promise<void>;
  /** Deletes a Connect account for a retry: resolves when it is gone (or already was), throws when Stripe refuses. */
  deleteConnectAccount?: (accountId: string) => Promise<void>;
  sendRequestedEmail?: (to: string, deleteOn: Date, name?: string) => Promise<unknown>;
  sendDeletedEmail?: (to: string, name?: string) => Promise<unknown>;
  removeUpload?: (publicPath: string) => Promise<void>;
  /** Redacts the member's Persona inquiries and accounts (ID images, selfie, face-match data, personal details). Safe to repeat. A failure never blocks the deletion: it is retried. */
  persona?: PersonaClient;
};

export type DeletionState = {
  status: "active" | "pending_deletion";
  deletionRequestedAt: Date | null;
  /** When the finalize job will delete the account; null unless a deletion is requested. */
  scheduledFor: Date | null;
};

const DAY_MS = 24 * 3_600_000;
export const scheduledFor = (requestedAt: Date) => new Date(requestedAt.getTime() + DELETION_GRACE_DAYS * DAY_MS);
const stateOf = (status: string, requestedAt: Date | null): DeletionState =>
  status === "pending_deletion" && requestedAt
    ? { status: "pending_deletion", deletionRequestedAt: requestedAt, scheduledFor: scheduledFor(requestedAt) }
    : { status: "active", deletionRequestedAt: null, scheduledFor: null };

const clock = (deps: DeletionDeps) => (deps.now ?? (() => new Date()))();

async function loadUser(userId: number) {
  const [user] = await db
    .select({
      id: users.id,
      username: users.username,
      email: users.email,
      appleId: users.appleId,
      displayName: users.displayName,
      accountStatus: users.accountStatus,
      bannedAt: users.bannedAt,
      deletionRequestedAt: users.deletionRequestedAt,
      stripeCustomerId: users.stripeCustomerId,
      stripeSubscriptionId: users.stripeSubscriptionId,
      stripeConnectedAccountId: users.stripeConnectedAccountId,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) throw new DeletionError("not_found", "Account not found", 404);
  return user;
}

/** Best effort: a failed email never undoes or blocks the deletion. */
async function tryEmail(send: () => Promise<unknown>) {
  try {
    await send();
  } catch (error) {
    console.error("[account-deletion] email failed:", error);
  }
}

/** Starts the grace period. Re-checks eligibility on the server; requesting twice returns the same schedule. */
export async function requestDeletion(
  userId: number,
  input: {
    acknowledgeForfeit: boolean;
    /**
     * Records the request even when something is still open (and for a deactivated account), without the forfeit
     * acknowledgement. For deletions the person did not ask for in the app, such as Apple telling us their Apple ID was
     * deleted: the finalize job still refuses to erase anything until the blockers clear.
     */
    bypassEligibility?: boolean;
  },
  deps: DeletionDeps = {},
): Promise<DeletionState> {
  const user = await loadUser(userId);
  if (user.accountStatus === "pending_deletion" && user.deletionRequestedAt) return stateOf("pending_deletion", user.deletionRequestedAt);
  const startable = user.accountStatus === "active" || (!!input.bypassEligibility && user.accountStatus === "deactivated");
  if (!startable) throw new DeletionError("account_not_active", "This account cannot be deleted right now.");

  const eligibility = await getDeletionEligibility(userId);
  if (!eligibility.eligible && !input.bypassEligibility) {
    throw new DeletionError("blocked", "Finish what is still open before deleting your account.", 409, eligibility.blockers);
  }
  if (eligibility.wallet.forfeitedOnDeletion !== "0.00" && !input.acknowledgeForfeit && !input.bypassEligibility) {
    throw new DeletionError("forfeit_acknowledgement_required", `Deleting the account forfeits your balance of $${eligibility.wallet.forfeitedOnDeletion}. Acknowledge this to continue.`, 400);
  }

  const requestedAt = clock(deps);
  const started = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(users)
      .set({ accountStatus: "pending_deletion", deletionRequestedAt: requestedAt })
      .where(and(eq(users.id, userId), inArray(users.accountStatus, input.bypassEligibility ? ["active", "deactivated"] : ["active"])))
      .returning({ id: users.id });
    if (!row) return false;
    // New requests stop arriving while the account waits to be deleted.
    await tx.update(items).set({ isAvailable: false }).where(and(eq(items.ownerId, userId), eq(items.isDeleted, false)));
    return true;
  });
  if (!started) {
    // Someone else changed the account first (a second tab, an admin ban): report what it is now.
    const now = await loadUser(userId);
    if (now.accountStatus === "pending_deletion" && now.deletionRequestedAt) return stateOf("pending_deletion", now.deletionRequestedAt);
    throw new DeletionError("account_not_active", "This account cannot be deleted right now.");
  }

  const to = accountEmail(user);
  if (to) await tryEmail(() => (deps.sendRequestedEmail ?? sendAccountDeletionRequestedEmail)(to, scheduledFor(requestedAt), publicName(user) ?? undefined));
  return stateOf("pending_deletion", requestedAt);
}

/** Changes of mind: back to active, listings visible again. Cancelling an account that is not pending does nothing. */
export async function cancelDeletion(userId: number): Promise<DeletionState> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(users)
      .set({ accountStatus: "active", deletionRequestedAt: null })
      .where(and(eq(users.id, userId), eq(users.accountStatus, "pending_deletion")))
      .returning({ id: users.id });
    // Swapped and gifted items stay off the market.
    if (row) await tx.update(items).set({ isAvailable: true }).where(and(eq(items.ownerId, userId), eq(items.isDeleted, false), notPassedOnItemSql));
  });
  const user = await loadUser(userId);
  return stateOf(user.accountStatus ?? "active", user.deletionRequestedAt);
}

export type FinalizeResult = { deleted: true; alreadyDeleted: boolean; requestsCancelled: number };

/** Namespace of the per-account advisory lock (the second key is the user id). Distinct from the other advisory locks in the server. */
export const DELETION_LOCK_NAMESPACE = 1380012401;

/**
 * Takes the lock that lets one process at a time delete a given account, or returns null when another holds it. The lock lives on a
 * dedicated connection and is released explicitly; Postgres also drops it if that process dies, so a crashed run never blocks the next.
 */
async function tryDeletionLock(userId: number): Promise<(() => Promise<void>) | null> {
  const client = await pool.connect();
  try {
    const { rows } = await client.query("SELECT pg_try_advisory_lock($1::integer, $2::integer) AS locked", [DELETION_LOCK_NAMESPACE, userId]);
    if (!rows[0]?.locked) {
      client.release();
      return null;
    }
  } catch (error) {
    client.release(error as Error);
    throw error;
  }
  return async () => {
    try {
      await client.query("SELECT pg_advisory_unlock($1::integer, $2::integer)", [DELETION_LOCK_NAMESPACE, userId]);
      client.release();
    } catch (error) {
      console.error(`[account-deletion] advisory lock release failed for user ${userId}:`, error);
      client.release(error as Error);
    }
  };
}

/**
 * Deletes the account now. Safe to call again: a deleted account answers `alreadyDeleted` and nothing else happens.
 * Only one process at a time works on an account (the API server's timer, the scheduled script and "Delete now" can all
 * reach the same one): the second gets `in_progress` and nothing is done twice.
 */
export async function finalizeDeletion(userId: number, deps: DeletionDeps = {}): Promise<FinalizeResult> {
  const release = await tryDeletionLock(userId);
  if (!release) throw new DeletionError("in_progress", "This account is already being deleted. Try again in a minute.", 409);
  try {
    return await finalizeDeletionLocked(userId, deps);
  } finally {
    await release();
  }
}

async function finalizeDeletionLocked(userId: number, deps: DeletionDeps): Promise<FinalizeResult> {
  const user = await loadUser(userId);
  if (user.accountStatus === "deleted") return { deleted: true, alreadyDeleted: true, requestsCancelled: 0 };
  const banned = user.accountStatus === "banned" || !!user.bannedAt;
  const requested = !!user.deletionRequestedAt && (user.accountStatus === "pending_deletion" || user.accountStatus === "banned");
  if (!requested) throw new DeletionError("deletion_not_requested", "Request the deletion of this account first.");

  // A banned person's email is blocked from signing up again. Without the key that block cannot exist, so stop here,
  // before anything is changed, instead of deleting the account without it.
  const email = accountEmail(user);
  const bannedHash = banned && email ? hashBannedEmail(email, deps.env ?? process.env) : null;

  // The same for the Apple ID: a banned person's Apple `sub` is blocked from signing in again, so the key must be there.
  const bannedAppleHash = banned && user.appleId ? hashBannedAppleSub(user.appleId, deps.env ?? process.env) : null;

  const eligibility = await getDeletionEligibility(userId);
  if (!eligibility.eligible) {
    throw new DeletionError("blocked", "Finish what is still open before this account can be deleted.", 409, eligibility.blockers);
  }

  // Stripe first: every call is idempotent, so if the database step fails the next attempt repeats them harmlessly.
  const target: StripeCleanupTarget = {
    userId,
    customerId: user.stripeCustomerId,
    subscriptionId: user.stripeSubscriptionId,
    connectedAccountId: user.stripeConnectedAccountId,
  };
  let connectRefused: string | undefined;
  if (deps.stripeCleanup) connectRefused = (await deps.stripeCleanup(target))?.connectRefused;
  else if (target.customerId || target.subscriptionId || target.connectedAccountId) {
    throw new DeletionError("stripe_cleanup_unavailable", "Stripe cleanup is not configured, so an account with Stripe data cannot be deleted.", 500);
  }

  // Then Apple, which requires the grant to be revoked when the account goes. Also idempotent, and also stops the
  // deletion (to be retried) when Apple cannot be told.
  const [appleLink] = await db.select({ refreshTokenEnc: appleLinks.refreshTokenEnc }).from(appleLinks).where(eq(appleLinks.userId, userId)).limit(1);
  if (appleLink?.refreshTokenEnc) {
    if (!deps.appleCleanup) throw new DeletionError("apple_cleanup_unavailable", "Apple cleanup is not configured, so an account signed in with Apple cannot be deleted.", 500);
    try {
      await deps.appleCleanup({ userId, refreshTokenEnc: appleLink.refreshTokenEnc });
    } catch (error) {
      if (error instanceof AppleCleanupUnavailableError) {
        throw new DeletionError("apple_revocation_pending", "We could not reach Apple to end the Sign in with Apple link. The deletion will be retried.", 503);
      }
      throw error;
    }
  }

  // Then the purchase record at RevenueCat (idempotent too). It cannot cancel an App Store or Google Play subscription: only the
  // person can, and the deletion screen tells them so.
  if (deps.revenueCatCleanup) {
    try {
      await deps.revenueCatCleanup(userId);
    } catch (error) {
      console.error(`[account-deletion] RevenueCat subscriber of user ${userId} could not be deleted:`, error);
      throw new DeletionError("revenuecat_pending", "We could not reach our purchase provider to remove your purchase record. The deletion will be retried.", 503);
    }
  }

  const outcome = await db.transaction(async (tx) => {
    const [locked] = await tx.execute(sql`SELECT account_status FROM users WHERE id = ${userId} FOR UPDATE`).then((r) => r.rows as { account_status: string | null }[]);
    if (!locked) throw new DeletionError("not_found", "Account not found", 404);
    if (locked.account_status === "deleted") return null;
    if (locked.account_status !== "pending_deletion" && locked.account_status !== "banned") {
      throw new DeletionError("deletion_not_requested", "The deletion of this account was cancelled.");
    }

    // Hold the open bookings still while they are checked and cancelled.
    await tx.execute(sql`
      SELECT t.id FROM item_requests t JOIN items i ON i.id = t.item_id
      WHERE (t.requester_id = ${userId} OR i.owner_id = ${userId})
        AND t.status NOT IN (${sql.join(TERMINAL_REQUEST_STATUSES.map((s) => sql`${s}`), sql`, `)})
      FOR UPDATE OF t`);
    const recheck = await getDeletionEligibility(userId, tx);
    if (!recheck.eligible) throw new DeletionError("blocked", "Finish what is still open before this account can be deleted.", 409, recheck.blockers);

    // Everything still open is a booking nothing has moved for: cancel it and tell the other side.
    const cancelled = (await tx.execute(sql`
      UPDATE item_requests AS t SET status = 'CANCELLED', cancelled_at = now(), cancelled_by = ${userId},
        cancelled_from_status = t.status, cancel_reason = 'account_deleted', cancelled_with_penalty = false, cancel_deposit_state = 'none'
      FROM items i
      WHERE i.id = t.item_id AND (t.requester_id = ${userId} OR i.owner_id = ${userId})
        AND t.status NOT IN (${sql.join(TERMINAL_REQUEST_STATUSES.map((s) => sql`${s}`), sql`, `)})
      RETURNING t.id, t.requester_id, i.owner_id, i.id AS item_id, i.name AS item_name`)).rows as
      { id: number; requester_id: number | null; owner_id: number | null; item_id: number; item_name: string }[];
    // The ShareCoins reserved for those requests, and any reserved by or for this person, are free again.
    await releaseHoldsForDeletion(tx, userId, cancelled.map((request) => request.id));
    for (const request of cancelled) {
      const otherSide = request.requester_id === userId ? request.owner_id : request.requester_id;
      if (otherSide && otherSide !== userId) {
        await tx.insert(notifications).values({
          userId: otherSide,
          type: "request_cancelled" as any,
          title: "Request cancelled",
          message: `Your request for "${request.item_name}" was cancelled because the other member's account was deleted.`,
          itemId: request.item_id,
          requestId: request.id,
        });
      }
      await tx
        .insert(requestLifecycleEvents)
        .values({
          requestId: request.id,
          eventType: "request_cancelled",
          actorId: userId,
          idempotencyKey: `account-deletion:${request.id}`,
          details: { cause: "account_deleted", cancelledByRole: request.requester_id === userId ? "requester" : "owner" },
        })
        .onConflictDoNothing();
    }

    // Persona holds the ID images and selfie: queue every inquiry for redaction before the verification rows are scrubbed.
    await queuePersonaRedactions(tx, userId);
    const { uploads } = await anonymizeUser(tx, userId, { env: deps.env });
    if (bannedHash) await tx.insert(bannedEmailHashes).values({ emailHash: bannedHash }).onConflictDoNothing();
    if (bannedAppleHash) await tx.insert(bannedAppleHashes).values({ subHash: bannedAppleHash }).onConflictDoNothing();
    // Stripe would not delete the Connect account: leave a durable note for staff, in the same transaction as the
    // deletion, and let later finalize runs retry it.
    if (connectRefused && target.connectedAccountId) {
      await tx
        .insert(connectCleanupFailures)
        .values({ userId, connectedAccountId: target.connectedAccountId, reason: connectRefused })
        .onConflictDoUpdate({ target: connectCleanupFailures.userId, set: { reason: connectRefused, lastAttemptAt: new Date(), resolvedAt: null } });
    }
    return { uploads, requestsCancelled: cancelled.length };
  });

  if (!outcome) return { deleted: true, alreadyDeleted: true, requestsCancelled: 0 };

  const remove = deps.removeUpload ?? removeUploadedFile;
  for (const file of outcome.uploads) {
    try {
      await remove(file);
    } catch (error) {
      console.error("[account-deletion] could not remove an uploaded file:", error);
    }
  }
  // First attempt at the Persona redaction; what fails stays queued and is retried by every live deletion sweep.
  try {
    await runPersonaRedactions(deps.persona, { userId, now: deps.now });
  } catch (error) {
    console.error("[account-deletion] Persona redaction step failed:", error instanceof Error ? error.message : error);
  }
  if (email) await tryEmail(() => (deps.sendDeletedEmail ?? sendAccountDeletedEmail)(email, publicName(user) ?? undefined));
  return { deleted: true, alreadyDeleted: false, requestsCancelled: outcome.requestsCancelled };
}

/** "/uploads/x.jpg" is served from the server's uploads folder; anything else (a data: or http URL) is not ours to remove. */
async function removeUploadedFile(publicPath: string) {
  if (publicPath.startsWith("private/")) return deletePrivateFile(publicPath);
  const file = path.basename(publicPath);
  if (!file || file !== publicPath.slice("/uploads/".length)) return;
  try {
    await unlink(path.resolve("uploads", file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export type ConnectRetryResult = { tried: number; resolved: number };

/** Retries the Connect accounts Stripe refused earlier. Each failure stays on the list until Stripe lets go of it. */
export async function retryConnectFailures(deps: Pick<DeletionDeps, "deleteConnectAccount" | "now"> = {}): Promise<ConnectRetryResult> {
  const result: ConnectRetryResult = { tried: 0, resolved: 0 };
  if (!deps.deleteConnectAccount) return result;
  const open = await db.select().from(connectCleanupFailures).where(isNull(connectCleanupFailures.resolvedAt)).orderBy(connectCleanupFailures.id).limit(100);
  for (const failure of open) {
    result.tried++;
    const at = clock(deps);
    try {
      await deps.deleteConnectAccount(failure.connectedAccountId);
      await db.update(connectCleanupFailures).set({ resolvedAt: at, lastAttemptAt: at, attempts: failure.attempts + 1 }).where(eq(connectCleanupFailures.id, failure.id));
      result.resolved++;
    } catch (error) {
      await db
        .update(connectCleanupFailures)
        .set({ reason: error instanceof Error ? error.message : String(error), lastAttemptAt: at, attempts: failure.attempts + 1 })
        .where(eq(connectCleanupFailures.id, failure.id));
    }
  }
  return result;
}

export type DueSweepResult = { due: number; deleted: number; blocked: number; /** Another process was already deleting the account. */ busy: number; failed: number; wouldDelete: number; connectTried: number; connectResolved: number };

/** Accounts whose grace period is over. A banned account that asked to be deleted is deleted too. */
export async function finalizeDueDeletions(deps: DeletionDeps & { dryRun?: boolean; limit?: number; /** Only these accounts (tests, a manual run). */ only?: number[] } = {}): Promise<DueSweepResult> {
  let connectTried = 0;
  let connectResolved = 0;
  if (!deps.dryRun) {
    // Connect accounts Stripe refused on earlier runs are tried again on every live run.
    try {
      const retried = await retryConnectFailures(deps);
      connectTried = retried.tried;
      connectResolved = retried.resolved;
    } catch (error) {
      console.error("[account-deletion] could not retry Connect cleanups:", error instanceof Error ? error.message : error);
    }
    // Persona inquiries that could not be redacted on earlier runs are tried again too.
    try {
      await runPersonaRedactions(deps.persona, { now: deps.now });
    } catch (error) {
      console.error("[account-deletion] could not retry Persona redactions:", error instanceof Error ? error.message : error);
    }
  }
  const cutoff = new Date(clock(deps).getTime() - DELETION_GRACE_DAYS * DAY_MS);
  const due = await db
    .select({ id: users.id })
    .from(users)
    .where(and(isNotNull(users.deletionRequestedAt), lte(users.deletionRequestedAt, cutoff), inArray(users.accountStatus, ["pending_deletion", "banned"]), ...(deps.only ? [inArray(users.id, deps.only.length ? deps.only : [0])] : [])))
    .orderBy(users.deletionRequestedAt)
    .limit(deps.limit ?? 25);
  const result: DueSweepResult = { due: due.length, deleted: 0, blocked: 0, busy: 0, failed: 0, wouldDelete: 0, connectTried, connectResolved };
  for (const { id } of due) {
    try {
      if (deps.dryRun) {
        const eligibility = await getDeletionEligibility(id);
        if (eligibility.eligible) result.wouldDelete++;
        else result.blocked++;
        continue;
      }
      await finalizeDeletion(id, deps);
      result.deleted++;
    } catch (error) {
      if (error instanceof DeletionError && error.code === "blocked") result.blocked++;
      else if (error instanceof DeletionError && error.code === "in_progress") result.busy++;
      else {
        result.failed++;
        console.error(`[account-deletion] could not delete user ${id}:`, error instanceof Error ? error.message : error);
      }
    }
  }
  return result;
}

/**
 * Accounts that are past their 14 days and that nothing blocks, so the finalize job should already have deleted them (the job alert
 * monitor reads this). A blocked account is waiting for good reason and is not listed. Ids and dates only.
 */
export async function findStalledDeletions(now: Date, limit = 100): Promise<{ userId: number; dueAt: Date }[]> {
  const cutoff = new Date(now.getTime() - DELETION_GRACE_DAYS * DAY_MS);
  const due = await db
    .select({ id: users.id, requestedAt: users.deletionRequestedAt })
    .from(users)
    .where(and(isNotNull(users.deletionRequestedAt), lte(users.deletionRequestedAt, cutoff), inArray(users.accountStatus, ["pending_deletion", "banned"])))
    .orderBy(users.deletionRequestedAt)
    .limit(limit);
  const stalled: { userId: number; dueAt: Date }[] = [];
  for (const row of due) {
    if (!row.requestedAt) continue;
    if ((await getDeletionEligibility(row.id)).eligible) stalled.push({ userId: row.id, dueAt: scheduledFor(new Date(row.requestedAt)) });
  }
  return stalled;
}
