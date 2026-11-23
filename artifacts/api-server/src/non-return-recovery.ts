import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db, itemRequests, items, notifications, requestLifecycleEvents, securityClaims, users, PLATFORM_CURRENCY } from "@workspace/db";
import { formatMoney } from "./deposit-copy";
import { recordCurrency } from "./payment-currency";
import { stripeOutcomeIsIndeterminate } from "./stripe-outcome";
import { payDebtsFromCredit } from "./wallet-chargebacks";
import { recordWalletEntry, toCents } from "./wallet-ledger";
import type { ClaimStripeClient } from "./security-claims-service";

/**
 * Non-return recovery. A borrower or renter who does not return an item can be charged up to the "maximum non-return
 * charge" they acknowledged when they requested it. That maximum is a ceiling, never a default: the security deposit
 * (already charged when the claim opened) is applied first, any unused part of it is refunded, and only the approved loss
 * above the deposit is charged to the borrower's saved card, off-session.
 */

export const NON_RETURN_CLAIM_TYPES = ["non_return", "lost"] as const;
export const isNonReturnClaimType = (claimType: string | null | undefined) =>
  !!claimType && (NON_RETURN_CLAIM_TYPES as readonly string[]).includes(claimType);

/** A failed additional charge is retried after these delays; the attempt after the last one gives up and restricts the borrower. */
export const ADDITIONAL_CHARGE_MAX_ATTEMPTS = 3;
export const ADDITIONAL_CHARGE_RETRY_DELAYS_MS = [60 * 60_000, 24 * 3_600_000];
/** An outcome Stripe could not confirm is looked at again with the same idempotency key after this long. */
export const ADDITIONAL_CHARGE_INDETERMINATE_RETRY_MS = 15 * 60_000;
export const BORROWING_RESTRICTED_REASON = "ADDITIONAL_CHARGE_FAILED";
export const NO_CONSENT_REASON = "NO_OFF_SESSION_CONSENT";

const dollars = (value: number) => Math.round(value * 100) / 100;

export interface RecoveryAmounts {
  /** The approved loss after the maximum is applied. */
  cappedLoss: number;
  /** Kept from the deposit that was already charged. Never more than the deposit. */
  depositApplied: number;
  /** Unused deposit, refunded to the borrower. */
  refund: number;
  /** Charged on top of the deposit to the borrower's saved card. 0 unless the loss is above the deposit. */
  additional: number;
}

/**
 * The only place the split is computed.
 *   cappedLoss    = min(approvedLoss, maxLiability)
 *   depositApplied = min(deposit, cappedLoss)
 *   refund         = deposit - depositApplied
 *   additional     = max(0, cappedLoss - depositApplied)
 * A missing maximum (a request made before it was recorded) means the deposit is the ceiling.
 */
export function computeRecovery(args: { deposit: number; approvedLoss: number; maxLiability: number | null | undefined }): RecoveryAmounts {
  const deposit = Math.max(0, args.deposit);
  const ceiling = args.maxLiability != null && Number.isFinite(args.maxLiability) ? Math.max(args.maxLiability, 0) : deposit;
  const cappedLoss = dollars(Math.max(0, Math.min(args.approvedLoss, ceiling)));
  const depositApplied = dollars(Math.min(deposit, cappedLoss));
  return {
    cappedLoss,
    depositApplied,
    refund: dollars(deposit - depositApplied),
    additional: dollars(Math.max(0, cappedLoss - depositApplied)),
  };
}

/**
 * The most a claim may ask for or be approved for. A non-return or lost claim may go up to the maximum the borrower
 * acknowledged (never below the deposit); damage, missing-parts and other claims stay capped at the deposit.
 */
export function claimCeiling(claimType: string, deposit: number, maxLiability: number | null | undefined): number {
  if (!isNonReturnClaimType(claimType) || maxLiability == null || !Number.isFinite(maxLiability)) return deposit;
  return Math.max(deposit, maxLiability);
}

const isSimulated = (id?: string | null) => !!id && id.startsWith("simulated-");

export const additionalChargeKey = (claimId: number, amountCents: number, attempt: number) =>
  `claim-additional-${claimId}-${amountCents}-a${attempt}`;
export const additionalAwardKey = (claimId: number) => `claim-additional-award-${claimId}`;

// ── Copy ───────────────────────────────────────────────────────────────────────

const additionalChargedBorrower = (amount: number, itemName: string) => ({
  type: "non_return_charge",
  title: "Additional charge for an item not returned",
  message: `An approved claim for "${itemName}" came to more than your security deposit. ${formatMoney(amount)} was charged to your saved card on top of the deposit. You are never charged more than the maximum you acknowledged.`,
});
const additionalChargedOwner = (amount: number, itemName: string) => ({
  type: "non_return_charge_collected",
  title: "Additional claim amount collected",
  message: `${formatMoney(amount)} more was collected from the borrower for "${itemName}" and added to your wallet.`,
});
const additionalFailedBorrower = (amount: number, itemName: string, willRetry: boolean) => ({
  type: "non_return_charge_failed",
  title: "We couldn't charge your card",
  message: `An approved claim for "${itemName}" is ${formatMoney(amount)} above your security deposit, and the charge to your saved card did not go through. ${willRetry ? "We will try again. Please update your payment method now." : "Please update your payment method."}`,
});
const additionalFailedOwner = (amount: number, itemName: string, willRetry: boolean) => ({
  type: "non_return_charge_failed_owner",
  title: "Additional claim amount not yet collected",
  message: `The deposit part of your claim for "${itemName}" was paid to your wallet. Charging the other ${formatMoney(amount)} to the borrower's card failed${willRetry ? "; we will retry" : "; it is now with our team"}.`,
});
const borrowingRestrictedBorrower = (itemName: string) => ({
  type: "borrowing_restricted",
  title: "Borrowing and renting paused",
  message: `We could not collect an approved claim amount for "${itemName}" after several tries. You can't send new borrow or rent requests until it is resolved. Contact support to sort it out.`,
});

// ── Charging ───────────────────────────────────────────────────────────────────

export type AdditionalChargeResult =
  | { status: "none" }
  | { status: "charged"; amount: number; alreadyCharged: boolean }
  | { status: "failed"; attempts: number; exhausted: boolean; reason: string }
  | { status: "indeterminate"; reason: string }
  | { status: "not_due" };

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "Charge failed");
  return message.replace(/(?:card|payment)[ _-]?(?:number|method)\s*[:=]\s*\S+/gi, "[redacted]").slice(0, 400);
}

/**
 * Records, once, on the claim that an additional amount is owed (called when the deposit part settles). Idempotent: an
 * existing status is never reset, so a re-run of settlement can't re-open a charged or exhausted claim.
 */
export async function markAdditionalChargeOwed(claimId: number, amount: number, now = new Date()) {
  if (amount <= 0) return false;
  const updated = await db.update(securityClaims).set({
    additionalAmount: amount.toFixed(2), additionalChargeStatus: "PENDING", additionalChargeNextAttemptAt: now, updatedAt: now,
  }).where(and(eq(securityClaims.id, claimId), isNull(securityClaims.additionalChargeStatus))).returning({ id: securityClaims.id });
  return updated.length > 0;
}

/**
 * Charges the part of an approved non-return claim that is above the deposit, off-session, to the card that paid the
 * deposit. Safe to call repeatedly: a CHARGED or EXHAUSTED claim is a no-op, each definitive attempt has its own
 * deterministic idempotency key, and an unconfirmed attempt is retried with the SAME key so Stripe returns the first result
 * instead of creating a second charge. The deposit is never charged again here.
 */
export async function chargeAdditionalForClaim(claimId: number, stripe: ClaimStripeClient, now = new Date()): Promise<AdditionalChargeResult> {
  const [claim] = await db.select().from(securityClaims).where(eq(securityClaims.id, claimId)).limit(1);
  if (!claim || !claim.additionalChargeStatus || Number(claim.additionalAmount ?? 0) <= 0) return { status: "none" };
  if (claim.additionalChargeStatus === "CHARGED") return { status: "charged", amount: Number(claim.additionalAmount), alreadyCharged: true };
  if (claim.additionalChargeStatus === "EXHAUSTED") return { status: "none" };
  if (claim.additionalChargeNextAttemptAt && claim.additionalChargeNextAttemptAt > now) return { status: "not_due" };

  const [request] = await db.select().from(itemRequests).where(eq(itemRequests.id, claim.requestId)).limit(1);
  if (!request) return { status: "none" };
  const amount = Number(claim.additionalAmount);
  const cents = toCents(amount);
  const attempt = claim.additionalChargeAttempts + 1;
  const key = additionalChargeKey(claim.id, cents, attempt);
  const currency = recordCurrency(request);

  // Claim the attempt: only the caller that moves the next-attempt time out wins, so two sweeps never both go to Stripe.
  const lease = new Date(now.getTime() + ADDITIONAL_CHARGE_INDETERMINATE_RETRY_MS);
  const [claimed] = await db.update(securityClaims).set({ additionalChargeNextAttemptAt: lease, updatedAt: now }).where(and(
    eq(securityClaims.id, claim.id),
    inArray(securityClaims.additionalChargeStatus, ["PENDING", "FAILED", "INDETERMINATE"]),
    claim.additionalChargeNextAttemptAt ? eq(securityClaims.additionalChargeNextAttemptAt, claim.additionalChargeNextAttemptAt) : isNull(securityClaims.additionalChargeNextAttemptAt),
  )).returning({ id: securityClaims.id });
  if (!claimed) return { status: "not_due" };

  const [item] = request.itemId ? await db.select({ name: items.name }).from(items).where(eq(items.id, request.itemId)).limit(1) : [];
  const itemName = item?.name || "your item";

  try {
    if (!request.offSessionConsentAt || !request.maxLiabilityAmount) {
      // Nothing was agreed for this request (it predates the acknowledgment), so the card is not touched and the borrower is not
      // restricted: the claim goes straight to manual review for the part above the deposit.
      await db.update(securityClaims).set({
        additionalChargeStatus: "EXHAUSTED", additionalChargeError: "no off-session consent on this request", additionalChargeNextAttemptAt: null,
        settlementStatus: "MANUAL_REVIEW", manualReviewReason: NO_CONSENT_REASON, updatedAt: now,
      }).where(eq(securityClaims.id, claim.id));
      return { status: "failed", attempts: claim.additionalChargeAttempts, exhausted: true, reason: "no off-session consent" };
    }
    let paymentIntentId: string;
    if (isSimulated(request.depositPaymentIntentId)) {
      paymentIntentId = `simulated-additional-${claim.id}-${attempt}`;
    } else {
      // The card that paid the deposit is the card the borrower agreed to be charged; its customer and payment method are on
      // that PaymentIntent (the same source the deposit renewal uses). The users row is only a fallback.
      const depositIntent: any = await stripe.paymentIntents.retrieve(request.depositPaymentIntentId!);
      const asId = (value: any): string | null => (typeof value === "string" ? value : value?.id ?? null);
      let customerId = asId(depositIntent.customer);
      let paymentMethodId = asId(depositIntent.payment_method);
      if (!customerId || !paymentMethodId) {
        const [borrower] = await db.select({ customer: users.stripeCustomerId, method: users.stripePaymentMethodId }).from(users).where(eq(users.id, claim.borrowerId)).limit(1);
        customerId = customerId ?? borrower?.customer ?? null;
        paymentMethodId = paymentMethodId ?? borrower?.method ?? null;
      }
      if (!customerId || !paymentMethodId) {
        throw Object.assign(new Error("No saved payment method is available to charge"), { definitive: true });
      }
      const intent: any = await stripe.paymentIntents.create({
        amount: cents, currency, customer: customerId, payment_method: paymentMethodId,
        confirm: true, off_session: true,
        metadata: { type: "non_return_additional_charge", claimId: String(claim.id), requestId: String(request.id), userId: String(claim.borrowerId), attempt: String(attempt) },
        description: `ShareSwap: additional amount for an approved non-return claim (request ${request.id})`,
      } as any, { idempotencyKey: key, maxNetworkRetries: 0 });
      if (intent.status !== "succeeded") {
        // requires_action / requires_payment_method: the bank wants the cardholder, which can't happen off-session.
        try { await stripe.paymentIntents.cancel(intent.id); } catch { /* best effort */ }
        throw Object.assign(new Error(`The charge ended in ${intent.status}`), { definitive: true });
      }
      paymentIntentId = intent.id;
    }
    await recordAdditionalCharged({ claim, request, amount, paymentIntentId, currency, itemName, now });
    return { status: "charged", amount, alreadyCharged: false };
  } catch (error) {
    const definitive = (error as { definitive?: boolean }).definitive === true || !stripeOutcomeIsIndeterminate(error);
    if (!definitive) {
      await db.update(securityClaims).set({
        additionalChargeStatus: "INDETERMINATE", additionalChargeError: `indeterminate: ${errorText(error)}`,
        additionalChargeNextAttemptAt: new Date(now.getTime() + ADDITIONAL_CHARGE_INDETERMINATE_RETRY_MS), updatedAt: now,
      }).where(eq(securityClaims.id, claim.id));
      return { status: "indeterminate", reason: errorText(error) };
    }
    return recordAdditionalFailure({ claim, request, amount, attempt, itemName, now, reason: errorText(error) });
  }
}

async function recordAdditionalCharged(args: {
  claim: typeof securityClaims.$inferSelect; request: typeof itemRequests.$inferSelect; amount: number; paymentIntentId: string;
  currency: string; itemName: string; now: Date;
}) {
  const { claim, request, amount, paymentIntentId, currency, itemName, now } = args;
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT 1 FROM ${securityClaims} WHERE ${securityClaims.id} = ${claim.id} FOR UPDATE`);
    const [done] = await tx.update(securityClaims).set({
      additionalChargeStatus: "CHARGED", additionalChargedAt: now, additionalPaymentIntentId: paymentIntentId,
      additionalChargeError: null, additionalChargeNextAttemptAt: null, updatedAt: now,
    }).where(and(eq(securityClaims.id, claim.id), inArray(securityClaims.additionalChargeStatus, ["PENDING", "FAILED", "INDETERMINATE"]))).returning({ id: securityClaims.id });
    if (!done) return; // already recorded by another run
    // Money collected from the borrower goes to the owner's wallet in the wallet's own currency; anything else is paid by hand.
    const toWallet = recordCurrency(request) === PLATFORM_CURRENCY;
    if (toWallet) {
      const recorded = await recordWalletEntry(tx, {
        userId: claim.ownerId, kind: "claim_award", amountCents: toCents(amount), currency, requestId: request.id, claimId: claim.id,
        idempotencyKey: additionalAwardKey(claim.id), createdAt: now,
      });
      if (recorded) {
        const paidToDebts = await payDebtsFromCredit(tx, claim.ownerId, toCents(amount), currency, additionalAwardKey(claim.id));
        const toBalance = ((toCents(amount) - paidToDebts) / 100).toFixed(2);
        await tx.update(users).set({ rentalBalance: sql`COALESCE(${users.rentalBalance}, 0) + ${toBalance}::numeric` }).where(eq(users.id, claim.ownerId));
      }
    } else {
      await tx.insert(requestLifecycleEvents).values({
        requestId: request.id, eventType: "CLAIM_AWARD_NOT_CREDITED", idempotencyKey: `claim-additional-not-credited-${claim.id}`,
        details: { claimId: claim.id, ownerId: claim.ownerId, amount: amount.toFixed(2), currency, reason: "additional amount is not in the wallet currency; paid out by hand" },
      }).onConflictDoNothing();
      await tx.update(securityClaims).set({ settlementStatus: "MANUAL_REVIEW", manualReviewReason: "AWARD_PAYOUT_MANUAL" }).where(eq(securityClaims.id, claim.id));
    }
    // If the claim had been flagged only because this charge was failing, a success clears the flag and the restriction.
    await tx.update(securityClaims).set({ settlementStatus: "SETTLED", manualReviewReason: null }).where(and(
      eq(securityClaims.id, claim.id), eq(securityClaims.manualReviewReason, BORROWING_RESTRICTED_REASON),
    ));
    await tx.update(users).set({ borrowingRestrictedAt: null, borrowingRestrictedReason: null }).where(and(
      eq(users.id, claim.borrowerId), eq(users.borrowingRestrictedReason, BORROWING_RESTRICTED_REASON),
    ));
    await tx.insert(requestLifecycleEvents).values({
      requestId: request.id, eventType: "NON_RETURN_ADDITIONAL_CHARGED", idempotencyKey: `claim-additional-charged-${claim.id}`,
      details: { claimId: claim.id, amount: amount.toFixed(2), paymentIntentId },
    }).onConflictDoNothing();
    await tx.insert(notifications).values([
      { userId: claim.borrowerId, requestId: request.id, itemId: request.itemId, ...additionalChargedBorrower(amount, itemName) },
      { userId: claim.ownerId, requestId: request.id, itemId: request.itemId, ...additionalChargedOwner(amount, itemName) },
    ]);
  });
}

async function recordAdditionalFailure(args: {
  claim: typeof securityClaims.$inferSelect; request: typeof itemRequests.$inferSelect; amount: number; attempt: number;
  itemName: string; now: Date; reason: string;
}): Promise<AdditionalChargeResult> {
  const { claim, request, amount, attempt, itemName, now, reason } = args;
  const exhausted = attempt >= ADDITIONAL_CHARGE_MAX_ATTEMPTS;
  const delay = ADDITIONAL_CHARGE_RETRY_DELAYS_MS[Math.min(attempt - 1, ADDITIONAL_CHARGE_RETRY_DELAYS_MS.length - 1)];
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT 1 FROM ${securityClaims} WHERE ${securityClaims.id} = ${claim.id} FOR UPDATE`);
    const [moved] = await tx.update(securityClaims).set({
      additionalChargeStatus: exhausted ? "EXHAUSTED" : "FAILED", additionalChargeAttempts: attempt, additionalChargeError: `definitive: ${reason}`,
      additionalChargeNextAttemptAt: exhausted ? null : new Date(now.getTime() + delay), updatedAt: now,
      // The deposit part is already paid out and stays so; the claim only needs a person to look at the remainder.
      ...(exhausted ? { settlementStatus: "MANUAL_REVIEW", manualReviewReason: BORROWING_RESTRICTED_REASON } : {}),
    }).where(and(eq(securityClaims.id, claim.id), inArray(securityClaims.additionalChargeStatus, ["PENDING", "FAILED", "INDETERMINATE"]))).returning({ id: securityClaims.id });
    if (!moved) return;
    await tx.insert(requestLifecycleEvents).values({
      requestId: request.id, eventType: exhausted ? "NON_RETURN_ADDITIONAL_EXHAUSTED" : "NON_RETURN_ADDITIONAL_FAILED",
      idempotencyKey: `claim-additional-failed-${claim.id}-${attempt}`, details: { claimId: claim.id, amount: amount.toFixed(2), attempt, reason },
    }).onConflictDoNothing();
    await tx.insert(notifications).values([
      { userId: claim.borrowerId, requestId: request.id, itemId: request.itemId, ...additionalFailedBorrower(amount, itemName, !exhausted) },
      { userId: claim.ownerId, requestId: request.id, itemId: request.itemId, ...additionalFailedOwner(amount, itemName, !exhausted) },
      ...(exhausted ? [{ userId: claim.borrowerId, requestId: request.id, itemId: request.itemId, ...borrowingRestrictedBorrower(itemName) }] : []),
    ]);
    if (exhausted) {
      await tx.update(users).set({ borrowingRestrictedAt: now, borrowingRestrictedReason: BORROWING_RESTRICTED_REASON }).where(and(eq(users.id, claim.borrowerId), isNull(users.borrowingRestrictedAt)));
    }
  });
  return { status: "failed", attempts: attempt, exhausted, reason };
}

/**
 * After a claim's deposit part has settled (directly or through reconciliation): works out what is owed above the deposit from the
 * claim and request as they now stand, records it, and makes the first charge attempt. Never throws.
 */
export async function settleAdditionalForClaim(claimId: number, stripe: ClaimStripeClient, now = new Date()): Promise<AdditionalChargeResult> {
  try {
    const [row] = await db.select({ claim: securityClaims, request: itemRequests }).from(securityClaims)
      .innerJoin(itemRequests, eq(itemRequests.id, securityClaims.requestId)).where(eq(securityClaims.id, claimId)).limit(1);
    if (!row || !isNonReturnClaimType(row.claim.claimType)) return { status: "none" };
    const deposit = Number(row.request.depositCapturedAmount ?? row.request.trustDepositAmount ?? 0);
    const { additional } = computeRecovery({
      deposit, approvedLoss: Number(row.claim.approvedAmount ?? 0),
      maxLiability: row.request.maxLiabilityAmount != null ? Number(row.request.maxLiabilityAmount) : null,
    });
    if (additional <= 0) return { status: "none" };
    await markAdditionalChargeOwed(claimId, additional, now);
    return await chargeAdditionalForClaim(claimId, stripe, now);
  } catch (error) {
    console.error("[non-return-recovery] could not start the additional charge", { claimId, error: errorText(error) });
    return { status: "failed", attempts: 0, exhausted: false, reason: errorText(error) };
  }
}

/** The scheduled sweep: every claim whose additional charge is due again. Never throws for one claim's failure. */
export async function retryAdditionalCharges(stripe: ClaimStripeClient, now = new Date(), options: { onlyClaimIds?: number[]; limit?: number } = {}) {
  if (options.onlyClaimIds && options.onlyClaimIds.length === 0) return { checked: 0, charged: 0, failed: 0 };
  const due = await db.select({ id: securityClaims.id }).from(securityClaims).where(and(
    inArray(securityClaims.additionalChargeStatus, ["PENDING", "FAILED", "INDETERMINATE"]),
    or(isNull(securityClaims.additionalChargeNextAttemptAt), lte(securityClaims.additionalChargeNextAttemptAt, now)),
    ...(options.onlyClaimIds ? [inArray(securityClaims.id, options.onlyClaimIds)] : []),
  )).limit(options.limit ?? 5);
  let charged = 0, failed = 0;
  for (const row of due) {
    try {
      const result = await chargeAdditionalForClaim(row.id, stripe, now);
      if (result.status === "charged" && !result.alreadyCharged) charged++;
      if (result.status === "failed") failed++;
    } catch (error) {
      failed++;
      console.error("[non-return-recovery] additional charge errored", { claimId: row.id, error: errorText(error) });
    }
  }
  return { checked: due.length, charged, failed };
}
