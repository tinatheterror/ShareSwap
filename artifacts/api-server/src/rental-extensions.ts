import { and, eq, inArray, sql } from "drizzle-orm";
import { db, extensionRequests, itemRequests, items, messages, notifications, rentalPayouts, users } from "@workspace/db";
import { holdsEnabled, processingFeeFor } from "./deposit-bands";
import { recordCurrency } from "./payment-currency";
import { rentalPlatformFeeRate } from "./platform-fee";
import { rentalWeeklyRate, type RentalPricingItemInput } from "./rental-pricing";
import { stripeOutcomeIsIndeterminate } from "./stripe-outcome";
import { toCents } from "./wallet-ledger";

/**
 * Rental extensions are paid; borrow extensions stay free. A rental can only be extended before its return deadline; a borrow can be
 * extended before or after the due time (after it, the new date counts from now).
 *
 * - Price: the item's daily rate (its weekly rate / 7, no multi-day discount) x the extra days, plus the usual processing fee on that
 *   amount (processingFeeFor, the same formula as every other charge). The renter is charged only when the owner accepts.
 * - Accept: the renter's saved card is charged off-session. Paid: the return date moves and the owner's earnings get a payout row of
 *   their own (kind 'extension', held, same platform fee and release hold as the rental). Not paid: the date does not move, the request
 *   becomes 'payment_failed', both are told, and the renter can retry (or change their card first) until the return deadline.
 * - Unanswered (and unpaid) requests are declined when the return deadline they were asked before passes.
 * - Once applied, the charge is not refunded by cancel, expiry or a handoff dispute (those skip kind 'extension'): only a claim or an admin does.
 */

export const EXTENSION_ACTIVE_STATUSES = ["IN_PROGRESS", "RETURN_DUE", "OVERDUE_GRACE", "OVERDUE", "SERIOUSLY_OVERDUE"] as const;

export interface ExtensionQuote {
  days: number;
  dailyRate: number;
  /** The extra days' rental price, which the owner earns (less the platform fee). */
  rentalAmount: number;
  processingFee: number;
  /** What the renter is charged: rentalAmount + processingFee. */
  total: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The price of `days` extra days of a rental, or null when the item has no usable rate. */
export function extensionQuote(item: RentalPricingItemInput, days: number): ExtensionQuote | null {
  const weekly = rentalWeeklyRate(item);
  if (!Number.isFinite(weekly) || weekly <= 0 || !Number.isFinite(days) || days < 1) return null;
  const dailyRate = weekly / 7;
  const rentalAmount = round2(dailyRate * days);
  if (!(rentalAmount > 0)) return null;
  const processingFee = round2(processingFeeFor(rentalAmount));
  return { days, dailyRate: round2(dailyRate), rentalAmount, processingFee, total: round2(rentalAmount + processingFee) };
}

const money = (n: number) => `$${n.toFixed(n % 1 === 0 ? 0 : 2)}`;

export function extensionPriceLine(q: Pick<ExtensionQuote, "days" | "rentalAmount" | "processingFee">): string {
  return `${q.days} extra day${q.days === 1 ? "" : "s"}: ${money(q.rentalAmount)} + $${q.processingFee.toFixed(2)} fee. You'll only be charged if the owner accepts.`;
}

/** One thing to tell someone after a commit: the in-app notification, the chat event, and the push. */
export interface ExtensionDelivery {
  userId: number;
  notification?: typeof notifications.$inferSelect;
  message?: typeof messages.$inferSelect;
  push?: { title: string; body: string; data: Record<string, unknown> };
}

export type ExtensionOutcome =
  | { ok: true; status: number; body: Record<string, unknown>; deliveries: ExtensionDelivery[] }
  | { ok: false; status: number; error: string; deliveries: ExtensionDelivery[]; body?: Record<string, unknown> };

type StripeLike = { paymentIntents: { create(params: any, options?: any): Promise<any>; retrieve(id: string): Promise<any>; cancel(id: string): Promise<any> }; refunds?: { create(params: any, options?: any): Promise<any> } };

const isSimulated = (id?: string | null) => !!id && id.startsWith("simulated-");
const shortName = (name: string) => (name.length > 22 ? `${name.slice(0, 22)}…` : name);
const dateText = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
const dateTextYear = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

type ExtRow = typeof extensionRequests.$inferSelect;

/**
 * The date an extension counts from: a rental's return deadline (returnDeadlineAt, or the end date when it has none, the same rule
 * the web and mobile apps use to show "Need more time?"), a borrow's end date. A rental can only be extended before it.
 */
export function extensionDeadline(request: { requestType: string | null; endDate: Date | null; returnDeadlineAt?: Date | null }): Date | null {
  return request.requestType === "RENT" ? (request.returnDeadlineAt ?? request.endDate ?? null) : (request.endDate ?? null);
}

export const isPaidExtension = (ext: Pick<ExtRow, "rentalAmount">) => Number(ext.rentalAmount ?? 0) > 0;

interface RequestFacts {
  id: number; itemId: number; requesterId: number; ownerId: number; itemName: string; status: string; requestType: string;
  returnDeadlineAt: Date | null; endDate: Date | null; depositMode: string | null; depositAuthorizationExpiresAt: Date | null;
  depositPaymentIntentId: string | null; paymentCurrency: string | null;
}

async function loadRequest(tx: Pick<typeof db, "select">, requestId: number): Promise<RequestFacts | null> {
  const [row] = await tx
    .select({
      id: itemRequests.id, itemId: itemRequests.itemId, requesterId: itemRequests.requesterId, ownerId: items.ownerId, itemName: items.name,
      status: itemRequests.status, requestType: itemRequests.requestType, returnDeadlineAt: itemRequests.returnDeadlineAt, endDate: itemRequests.endDate,
      depositMode: itemRequests.depositMode, depositAuthorizationExpiresAt: itemRequests.depositAuthorizationExpiresAt,
      depositPaymentIntentId: itemRequests.depositPaymentIntentId, paymentCurrency: itemRequests.paymentCurrency,
    })
    .from(itemRequests)
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .where(eq(itemRequests.id, requestId))
    .limit(1);
  return (row as RequestFacts | undefined) ?? null;
}

const lockRequest = (tx: any, requestId: number) => tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${requestId} FOR UPDATE`);

async function note(tx: any, values: typeof notifications.$inferInsert) {
  const [row] = await tx.insert(notifications).values(values).returning();
  return row as typeof notifications.$inferSelect;
}
async function event(tx: any, values: { content: string; senderId: number; receiverId: number; requestId: number; metadata: Record<string, unknown> }) {
  const [row] = await tx.insert(messages).values({ ...values, messageType: "event" }).returning();
  return row as typeof messages.$inferSelect;
}

const chatData = (partnerId: number, request: Pick<RequestFacts, "id" | "itemId">) => ({ screen: "chat", chatUserId: partnerId, requestId: request.id, itemId: request.itemId });

/** The owner declines: nothing was charged. */
async function declineTx(tx: any, ext: ExtRow, request: RequestFacts, actorId: number, reasonText: string | null): Promise<ExtensionDelivery[]> {
  const body = reasonText ?? `Your extension request for "${request.itemName}" was declined.`;
  const renterNote = await note(tx, { userId: ext.borrowerId, type: "extension_declined", title: "Extension declined", message: body, itemId: request.itemId, requestId: request.id, isRead: false });
  const msg = await event(tx, {
    content: "❌ Extension declined", senderId: actorId, receiverId: ext.borrowerId, requestId: request.id,
    metadata: { eventType: "extension_declined", requestedEndDate: ext.requestedEndDate.toISOString(), extensionId: ext.id },
  });
  return [{ userId: ext.borrowerId, notification: renterNote, message: msg, push: { title: renterNote.title, body: renterNote.message, data: chatData(ext.ownerId, request) } }];
}

/** The date moves. Called inside the transaction that holds the request lock, after the extension was paid (or when it is free). */
async function applyAcceptedTx(tx: any, ext: ExtRow, request: RequestFacts, ownerId: number, now: Date, paid: { paymentIntentId: string } | null): Promise<ExtensionDelivery[]> {
  const holds = holdsEnabled();
  const [updatedRequest] = await tx
    .update(itemRequests)
    .set({
      endDate: ext.requestedEndDate,
      returnDeadlineAt: ext.requestedEndDate,
      status: "IN_PROGRESS",
      overdueStage: "ACTIVE",
      overdueStageChangedAt: now,
      // An extension must be reviewed if it outlives a deposit authorization (holds only: with HOLDS_ENABLED off there is nothing to
      // protect); it never creates/replaces a hold.
      ...(holds ? {
        depositRenewalStatus: sql`CASE WHEN ${itemRequests.depositMode} = 'authorization'
          AND ${itemRequests.depositAuthorizationExpiresAt} < ${ext.requestedEndDate}
          THEN 'protection_review_required' ELSE ${itemRequests.depositRenewalStatus} END`,
      } : {}),
    })
    .where(and(eq(itemRequests.id, request.id), inArray(itemRequests.status, [...EXTENSION_ACTIVE_STATUSES])))
    .returning({ id: itemRequests.id });
  if (!updatedRequest) {
    throw Object.assign(new Error("The item is already being returned, so the extension cannot be approved."), { status: 409 });
  }

  const [updatedExt] = await tx
    .update(extensionRequests)
    .set({
      status: "accepted", respondedAt: now, approvedEndDate: ext.requestedEndDate, approvedBy: ownerId,
      depositProtectionReviewRequired: holds,
      ...(paid ? { paymentStatus: "charged", paymentIntentId: paid.paymentIntentId, paymentError: null, chargedAt: now } : {}),
    })
    .where(and(eq(extensionRequests.id, ext.id), inArray(extensionRequests.status, ["pending", "charging"])))
    .returning({ id: extensionRequests.id });
  if (!updatedExt) throw Object.assign(new Error("This extension request was already handled."), { status: 409 });

  if (paid) {
    // The owner's earnings from the extension: their own held payout, the same platform fee as the rental, released on the same hold.
    const rentalAmount = Number(ext.rentalAmount ?? 0);
    const [renter] = await tx.select({ tier: users.subscriptionTier }).from(users).where(eq(users.id, ext.borrowerId)).limit(1);
    const platformFee = parseFloat((rentalAmount * rentalPlatformFeeRate(renter?.tier || "free", now)).toFixed(2));
    const net = parseFloat((rentalAmount - platformFee).toFixed(2));
    await tx.insert(rentalPayouts).values({
      userId: ownerId, requestId: request.id, kind: "extension",
      amount: rentalAmount.toFixed(2), rentalAmount: rentalAmount.toFixed(2), platformFee: platformFee.toFixed(2), processingFee: "0.00", netAmount: net.toFixed(2),
      status: "held", stripePaymentIntentId: paid.paymentIntentId,
    });
    await tx.update(users).set({ pendingRentalBalance: sql`COALESCE(${users.pendingRentalBalance}, 0) + ${net.toFixed(2)}` }).where(eq(users.id, ownerId));
  }

  const when = ext.requestedEndDate;
  const renterNote = await note(tx, {
    userId: ext.borrowerId, type: "extension_accepted", title: "Extension accepted!",
    message: `Your return date for "${request.itemName}" has been extended to ${dateTextYear(when)}.${paid ? ` You were charged ${money(Number(ext.rentalAmount) + Number(ext.processingFee ?? 0))}.` : ""}`,
    itemId: request.itemId, requestId: request.id, isRead: false,
  });
  const msg = await event(tx, {
    content: `✅ Extension accepted — new return date: ${dateText(when)}`, senderId: ownerId, receiverId: ext.borrowerId, requestId: request.id,
    metadata: { eventType: "extension_accepted", requestedEndDate: when.toISOString(), extensionId: ext.id },
  });
  return [{ userId: ext.borrowerId, notification: renterNote, message: msg, push: { title: renterNote.title, body: renterNote.message, data: chatData(ownerId, request) } }];
}

/** The card is charged but the date did not move: both are told. Runs after a failed (or indeterminate) charge. */
async function paymentFailedTx(tx: any, ext: ExtRow, request: RequestFacts, reason: string): Promise<ExtensionDelivery[]> {
  await tx.update(extensionRequests)
    .set({ status: "payment_failed", paymentStatus: "failed", paymentError: reason.slice(0, 300), respondedAt: new Date() })
    .where(and(eq(extensionRequests.id, ext.id), eq(extensionRequests.status, "charging")));
  const renterNote = await note(tx, {
    userId: ext.borrowerId, type: "extension_payment_failed", title: "Extension payment failed",
    message: `Payment failed. Extension not applied. Retry the payment or change your card for "${shortName(request.itemName)}".`,
    itemId: request.itemId, requestId: request.id, isRead: false,
  });
  const ownerNote = await note(tx, {
    userId: ext.ownerId, type: "extension_payment_failed", title: "Extension payment failed",
    message: `Payment failed, return date unchanged for "${shortName(request.itemName)}".`,
    itemId: request.itemId, requestId: request.id, isRead: false,
  });
  const msg = await event(tx, {
    content: "⚠️ Extension payment failed — return date unchanged", senderId: ext.ownerId, receiverId: ext.borrowerId, requestId: request.id,
    metadata: { eventType: "extension_payment_failed", extensionId: ext.id, requestedEndDate: ext.requestedEndDate.toISOString() },
  });
  return [
    { userId: ext.borrowerId, notification: renterNote, message: msg, push: { title: renterNote.title, body: renterNote.message, data: chatData(ext.ownerId, request) } },
    { userId: ext.ownerId, notification: ownerNote, push: { title: ownerNote.title, body: ownerNote.message, data: chatData(ext.borrowerId, request) } },
  ];
}

type ChargeResult = { ok: true; paymentIntentId: string } | { ok: false; reason: string; indeterminate: boolean };

/** Charges the renter's saved card, off-session, for the extension's rental amount plus its processing fee. */
async function chargeRenter(stripe: StripeLike, ext: ExtRow, request: RequestFacts, attempt: number): Promise<ChargeResult> {
  if (isSimulated(request.depositPaymentIntentId)) return { ok: true, paymentIntentId: `simulated-extension-${ext.id}-${attempt}` };
  try {
    const cents = toCents(Number(ext.rentalAmount ?? 0) + Number(ext.processingFee ?? 0));
    // The card they have saved now (so changing the card then retrying works); the card of the deposit payment is the fallback.
    const [renter] = await db.select({ customer: users.stripeCustomerId, method: users.stripePaymentMethodId }).from(users).where(eq(users.id, ext.borrowerId)).limit(1);
    let customer = renter?.customer ?? null;
    let method = renter?.method ?? null;
    if ((!customer || !method) && request.depositPaymentIntentId) {
      const depositIntent = await stripe.paymentIntents.retrieve(request.depositPaymentIntentId);
      const id = (v: any): string | null => (typeof v === "string" ? v : v?.id ?? null);
      customer = customer ?? id(depositIntent.customer);
      method = method ?? id(depositIntent.payment_method);
    }
    if (!customer || !method) return { ok: false, reason: "No saved card to charge", indeterminate: false };
    const intent = await stripe.paymentIntents.create({
      amount: cents, currency: recordCurrency(request), customer, payment_method: method, confirm: true, off_session: true,
      metadata: { type: "rental_extension", extensionId: String(ext.id), requestId: String(request.id), userId: String(ext.borrowerId), rentalAmount: String(ext.rentalAmount), processingFee: String(ext.processingFee ?? 0) },
      description: `ShareSwap rental extension for request #${request.id}`,
    }, { idempotencyKey: `extension-charge-${ext.id}-${attempt}`, maxNetworkRetries: 0 });
    if (intent.status !== "succeeded") {
      try { await stripe.paymentIntents.cancel(intent.id); } catch { /* best effort */ }
      return { ok: false, reason: `The charge ended in ${intent.status}`, indeterminate: false };
    }
    return { ok: true, paymentIntentId: intent.id };
  } catch (error: any) {
    const indeterminate = stripeOutcomeIsIndeterminate(error);
    return { ok: false, reason: `${indeterminate ? "indeterminate: " : ""}${error?.message ?? "The charge failed"}`, indeterminate };
  }
}

/** After the charge: apply it, or record the failure. A charge that succeeded but cannot be applied (the item was returned meanwhile) is refunded. */
async function finishCharge(stripe: StripeLike, ext: ExtRow, request: RequestFacts, result: ChargeResult, ownerId: number, now: Date): Promise<ExtensionOutcome> {
  try {
    const deliveries = await db.transaction(async (tx) => {
      await lockRequest(tx, request.id);
      if (!result.ok) return paymentFailedTx(tx, ext, request, result.reason);
      return applyAcceptedTx(tx, ext, request, ownerId, now, { paymentIntentId: result.paymentIntentId });
    });
    if (!result.ok) {
      return { ok: false, status: 402, error: "Payment failed. Extension not applied.", deliveries, body: { status: "payment_failed" } };
    }
    return { ok: true, status: 200, body: { success: true, status: "accepted" }, deliveries };
  } catch (error: any) {
    if (result.ok && !isSimulated(result.paymentIntentId) && stripe.refunds) {
      try { await stripe.refunds.create({ payment_intent: result.paymentIntentId, reason: "requested_by_customer" }, { idempotencyKey: `extension-refund-${ext.id}` }); } catch (e) { console.error("[extension] could not refund an unapplied extension charge:", e); }
    }
    await db.update(extensionRequests).set({ status: "declined", paymentStatus: "refunded", paymentIntentId: result.ok ? result.paymentIntentId : null, respondedAt: now })
      .where(and(eq(extensionRequests.id, ext.id), eq(extensionRequests.status, "charging")));
    return { ok: false, status: error?.status || 500, error: error?.message || "Failed to respond to extension", deliveries: [] };
  }
}

/** The owner answers a pending extension request. */
export async function respondToExtension(args: { requestId: number; userId: number; action: "accept" | "decline"; stripe: StripeLike; now?: Date }): Promise<ExtensionOutcome> {
  const now = args.now ?? new Date();
  type Phase1 = { done: ExtensionOutcome } | { charge: { ext: ExtRow; request: RequestFacts; attempt: number } };
  let phase: Phase1;
  try {
    phase = await db.transaction(async (tx): Promise<Phase1> => {
      await lockRequest(tx, args.requestId);
      const [pending] = await tx.select().from(extensionRequests)
        .where(and(eq(extensionRequests.requestId, args.requestId), eq(extensionRequests.status, "pending")))
        .orderBy(sql`${extensionRequests.createdAt} DESC`).limit(1);
      if (!pending) return { done: { ok: false, status: 404, error: "No pending extension request", deliveries: [] } };
      if (pending.ownerId !== args.userId) return { done: { ok: false, status: 403, error: "Not your item", deliveries: [] } };
      const request = await loadRequest(tx, args.requestId);
      if (request?.status !== "IN_PROGRESS") {
        return { done: { ok: false, status: 400, error: "This item is being returned, so the extension can no longer be approved.", deliveries: [] } };
      }
      if (args.action === "decline") {
        const [declined] = await tx.update(extensionRequests).set({ status: "declined", respondedAt: now })
          .where(and(eq(extensionRequests.id, pending.id), eq(extensionRequests.status, "pending"))).returning({ id: extensionRequests.id });
        if (!declined) throw Object.assign(new Error("This extension request was already handled."), { status: 409 });
        return { done: { ok: true, status: 200, body: { success: true, status: "declined" }, deliveries: await declineTx(tx, pending, request, args.userId, null) } };
      }
      const [alreadyAccepted] = await tx.select({ id: extensionRequests.id }).from(extensionRequests)
        .where(and(eq(extensionRequests.requestId, args.requestId), eq(extensionRequests.status, "accepted"))).limit(1);
      if (alreadyAccepted) return { done: { ok: false, status: 400, error: "An extension has already been used for this transaction.", deliveries: [] } };
      // A rental extension must be answered before the return deadline it was asked before (the expiry job declines it at the deadline;
      // this closes the gap until that job runs): a paid extension can never move a rental that is already due.
      if (request.requestType === "RENT" && pending.previousEndDate && now.getTime() >= pending.previousEndDate.getTime()) {
        return { done: { ok: false, status: 400, error: "The return deadline has passed, so this rental extension can no longer be accepted.", deliveries: [] } };
      }
      if (!(request.requestType === "RENT" && isPaidExtension(pending))) {
        const deliveries = await applyAcceptedTx(tx, pending, request, args.userId, now, null);
        return { done: { ok: true, status: 200, body: { success: true, status: "accepted" }, deliveries } };
      }
      // Claim the request for this one charge: a second accept finds nothing pending, so nobody is charged twice.
      const [claimed] = await tx.update(extensionRequests)
        .set({ status: "charging", paymentStatus: "charging", paymentAttempts: sql`${extensionRequests.paymentAttempts} + 1`, respondedAt: now })
        .where(and(eq(extensionRequests.id, pending.id), eq(extensionRequests.status, "pending"))).returning();
      if (!claimed) throw Object.assign(new Error("This extension request was already handled."), { status: 409 });
      return { charge: { ext: claimed, request, attempt: claimed.paymentAttempts } };
    });
  } catch (error: any) {
    return { ok: false, status: error?.status || 500, error: error?.message || "Failed to respond to extension", deliveries: [] };
  }
  if ("done" in phase) return phase.done;
  const result = await chargeRenter(args.stripe, phase.charge.ext, phase.charge.request, phase.charge.attempt);
  return finishCharge(args.stripe, phase.charge.ext, phase.charge.request, result, args.userId, now);
}

/** The renter tries the payment again (after changing their card, or the same one) for an extension the owner accepted. */
export async function retryExtensionPayment(args: { requestId: number; userId: number; stripe: StripeLike; now?: Date }): Promise<ExtensionOutcome> {
  const now = args.now ?? new Date();
  type Phase1 = { done: ExtensionOutcome } | { charge: { ext: ExtRow; request: RequestFacts; attempt: number } };
  let phase: Phase1;
  try {
    phase = await db.transaction(async (tx): Promise<Phase1> => {
      await lockRequest(tx, args.requestId);
      const [failed] = await tx.select().from(extensionRequests)
        .where(and(eq(extensionRequests.requestId, args.requestId), eq(extensionRequests.status, "payment_failed")))
        .orderBy(sql`${extensionRequests.createdAt} DESC`).limit(1);
      if (!failed) return { done: { ok: false, status: 404, error: "There is no extension payment to retry", deliveries: [] } };
      if (failed.borrowerId !== args.userId) return { done: { ok: false, status: 403, error: "Not your rental", deliveries: [] } };
      const request = await loadRequest(tx, args.requestId);
      if (!request || request.status !== "IN_PROGRESS") return { done: { ok: false, status: 400, error: "This rental can no longer be extended", deliveries: [] } };
      const deadline = failed.previousEndDate ?? request.returnDeadlineAt ?? request.endDate;
      if (deadline && now.getTime() >= deadline.getTime() && failed.createdAt.getTime() < deadline.getTime()) {
        return { done: { ok: false, status: 400, error: "The return date has passed, so this extension request has expired", deliveries: [] } };
      }
      // An earlier attempt whose outcome is unknown is repeated with the same key, so Stripe answers with what happened the first time.
      const unknownOutcome = (failed.paymentError ?? "").startsWith("indeterminate:");
      const [claimed] = await tx.update(extensionRequests)
        .set({ status: "charging", paymentStatus: "charging", ...(unknownOutcome ? {} : { paymentAttempts: sql`${extensionRequests.paymentAttempts} + 1` }) })
        .where(and(eq(extensionRequests.id, failed.id), eq(extensionRequests.status, "payment_failed"))).returning();
      if (!claimed) throw Object.assign(new Error("This extension payment is already being retried."), { status: 409 });
      return { charge: { ext: claimed, request, attempt: claimed.paymentAttempts } };
    });
  } catch (error: any) {
    return { ok: false, status: error?.status || 500, error: error?.message || "Failed to retry the extension payment", deliveries: [] };
  }
  if ("done" in phase) return phase.done;
  const result = await chargeRenter(args.stripe, phase.charge.ext, phase.charge.request, phase.charge.attempt);
  return finishCharge(args.stripe, phase.charge.ext, phase.charge.request, result, phase.charge.ext.ownerId, now);
}

/** A request sent after the return deadline is declined if the owner has not answered within this long. */
export const LATE_EXTENSION_ANSWER_MS = 24 * 3_600_000;

/**
 * Declines the extension requests nobody answered (or whose payment never went through):
 * - one asked before the return deadline, when that deadline passes;
 * - one asked after the deadline (only a borrow can be: a rental cannot be extended once due), 24 hours after it was sent.
 * Nobody is charged for a declined request.
 */
export async function autoDeclineExpiredExtensions(now: Date = new Date()): Promise<{ declined: number; failed: number; deliveries: ExtensionDelivery[] }> {
  const lateCutoff = new Date(now.getTime() - LATE_EXTENSION_ANSWER_MS);
  const due = await db.select().from(extensionRequests).where(and(
    inArray(extensionRequests.status, ["pending", "payment_failed"]),
    sql`(
      (${extensionRequests.createdAt} < ${extensionRequests.previousEndDate} AND ${extensionRequests.previousEndDate} <= ${now})
      OR (${extensionRequests.createdAt} >= ${extensionRequests.previousEndDate}
          AND COALESCE(CASE WHEN ${extensionRequests.status} = 'payment_failed' THEN ${extensionRequests.respondedAt} END, ${extensionRequests.createdAt}) <= ${lateCutoff})
    )`,
  ));
  const deliveries: ExtensionDelivery[] = [];
  let declined = 0;
  let failed = 0;
  for (const ext of due) {
    try {
      const out = await db.transaction(async (tx) => {
        await lockRequest(tx, ext.requestId);
        const [row] = await tx.update(extensionRequests).set({ status: "declined", respondedAt: now, ...(ext.status === "payment_failed" ? { paymentStatus: "failed" } : {}) })
          .where(and(eq(extensionRequests.id, ext.id), eq(extensionRequests.status, ext.status))).returning();
        if (!row) return null;
        const request = await loadRequest(tx, ext.requestId);
        if (!request) return null;
        const unpaid = ext.status === "payment_failed";
        const late = !!ext.previousEndDate && ext.createdAt.getTime() >= ext.previousEndDate.getTime();
        const name = shortName(request.itemName);
        const renterNote = await note(tx, {
          userId: ext.borrowerId, type: "extension_declined", title: "Extension request expired",
          message: unpaid
            ? `Your extension for "${name}" was not applied: the payment did not go through${late ? " within 24 hours" : " before the return date"}.`
            : `Your extension request for "${name}" was not answered ${late ? "within 24 hours" : "before the return date"}, so it was declined. You were not charged.`,
          itemId: request.itemId, requestId: request.id, isRead: false,
        });
        const ownerNote = await note(tx, {
          userId: ext.ownerId, type: "extension_declined", title: "Extension request expired",
          message: `The extension request for "${name}" expired ${late ? "after 24 hours without an answer" : "at the return date"}. The return date is unchanged.`,
          itemId: request.itemId, requestId: request.id, isRead: false,
        });
        const msg = await event(tx, {
          content: "❌ Extension declined — the return date passed", senderId: ext.ownerId, receiverId: ext.borrowerId, requestId: request.id,
          metadata: { eventType: "extension_declined", requestedEndDate: ext.requestedEndDate.toISOString(), extensionId: ext.id, expired: true },
        });
        return [
          { userId: ext.borrowerId, notification: renterNote, message: msg, push: { title: renterNote.title, body: renterNote.message, data: chatData(ext.ownerId, request) } },
          { userId: ext.ownerId, notification: ownerNote, push: { title: ownerNote.title, body: ownerNote.message, data: chatData(ext.borrowerId, request) } },
        ] as ExtensionDelivery[];
      });
      if (out) { declined++; deliveries.push(...out); }
    } catch (error) {
      failed++;
      console.error(`[extension-expiry] could not decline extension ${ext.id}:`, error);
    }
  }
  return { declined, failed, deliveries };
}

export const EXTENSION_EXPIRY_INTERVAL_MS = 5 * 60 * 1000;
