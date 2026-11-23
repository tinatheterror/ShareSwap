import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { desc, eq, inArray } from "drizzle-orm";
import { db, disputePhotos, disputeStatements, disputes, evidenceUploads, itemRequests, items, messages, notifications, pool, requestLifecycleEvents, users } from "@workspace/db";
import app from "./app.js";
import { hashPassword } from "./auth.js";
import { registerRoutes } from "./routes/routes.js";
import { ensureJobSwitchesTable, ensureProblemReportTables, ensureScheduledJobRunsTable } from "./startup-migrations.js";

// The report-a-problem flow (problem-reports.ts): reasons per type and stage, one open dispute per request and stage, one statement
// per person, gifts excluded, private photos, and the pause by status.

const UNIQUE = `problem-reports-${Date.now()}`;
const PASSWORD = "ReportProblem!42";
const HOUR = 3_600_000;
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
let ownerId: number;
let requesterId: number;
let baseUrl: string;
let closeServer: () => Promise<void>;

class Client {
  private cookies = new Map<string, string>();
  private csrfToken = "";
  private async send(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("x-forwarded-proto", "https");
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await fetch(`${baseUrl}${path}`, { ...init, headers, redirect: "manual" });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";", 1);
      const i = pair.indexOf("=");
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return response;
  }
  get(path: string) {
    return this.send(path);
  }
  post(path: string, body: unknown = {}) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    return this.send(path, { method: "POST", headers, body: JSON.stringify(body) });
  }
  async signIn(username: string) {
    assert.equal((await this.post("/api/login", { username, password: PASSWORD })).status, 200);
    this.csrfToken = ((await (await this.send("/api/csrf-token")).json()) as { csrfToken: string }).csrfToken;
    return this;
  }
}
let owner: Client;
let requester: Client;
let stranger: Client;

async function seed(fields: Partial<typeof itemRequests.$inferInsert> = {}) {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-${itemIds.length}`, description: "x", conditionRating: 4, photos: [],
    isAvailable: true, replacementValue: 100, shareCoinsReward: "0", shareCoinPrice: "0",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId, requestType: "SWAP", status: "ACCEPTED", acceptedAt: new Date(),
    ownerConfirmedHandoff: false, borrowerConfirmedHandoff: false,
    ...fields,
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return request.id;
}
const load = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];
const deps = { onSwapAutoConfirmed: async () => {}, onGiftAutoConfirmed: async () => {} };

async function withEnv<T>(vars: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  try {
    return await run();
  } finally {
    for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  }
}

before(async () => {
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  await ensureProblemReportTables();
  const password = await hashPassword(PASSWORD);
  const [o, r, s] = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, displayName: "Olive Owner", password, emailVerified: true },
    { username: `${UNIQUE}-requester`, displayName: "Remy Requester", password, emailVerified: true },
    { username: `${UNIQUE}-stranger`, displayName: "Sam Stranger", password, emailVerified: true },
  ]).returning({ id: users.id });
  ownerId = o.id;
  requesterId = r.id;
  userIds.push(o.id, r.id, s.id);
  const server = registerRoutes(app, { startBackgroundJobs: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  owner = await new Client().signIn(`${UNIQUE}-owner`);
  requester = await new Client().signIn(`${UNIQUE}-requester`);
  stranger = await new Client().signIn(`${UNIQUE}-stranger`);
});

after(async () => {
  try {
    if (requestIds.length) {
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(disputes).where(inArray(disputes.transactionId, requestIds));
      await pool.query("DELETE FROM reputation_activities WHERE request_id = ANY($1)", [requestIds]);
    }
    if (userIds.length) {
      await pool.query("DELETE FROM evidence_uploads WHERE user_id = ANY($1)", [userIds]);
      await pool.query("DELETE FROM user_achievements WHERE user_id = ANY($1)", [userIds]);
      await db.delete(notifications).where(inArray(notifications.userId, userIds));
    }
    if (requestIds.length) await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await closeServer();
    await pool.end();
  }
});

const failsWith = (query: PromiseLike<unknown>, name: string) =>
  assert.rejects(Promise.resolve(query), (error: any) => String(error?.cause?.message ?? error?.message).includes(name));
const DETAILS = "The item never arrived at the meeting spot.";
const keys = (state: any) => state.reasons.map((r: any) => r.key);
const stateOf = async (client: Client, id: number) => (await (await client.get(`/api/requests/${id}/problem-report`)).json()) as any;
const disputeRows = (id: number) => db.select().from(disputes).where(eq(disputes.transactionId, id));
async function upload(userId: number, purpose = "problem_report") {
  const token = randomBytes(16).toString("hex");
  await db.insert(evidenceUploads).values({ token, storageKey: `test/${token}`, contentType: "image/jpeg", userId, purpose });
  return token;
}

test("looking at the form creates nothing: only a confirmed submit opens a dispute", async () => {
  const id = await seed({ requestType: "SWAP", status: "ACCEPTED" });
  const state = await stateOf(owner, id);
  assert.equal(state.canReport, true);
  assert.equal(state.stage, "handoff");
  assert.equal(state.noun, "swap");
  assert.deepEqual(keys(state), ["no_show", "not_as_described", "damaged", "wrong_item", "other"]);
  assert.equal((await disputeRows(id)).length, 0);
  assert.equal((await load(id)).status, "ACCEPTED");
});

test("reasons depend on the type and stage", async () => {
  const borrowPickup = await stateOf(owner, await seed({ requestType: "BORROW", status: "DEPOSIT_CONFIRMED" }));
  assert.equal(borrowPickup.stage, "pickup");
  assert.equal(borrowPickup.noun, "loan");
  assert.deepEqual(keys(borrowPickup), ["no_show", "not_as_described", "damaged", "wrong_item", "other"]);
  const borrowReturn = await stateOf(owner, await seed({ requestType: "BORROW", status: "RETURN_REQUESTED" }));
  assert.equal(borrowReturn.stage, "return");
  assert.deepEqual(keys(borrowReturn), ["not_returned", "returned_late", "returned_damaged", "wrong_item_returned", "other"]);
  const rentPickup = await stateOf(requester, await seed({ requestType: "RENT", status: "ACCEPTED" }));
  assert.deepEqual(keys(rentPickup), ["no_show", "not_as_described", "damaged", "wrong_item", "payment_issue", "other"]);
  assert.equal(rentPickup.noun, "rental");
  const rentReturn = await stateOf(requester, await seed({ requestType: "RENT", status: "IN_PROGRESS" }));
  assert.deepEqual(keys(rentReturn), ["not_returned", "returned_late", "returned_damaged", "wrong_item_returned", "deposit_dispute", "payment_issue", "other"]);
  assert.equal(rentReturn.reasons.find((r: any) => r.key === "damaged" || r.key === "returned_damaged").photosHelp, true);
});

test("a swap report needs a reason from its list and details of at least 10 characters; nothing is recorded when it is refused", async () => {
  const id = await seed({ requestType: "SWAP", status: "ACCEPTED" });
  const wrongReason = await owner.post(`/api/requests/${id}/problem-report`, { reason: "not_returned", details: DETAILS });
  assert.equal(wrongReason.status, 400);
  const noReason = await owner.post(`/api/requests/${id}/problem-report`, { details: DETAILS });
  assert.equal(noReason.status, 400);
  const short = await owner.post(`/api/requests/${id}/problem-report`, { reason: "no_show", details: "too short" });
  assert.equal(short.status, 400);
  assert.equal(((await short.json()) as any).code, "DETAILS_TOO_SHORT");
  assert.equal((await disputeRows(id)).length, 0);
  assert.equal((await load(id)).status, "ACCEPTED");
});

test("a rental return reason is refused at pickup and the other way round", async () => {
  const pickup = await seed({ requestType: "RENT", status: "ACCEPTED" });
  assert.equal((await owner.post(`/api/requests/${pickup}/problem-report`, { reason: "deposit_dispute", details: DETAILS })).status, 400);
  const ret = await seed({ requestType: "RENT", status: "IN_PROGRESS" });
  assert.equal((await owner.post(`/api/requests/${ret}/problem-report`, { reason: "no_show", details: DETAILS })).status, 400);
});

test("the first report opens the dispute and pauses the swap; the other person adds a statement; nobody can add a second", async () => {
  const id = await seed({ requestType: "SWAP", status: "DEPOSIT_CONFIRMED" });
  const first = await owner.post(`/api/requests/${id}/problem-report`, { reason: "no_show", details: DETAILS });
  assert.equal(first.status, 200);
  assert.equal(((await first.json()) as any).disputeTriggered, true);
  assert.equal((await load(id)).status, "HANDOFF_DISPUTED");
  const [dispute] = await disputeRows(id);
  assert.equal(dispute.stage, "handoff");
  assert.equal(dispute.transactionType, "swap");
  assert.equal(dispute.openedBy, ownerId);

  // Duplicate from the same person: refused. A second open dispute for the stage is impossible.
  const again = await owner.post(`/api/requests/${id}/problem-report`, { reason: "other", details: DETAILS });
  assert.equal(again.status, 409);
  assert.equal(((await again.json()) as any).code, "ALREADY_RESPONDED");
  assert.equal((await disputeRows(id)).length, 1);

  // The other person sees the banner state and adds their side to the same dispute.
  const theirs = await stateOf(requester, id);
  assert.equal(theirs.canReport, false);
  assert.equal(theirs.dispute.canRespond, true);
  assert.equal(theirs.dispute.openedByMe, false);
  const side = await requester.post(`/api/requests/${id}/problem-report`, { reason: "other", details: "I waited and the owner never came." });
  assert.equal(side.status, 200);
  assert.equal(((await side.json()) as any).joined, true);
  assert.equal((await disputeRows(id)).length, 1);
  const statements = await db.select().from(disputeStatements).where(eq(disputeStatements.disputeId, dispute.id));
  assert.deepEqual(statements.map((s) => s.userId).sort(), [ownerId, requesterId].sort());
  assert.equal((await requester.post(`/api/requests/${id}/problem-report`, { reason: "other", details: DETAILS })).status, 409);
  assert.equal((await stateOf(requester, id)).dispute.responded, true);
  // The old admin queue's proof fields carry both sides.
  const request = await load(id);
  assert.match(request.handoffProofOwner ?? "", /didn't show up/);
  assert.match(request.handoffProofBorrower ?? "", /never came/);
});

test("the database refuses a second open dispute for a request and stage, a statement twice, and a gift", async () => {
  const id = await seed({ requestType: "BORROW", status: "IN_PROGRESS" });
  await db.insert(disputes).values({ transactionId: id, transactionType: "borrow", stage: "return", openedBy: ownerId });
  await failsWith(db.insert(disputes).values({ transactionId: id, transactionType: "borrow", stage: "return", openedBy: requesterId }), "disputes_open_transaction_stage_uidx");
  // A resolved one does not block a new open one.
  await db.update(disputes).set({ status: "resolved" }).where(eq(disputes.transactionId, id));
  await db.insert(disputes).values({ transactionId: id, transactionType: "borrow", stage: "return", openedBy: requesterId });
  await failsWith(db.insert(disputes).values({ transactionId: id, transactionType: "gift", stage: "handoff", openedBy: ownerId }), "violates check constraint");
  await failsWith(db.insert(disputes).values({ transactionId: id, transactionType: "borrow", stage: "handoff", openedBy: ownerId }), "disputes_stage_check");
  const [d] = (await disputeRows(id)).filter((x) => x.status === "open");
  await db.insert(disputeStatements).values({ disputeId: d.id, userId: ownerId, reason: "other", details: DETAILS });
  await failsWith(db.insert(disputeStatements).values({ disputeId: d.id, userId: ownerId, reason: "other", details: DETAILS }), "dispute_statements_dispute_user_uidx");
  await failsWith(db.insert(disputeStatements).values({ disputeId: d.id, userId: requesterId, reason: "nonsense", details: DETAILS }), "dispute_statements_reason_check");
});

test("a rental return report pauses the rental (DISPUTED) and both people can report at pickup and at return", async () => {
  const id = await seed({ requestType: "RENT", status: "RETURN_REQUESTED" });
  const res = await requester.post(`/api/requests/${id}/problem-report`, { reason: "deposit_dispute", details: DETAILS });
  assert.equal(res.status, 200);
  assert.equal((await load(id)).status, "DISPUTED");
  assert.equal((await disputeRows(id))[0].stage, "return");
  // A pickup report on a different rental is its own dispute.
  const pickup = await seed({ requestType: "BORROW", status: "ACCEPTED" });
  assert.equal((await owner.post(`/api/requests/${pickup}/problem-report`, { reason: "damaged", details: DETAILS })).status, 200);
  assert.equal((await disputeRows(pickup))[0].stage, "pickup");
});

test("a dispute is closed once the request is decided, and a new report at a later stage is allowed", async () => {
  const id = await seed({ requestType: "BORROW", status: "ACCEPTED" });
  assert.equal((await owner.post(`/api/requests/${id}/problem-report`, { reason: "damaged", details: DETAILS })).status, 200);
  await db.update(itemRequests).set({ status: "IN_PROGRESS" }).where(eq(itemRequests.id, id));
  const state = await stateOf(owner, id);
  assert.equal(state.dispute, null);
  assert.equal(state.stage, "return");
  assert.equal((await disputeRows(id))[0].status, "resolved");
  assert.equal((await requester.post(`/api/requests/${id}/problem-report`, { reason: "returned_late", details: DETAILS })).status, 200);
  assert.equal((await disputeRows(id)).filter((d) => d.status === "open").length, 1);
});

test("a gift has no dispute flow, and only the two people can report", async () => {
  const gift = await seed({ requestType: "GIFT", status: "ACCEPTED" });
  const state = await stateOf(owner, gift);
  assert.equal(state.supported, false);
  assert.equal(state.canReport, false);
  const res = await owner.post(`/api/requests/${gift}/problem-report`, { reason: "no_show", details: DETAILS });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as any).code, "GIFT_NOT_SUPPORTED");
  assert.equal((await disputeRows(gift)).length, 0);
  assert.equal((await load(gift)).status, "ACCEPTED");
  const swap = await seed({ requestType: "SWAP", status: "ACCEPTED" });
  assert.equal((await stranger.post(`/api/requests/${swap}/problem-report`, { reason: "no_show", details: DETAILS })).status, 403);
  assert.equal((await stranger.get(`/api/requests/${swap}/problem-report`)).status, 404, "a stranger learns nothing");
  assert.equal((await disputeRows(swap)).length, 0);
});

test("a request that is not at a reportable point cannot be reported", async () => {
  for (const status of ["PENDING", "COMPLETED", "CANCELLED"]) {
    const id = await seed({ requestType: "BORROW", status });
    assert.equal((await owner.post(`/api/requests/${id}/problem-report`, { reason: "damaged", details: DETAILS })).status, 409, status);
  }
  const swapReturn = await seed({ requestType: "SWAP", status: "IN_PROGRESS" });
  assert.equal((await owner.post(`/api/requests/${swapReturn}/problem-report`, { reason: "damaged", details: DETAILS })).status, 409);
});

test("photos are stored per statement: only the person's own uploads for a report, at most 5, each used once", async () => {
  const id = await seed({ requestType: "BORROW", status: "ACCEPTED" });
  const others = await upload(requesterId);
  const wrongPurpose = await upload(ownerId, "condition_photo");
  for (const bad of [[others], [wrongPurpose], ["f".repeat(32)]]) {
    const res = await owner.post(`/api/requests/${id}/problem-report`, { reason: "damaged", details: DETAILS, photoIds: bad });
    assert.equal(res.status, 400);
  }
  const six = await Promise.all([1, 2, 3, 4, 5, 6].map(() => upload(ownerId)));
  assert.equal((await owner.post(`/api/requests/${id}/problem-report`, { reason: "damaged", details: DETAILS, photoIds: six })).status, 400);
  assert.equal((await disputeRows(id)).length, 0);
  assert.equal((await load(id)).status, "ACCEPTED");

  const five = six.slice(0, 5);
  const ok = await owner.post(`/api/requests/${id}/problem-report`, { reason: "damaged", details: DETAILS, photoIds: five });
  assert.equal(ok.status, 200);
  const [statement] = await db.select().from(disputeStatements).where(eq(disputeStatements.userId, ownerId)).orderBy(desc(disputeStatements.id)).limit(1);
  const photos = await db.select().from(disputePhotos).where(eq(disputePhotos.statementId, statement.id));
  assert.equal(photos.length, 5);
  assert.ok(photos.every((p) => p.url.startsWith("/api/private-files/")), "private urls, never public ones");
  // The same photo cannot be attached again by the other side's statement.
  const reuse = await requester.post(`/api/requests/${id}/problem-report`, { reason: "other", details: DETAILS, photoIds: [five[0]] });
  assert.equal(reuse.status, 400);
});
