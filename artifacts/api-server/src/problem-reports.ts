import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Express, Request, RequestHandler, Response } from "express";
import {
  db, disputePhotos, disputeStatements, disputes, evidenceUploads, itemRequests, items, messages, notifications,
  transactionConditionPhotos, users,
  PROBLEM_REPORT_REASON_KEYS,
} from "@workspace/db";
import { rejectDisallowedText } from "./content-policy";
import { handoffReportProblemEnabled } from "./handoff-flags";
import { privateFileUrl, privateTokenOf, savePrivateUpload } from "./private-files";

/**
 * "Report a problem" for swaps, borrows and rentals (gifts have no dispute flow: issues with a gift go through Report user / block).
 *
 * Nothing is opened by a tap. The apps show a form (reason, details, optional photos) and a confirmation, and only then call
 * POST /api/requests/:id/problem-report. The first report for a request and stage opens the dispute and pauses the request; the other
 * person then adds their own statement to it (one per person). The request is paused by its status, which every payout, deposit
 * release, return confirmation and sweep already respects:
 *   handoff (swap) / pickup (borrow, rent): ACCEPTED or DEPOSIT_CONFIRMED -> HANDOFF_DISPUTED
 *   return (borrow, rent):                   IN_PROGRESS or RETURN_REQUESTED -> DISPUTED   (payout and deposit stay held)
 * Admins decide as before (handoff-disputes / disputes queues); a dispute row is closed lazily once its request leaves those statuses.
 */
export type ReportStage = "handoff" | "pickup" | "return";
export type ReportReasonKey = (typeof PROBLEM_REPORT_REASON_KEYS)[number];
export type ReportTransactionType = "swap" | "borrow" | "rent";

export const REPORT_DETAILS_MIN = 10;
export const REPORT_DETAILS_MAX = 2000;
export const REPORT_PHOTOS_MAX = 5;
export const CONDITION_PHOTOS_MAX = 5;

const LABELS: Record<ReportReasonKey, string> = {
  no_show: "Other person didn't show up",
  not_as_described: "Item not as described",
  damaged: "Item damaged",
  wrong_item: "Wrong item",
  other: "Other",
  not_returned: "Item not returned",
  returned_late: "Returned late",
  returned_damaged: "Returned damaged",
  wrong_item_returned: "Wrong item returned",
  payment_issue: "Payment issue",
  deposit_dispute: "Deposit dispute",
};
/** The reasons where a photo is the fastest way to a decision: the form shows "Photos help us resolve this faster." */
const PHOTO_REASONS = new Set<ReportReasonKey>(["not_as_described", "damaged", "wrong_item", "returned_damaged", "wrong_item_returned"]);

const PICKUP_REASONS: ReportReasonKey[] = ["no_show", "not_as_described", "damaged", "wrong_item", "other"];
const RETURN_REASONS: ReportReasonKey[] = ["not_returned", "returned_late", "returned_damaged", "wrong_item_returned", "other"];

export function reasonKeysFor(type: ReportTransactionType, stage: ReportStage): ReportReasonKey[] {
  if (type === "swap") return stage === "handoff" ? PICKUP_REASONS : [];
  if (stage === "pickup") return type === "rent" ? [...PICKUP_REASONS.slice(0, 4), "payment_issue", "other"] : PICKUP_REASONS;
  if (stage === "return") return type === "rent" ? [...RETURN_REASONS.slice(0, 4), "deposit_dispute", "payment_issue", "other"] : RETURN_REASONS;
  return [];
}

export const reasonsFor = (type: ReportTransactionType, stage: ReportStage) =>
  reasonKeysFor(type, stage).map((key) => ({ key, label: LABELS[key], photosHelp: PHOTO_REASONS.has(key) }));

export const reasonLabel = (key: string) => LABELS[key as ReportReasonKey] ?? key;

/** swap | borrow | rent for a request type; null for a gift (no dispute flow) or anything else. */
export function reportTransactionType(requestType: string | null | undefined): ReportTransactionType | null {
  const t = (requestType ?? "").toUpperCase();
  return t === "SWAP" ? "swap" : t === "BORROW" ? "borrow" : t === "RENT" ? "rent" : null;
}

export const reportNoun = (type: ReportTransactionType) => (type === "swap" ? "swap" : type === "borrow" ? "loan" : "rental");

const PRE_HANDOFF_STATUSES = ["ACCEPTED", "DEPOSIT_CONFIRMED"];
const RETURN_STATUSES = ["IN_PROGRESS", "RETURN_REQUESTED"];
const PAUSED_STATUSES = ["HANDOFF_DISPUTED", "DISPUTED"];

/** The stage a request in this status can be reported at, or null when it cannot be reported now. */
export function reportableStage(type: ReportTransactionType, status: string): ReportStage | null {
  if (PRE_HANDOFF_STATUSES.includes(status)) return type === "swap" ? "handoff" : "pickup";
  if (type !== "swap" && RETURN_STATUSES.includes(status)) return "return";
  return null;
}

export type ValidatedReport = { reason: ReportReasonKey; details: string; photoTokens: string[] };

/** Checks what the person typed; the error is the message to show. Photos are checked against the uploads separately. */
export function validateReportInput(type: ReportTransactionType, stage: ReportStage, body: unknown): { ok: true; value: ValidatedReport } | { ok: false; error: string; code: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const reason = typeof b.reason === "string" ? b.reason : "";
  if (!reasonKeysFor(type, stage).includes(reason as ReportReasonKey)) return { ok: false, error: "Pick a reason from the list.", code: "INVALID_REASON" };
  const details = typeof b.details === "string" ? b.details.trim() : "";
  if (details.length < REPORT_DETAILS_MIN) return { ok: false, error: `Tell us what happened (at least ${REPORT_DETAILS_MIN} characters).`, code: "DETAILS_TOO_SHORT" };
  if (details.length > REPORT_DETAILS_MAX) return { ok: false, error: `The details are too long (${REPORT_DETAILS_MAX} characters at most).`, code: "DETAILS_TOO_LONG" };
  const ids = b.photoIds == null ? [] : b.photoIds;
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) return { ok: false, error: "photoIds must be a list of uploaded photos.", code: "INVALID_PHOTOS" };
  if (ids.length > REPORT_PHOTOS_MAX) return { ok: false, error: `Add at most ${REPORT_PHOTOS_MAX} photos.`, code: "TOO_MANY_PHOTOS" };
  if (new Set(ids).size !== ids.length) return { ok: false, error: "The same photo was added twice.", code: "INVALID_PHOTOS" };
  return { ok: true, value: { reason: reason as ReportReasonKey, details, photoTokens: ids as string[] } };
}

type Executor = Pick<typeof db, "select" | "update" | "insert" | "execute">;

/** Closes the open disputes of a request that is no longer paused (an admin decided it, or it was cancelled). */
export async function closeStaleDisputes(executor: Executor, requestId: number, status: string) {
  if (PAUSED_STATUSES.includes(status)) return;
  await executor.update(disputes).set({ status: "resolved", resolvedAt: new Date() }).where(and(eq(disputes.transactionId, requestId), eq(disputes.status, "open")));
}

interface Context {
  request: typeof itemRequests.$inferSelect;
  item: typeof items.$inferSelect;
  type: ReportTransactionType | null;
  role: "owner" | "requester" | null;
}

async function loadContext(executor: Executor, requestId: number, userId: number): Promise<Context | null> {
  const [row] = await executor.select().from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(eq(itemRequests.id, requestId)).limit(1);
  if (!row) return null;
  const role = row.items.ownerId === userId ? "owner" : row.item_requests.requesterId === userId ? "requester" : null;
  return { request: row.item_requests, item: row.items, type: reportTransactionType(row.item_requests.requestType), role };
}

const shortName = (name: string) => (name.length > 20 ? `${name.slice(0, 20)}…` : name);

async function nameOf(userId: number | null): Promise<string> {
  if (!userId) return "The other person";
  const [u] = await db.select({ displayName: users.displayName, username: users.username }).from(users).where(eq(users.id, userId)).limit(1);
  return u?.displayName || u?.username || "The other person";
}

/** What the apps need to draw the report button, the banner and the form for this person. */
export async function problemReportState(requestId: number, userId: number) {
  const ctx = await loadContext(db, requestId, userId);
  if (!ctx || !ctx.role) return null;
  await closeStaleDisputes(db, requestId, ctx.request.status);
  const type = ctx.type;
  const base = { requestType: ctx.request.requestType, status: ctx.request.status };
  if (!type) return { ...base, supported: false, canReport: false, stage: null, noun: null, reasons: [], dispute: null, conditionPhotos: null };

  const [open] = await db.select().from(disputes).where(and(eq(disputes.transactionId, requestId), eq(disputes.status, "open"))).limit(1);
  const stage: ReportStage | null = open ? (open.stage as ReportStage) : reportableStage(type, ctx.request.status);
  const flagOk = stage === "return" || handoffReportProblemEnabled();
  let dispute: Record<string, unknown> | null = null;
  if (open) {
    const statements = await db.select({ userId: disputeStatements.userId }).from(disputeStatements).where(eq(disputeStatements.disputeId, open.id));
    const responded = statements.some((s) => s.userId === userId);
    dispute = {
      id: open.id, stage: open.stage, status: open.status, openedAt: open.createdAt, openedByMe: open.openedBy === userId,
      responded, canRespond: !responded, otherResponded: statements.some((s) => s.userId !== userId),
    };
  }
  const conditionOk = type !== "swap" && ["ACCEPTED", "DEPOSIT_CONFIRMED", "IN_PROGRESS"].includes(ctx.request.status);
  return {
    ...base, supported: true, canReport: !open && !!stage && flagOk, stage, noun: reportNoun(type),
    reasons: stage ? reasonsFor(type, stage) : [], dispute,
    conditionPhotos: type === "swap" ? null : { canAdd: conditionOk, max: CONDITION_PHOTOS_MAX },
  };
}

type SubmitResult = { status: number; body: Record<string, unknown> };

/** Opens the dispute (first report for the request and stage) or adds this person's statement to the open one. */
export async function submitProblemReport(requestId: number, userId: number, body: unknown, guardWindow?: () => Promise<boolean>): Promise<SubmitResult> {
  const pre = await loadContext(db, requestId, userId);
  if (!pre) return { status: 404, body: { error: "Request not found" } };
  if (!pre.role) return { status: 403, body: { error: "Unauthorized" } };
  if (!pre.type) return { status: 400, body: { error: "Problems with a gift are reported with Report user.", code: "GIFT_NOT_SUPPORTED" } };
  if (PRE_HANDOFF_STATUSES.includes(pre.request.status) && guardWindow && (await guardWindow())) return { status: 410, body: {} };

  const type = pre.type;
  const outcome = await db.transaction(async (tx): Promise<SubmitResult & { notify?: () => Promise<void> }> => {
    await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${requestId} FOR UPDATE`);
    const ctx = await loadContext(tx, requestId, userId);
    if (!ctx || !ctx.role || !ctx.type) return { status: 404, body: { error: "Request not found" } };
    await closeStaleDisputes(tx, requestId, ctx.request.status);
    const [open] = await tx.select().from(disputes).where(and(eq(disputes.transactionId, requestId), eq(disputes.status, "open"))).limit(1);

    const joining = !!open;
    const stage = open ? (open.stage as ReportStage) : reportableStage(type, ctx.request.status);
    if (!stage) return { status: 409, body: { error: "A problem can't be reported at this point.", code: "NOT_REPORTABLE" } };
    if (!joining && stage !== "return" && !handoffReportProblemEnabled()) return { status: 404, body: { error: "Reporting a problem is not available", code: "HANDOFF_REPORT_DISABLED" } };

    const parsed = validateReportInput(type, stage, body);
    if (!parsed.ok) return { status: 400, body: { error: parsed.error, code: parsed.code } };
    const { reason, details, photoTokens } = parsed.value;

    if (open) {
      const [mine] = await tx.select({ id: disputeStatements.id }).from(disputeStatements).where(and(eq(disputeStatements.disputeId, open.id), eq(disputeStatements.userId, userId))).limit(1);
      if (mine) return { status: 409, body: { error: "Your response was already submitted.", code: "ALREADY_RESPONDED" } };
    }

    // The photos: this person's own uploads for problem reports, each used once.
    const urls: string[] = [];
    if (photoTokens.length) {
      const rows = await tx.select({ token: evidenceUploads.token, userId: evidenceUploads.userId, purpose: evidenceUploads.purpose })
        .from(evidenceUploads).where(inArray(evidenceUploads.token, photoTokens));
      const byToken = new Map(rows.map((r) => [r.token, r]));
      for (const token of photoTokens) {
        const row = byToken.get(token);
        if (!row || row.userId !== userId || row.purpose !== "problem_report") return { status: 400, body: { error: "One of the photos is not one you uploaded for this report.", code: "INVALID_PHOTOS" } };
        urls.push(privateFileUrl(token));
      }
      const used = await tx.select({ id: disputePhotos.id }).from(disputePhotos).where(inArray(disputePhotos.url, urls)).limit(1);
      if (used.length) return { status: 400, body: { error: "One of the photos was already used.", code: "INVALID_PHOTOS" } };
    }

    const now = new Date();
    const ownerId = ctx.item.ownerId!;
    const requesterId = ctx.request.requesterId!;
    const isOwner = ctx.role === "owner";
    let disputeId: number;
    if (open) {
      disputeId = open.id;
    } else {
      // The pause. Guarded by the status read under the row lock, and by the deposit fence the other money flows use.
      const bridge = stage === "return"
        ? { status: "DISPUTED", returnDisputeTriggered: true, returnDisputeReason: `${reasonLabel(reason)}: ${details}`.slice(0, 1000) }
        : {
            status: "HANDOFF_DISPUTED", handoffDisputeTriggered: true, handoffDisputeAt: now, handoffProofDeadline: new Date(now.getTime() + 24 * 3_600_000),
            ...(isOwner ? { ownerDeniedHandoff: true, handoffProofOwner: `${reasonLabel(reason)}: ${details}` } : { borrowerDeniedHandoff: true, handoffProofBorrower: `${reasonLabel(reason)}: ${details}` }),
          };
      const [paused] = await tx.update(itemRequests).set(bridge as any)
        .where(and(eq(itemRequests.id, requestId), eq(itemRequests.status, ctx.request.status), sql`${itemRequests.depositOperationToken} IS NULL`))
        .returning({ id: itemRequests.id });
      if (!paused) return { status: 409, body: { error: "This request changed before your report could be recorded. Please refresh and try again.", code: "CHANGED" } };
      const [created] = await tx.insert(disputes).values({ transactionId: requestId, transactionType: type, stage, openedBy: userId, status: "open" }).returning({ id: disputes.id });
      disputeId = created.id;
    }

    const [statement] = await tx.insert(disputeStatements).values({ disputeId, userId, reason, details }).returning({ id: disputeStatements.id });
    if (urls.length) await tx.insert(disputePhotos).values(urls.map((url) => ({ statementId: statement.id, url })));

    if (joining) {
      // A statement from the other person also fills the old proof / return-reason fields the admin queues read.
      const fill = stage === "return"
        ? (isOwner ? { returnDisputeReason: `${reasonLabel(reason)}: ${details}`.slice(0, 1000) } : {})
        : (isOwner ? { handoffProofOwner: `${reasonLabel(reason)}: ${details}` } : { handoffProofBorrower: `${reasonLabel(reason)}: ${details}` });
      if (Object.keys(fill).length) await tx.update(itemRequests).set(fill as any).where(eq(itemRequests.id, requestId));
    }

    const noun = reportNoun(type);
    const name = shortName(ctx.item.name);
    const otherId = isOwner ? requesterId : ownerId;
    await tx.insert(messages).values({
      content: joining
        ? `The other side was added to the reported problem. ${statementsComplete(await countStatements(tx, disputeId)) ? "Both sides are in; an admin will review." : "We're reviewing."}`
        : `⚠️ A problem was reported. This ${noun} is paused until both sides are reviewed.`,
      senderId: ownerId, receiverId: requesterId, messageType: "system", requestId,
    });
    await tx.insert(notifications).values(joining
      ? [{ userId: otherId, type: "handoff_dispute", title: "Other side added", message: `The other person added their side of the problem reported on "${name}".`, itemId: ctx.item.id, requestId }]
      : [ownerId, requesterId].map((id) => ({
          userId: id, type: "handoff_dispute", title: "Problem reported",
          message: id === userId ? `Your report on "${name}" was submitted. It's under review.` : `A problem was reported on "${name}". Open the chat to add your side.`,
          itemId: ctx.item.id, requestId,
        })));
    return { status: 200, body: { success: true, disputeTriggered: !joining, joined: joining, disputeId, stage } };
  });
  return { status: outcome.status, body: outcome.body };
}

const statementsComplete = (n: number) => n >= 2;
async function countStatements(tx: Executor, disputeId: number) {
  const rows = await tx.select({ id: disputeStatements.id }).from(disputeStatements).where(eq(disputeStatements.disputeId, disputeId));
  return rows.length;
}

/** Everything an admin needs on one request: each dispute with both statements and photos, and the pickup condition photos. */
export async function problemReportsForAdmin(requestId: number) {
  const rows = await db.select().from(disputes).where(eq(disputes.transactionId, requestId)).orderBy(asc(disputes.createdAt));
  const out = [];
  for (const d of rows) {
    const statements = await db.select().from(disputeStatements).where(eq(disputeStatements.disputeId, d.id)).orderBy(asc(disputeStatements.createdAt));
    const photos = statements.length ? await db.select().from(disputePhotos).where(inArray(disputePhotos.statementId, statements.map((s) => s.id))) : [];
    const names = new Map<number, string>();
    for (const id of new Set([d.openedBy, ...statements.map((s) => s.userId)])) names.set(id, await nameOf(id));
    out.push({
      id: d.id, stage: d.stage, transactionType: d.transactionType, status: d.status, openedBy: names.get(d.openedBy), openedAt: d.createdAt,
      statements: statements.map((s) => ({ userId: s.userId, by: names.get(s.userId), reason: reasonLabel(s.reason), details: s.details, at: s.createdAt, photos: photos.filter((p) => p.statementId === s.id).map((p) => p.url) })),
    });
  }
  const before = await db.select().from(transactionConditionPhotos).where(eq(transactionConditionPhotos.transactionId, requestId)).orderBy(asc(transactionConditionPhotos.createdAt));
  const beforeOut = [];
  for (const p of before) beforeOut.push({ id: p.id, by: await nameOf(p.userId), url: p.url, at: p.createdAt });
  return { disputes: out, conditionPhotos: beforeOut };
}

export interface ProblemReportRouteDeps {
  csrfProtection: RequestHandler;
  upload: { single(field: string): RequestHandler };
  requireAdmin: RequestHandler;
  /** Responds 410 and returns true when the handoff window of the request has closed. */
  rejectIfHandoffWindowClosed: (requestId: number, res: Response, userId: number) => Promise<boolean>;
}

const UPLOADS_PER_HOUR = 40;

export function addProblemReportRoutes(app: Express, deps: ProblemReportRouteDeps) {
  const { csrfProtection, upload, requireAdmin, rejectIfHandoffWindowClosed } = deps;
  const userOf = (req: Request) => (req.user as { id: number }).id;
  const idOf = (req: Request) => parseInt(String(req.params.requestId), 10);

  async function recentUploads(userId: number, purpose: string) {
    const r = await db.execute(sql`SELECT count(*)::int AS n FROM evidence_uploads WHERE user_id = ${userId} AND purpose = ${purpose} AND created_at > now() - interval '1 hour'`);
    return Number((r.rows[0] as { n?: number } | undefined)?.n ?? 0);
  }

  app.get("/api/requests/:requestId/problem-report", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = idOf(req);
      if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid request" });
      const state = await problemReportState(requestId, userOf(req));
      if (!state) return res.status(404).json({ error: "Request not found" });
      return res.json(state);
    } catch (error) {
      console.error("Error loading the problem-report state:", error);
      return res.status(500).json({ error: "Failed to load" });
    }
  });

  // One photo for a report. Private: readable by the uploader, the request's two people and admins (private-files.ts).
  app.post("/api/requests/:requestId/problem-report/photos", csrfProtection, upload.single("photo"), async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = idOf(req);
      if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid request" });
      if (!req.file) return res.status(400).json({ error: "No photo provided" });
      const ctx = await loadContext(db, requestId, userOf(req));
      if (!ctx) return res.status(404).json({ error: "Request not found" });
      if (!ctx.role) return res.status(403).json({ error: "Unauthorized" });
      if (!ctx.type) return res.status(400).json({ error: "Problems with a gift are reported with Report user.", code: "GIFT_NOT_SUPPORTED" });
      if (await recentUploads(userOf(req), "problem_report") >= UPLOADS_PER_HOUR) return res.status(429).json({ error: "Too many photos. Try again later." });
      const url = await savePrivateUpload(userOf(req), req.file, "problem_report");
      return res.json({ id: privateTokenOf(url), url });
    } catch (error) {
      console.error("Problem report photo upload error:", error);
      return res.status(500).json({ error: "Failed to upload photo" });
    }
  });

  app.post("/api/requests/:requestId/problem-report", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = idOf(req);
      if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid request" });
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (typeof body.details === "string" && rejectDisallowedText(res, { details: body.details })) return;
      const result = await submitProblemReport(requestId, userOf(req), body, () => rejectIfHandoffWindowClosed(requestId, res, userOf(req)));
      if (res.headersSent) return;
      return res.status(result.status).json(result.body);
    } catch (error) {
      console.error("Error submitting a problem report:", error);
      return res.status(500).json({ error: "Failed to submit the report" });
    }
  });

  // ── Pickup condition photos (borrow and rent): the optional "before" record, up to 5 per person ──
  const conditionOpen = (type: ReportTransactionType | null, status: string) => !!type && type !== "swap" && ["ACCEPTED", "DEPOSIT_CONFIRMED", "IN_PROGRESS"].includes(status);

  app.get("/api/requests/:requestId/condition-photos", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = idOf(req);
      if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid request" });
      const ctx = await loadContext(db, requestId, userOf(req));
      if (!ctx) return res.status(404).json({ error: "Request not found" });
      if (!ctx.role) return res.status(403).json({ error: "Unauthorized" });
      const rows = await db.select().from(transactionConditionPhotos).where(eq(transactionConditionPhotos.transactionId, requestId)).orderBy(asc(transactionConditionPhotos.createdAt));
      return res.json({
        canAdd: conditionOpen(ctx.type, ctx.request.status), max: CONDITION_PHOTOS_MAX,
        photos: rows.map((p) => ({ id: p.id, url: p.url, mine: p.userId === userOf(req), at: p.createdAt })),
      });
    } catch (error) {
      console.error("Error loading condition photos:", error);
      return res.status(500).json({ error: "Failed to load the photos" });
    }
  });

  app.post("/api/requests/:requestId/condition-photos", csrfProtection, upload.single("photo"), async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = idOf(req);
      if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid request" });
      if (!req.file) return res.status(400).json({ error: "No photo provided" });
      const userId = userOf(req);
      const ctx = await loadContext(db, requestId, userId);
      if (!ctx) return res.status(404).json({ error: "Request not found" });
      if (!ctx.role) return res.status(403).json({ error: "Unauthorized" });
      if (!conditionOpen(ctx.type, ctx.request.status)) return res.status(409).json({ error: "Condition photos can be added at pickup of a borrow or rental.", code: "NOT_AVAILABLE" });
      if (await recentUploads(userId, "condition_photo") >= UPLOADS_PER_HOUR) return res.status(429).json({ error: "Too many photos. Try again later." });
      const url = await savePrivateUpload(userId, req.file, "condition_photo");
      // The cap is checked under the request-row lock so two uploads at once cannot pass 5.
      const saved = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${requestId} FOR UPDATE`);
        const mine = await tx.select({ id: transactionConditionPhotos.id }).from(transactionConditionPhotos)
          .where(and(eq(transactionConditionPhotos.transactionId, requestId), eq(transactionConditionPhotos.userId, userId)));
        if (mine.length >= CONDITION_PHOTOS_MAX) return null;
        const [row] = await tx.insert(transactionConditionPhotos).values({ transactionId: requestId, userId, url }).returning();
        return row;
      });
      if (!saved) return res.status(409).json({ error: `You can add up to ${CONDITION_PHOTOS_MAX} photos.`, code: "TOO_MANY_PHOTOS" });
      return res.json({ id: saved.id, url: saved.url, mine: true, at: saved.createdAt });
    } catch (error) {
      console.error("Condition photo upload error:", error);
      return res.status(500).json({ error: "Failed to upload photo" });
    }
  });

  app.delete("/api/requests/:requestId/condition-photos/:photoId", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = idOf(req);
      const photoId = parseInt(String(req.params.photoId), 10);
      if (!Number.isInteger(requestId) || !Number.isInteger(photoId)) return res.status(400).json({ error: "Invalid request" });
      const ctx = await loadContext(db, requestId, userOf(req));
      if (!ctx) return res.status(404).json({ error: "Request not found" });
      if (!ctx.role) return res.status(403).json({ error: "Unauthorized" });
      if (!conditionOpen(ctx.type, ctx.request.status)) return res.status(409).json({ error: "These photos can no longer be changed.", code: "NOT_AVAILABLE" });
      const removed = await db.delete(transactionConditionPhotos)
        .where(and(eq(transactionConditionPhotos.id, photoId), eq(transactionConditionPhotos.transactionId, requestId), eq(transactionConditionPhotos.userId, userOf(req))))
        .returning({ id: transactionConditionPhotos.id });
      if (!removed.length) return res.status(404).json({ error: "Photo not found" });
      return res.json({ success: true });
    } catch (error) {
      console.error("Condition photo delete error:", error);
      return res.status(500).json({ error: "Failed to remove the photo" });
    }
  });

  app.get("/api/admin/requests/:requestId/problem-reports", requireAdmin, async (req, res) => {
    try {
      const requestId = idOf(req);
      if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid request" });
      return res.json(await problemReportsForAdmin(requestId));
    } catch (error) {
      console.error("Error loading problem reports:", error);
      return res.status(500).json({ error: "Failed to load" });
    }
  });
}
