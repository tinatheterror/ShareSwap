import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  itemRequests,
  items,
  messages,
  notifications,
  pool,
  reputationActivities,
  users,
} from "@workspace/db";
import { hashPassword } from "./auth.js";
import { registerRoutes } from "./routes/routes.js";
import { ensureCancellationRecord, ensureJobSwitchesTable, ensureScheduledJobRunsTable } from "./startup-migrations.js";
import { depositSettlementOperations, requestLifecycleEvents, securityClaims, shareCoinsTransactions } from "@workspace/db";
import { fakeStripe, noStripeCalls } from "./test-fixtures/fake-stripe.js";

const CLOCK = new Date("2026-10-03T19:00:00.000Z"); // Oct 3, noon in Vancouver
const UNIQUE = `return-requested-overdue-${Date.now()}`;
const PASSWORD = "ReturnRequested!42";
const requestIds: number[] = [];
const itemIds: number[] = [];
const userIds: number[] = [];

const stripe = fakeStripe({ refundAmounts: { pi_platform_fee: 350 } });
let baseUrl: string;
let closeServer: () => Promise<void>;
let owner: TestClient;
let borrower: TestClient;
let ownerId: number;
let borrowerId: number;

class TestClient {
  private cookies = new Map<string, string>();
  private csrfToken = "";

  async request(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("content-type", "application/json");
    headers.set("x-forwarded-proto", "https");
    if (this.cookies.size) headers.set("cookie", [...this.cookies.entries()].map(([n, v]) => `${n}=${v}`).join("; "));
    if (this.csrfToken && init.method && init.method !== "GET") headers.set("x-csrf-token", this.csrfToken);
    const response = await fetch(`${baseUrl}${path}`, { ...init, headers });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";", 1);
      const separator = pair.indexOf("=");
      this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    return response;
  }
  post(path: string, body: unknown = {}) {
    return this.request(path, { method: "POST", body: JSON.stringify(body) });
  }
  patch(path: string, body: unknown = {}) {
    return this.request(path, { method: "PATCH", body: JSON.stringify(body) });
  }
  get(path: string) {
    return this.request(path);
  }
  async login(username: string) {
    const response = await this.request("/api/login", { method: "POST", body: JSON.stringify({ username, password: PASSWORD }) });
    assert.equal(response.status, 200);
    const csrf = await this.request("/api/csrf-token");
    this.csrfToken = ((await csrf.json()) as { csrfToken: string }).csrfToken;
  }
}

async function newRequest(overrides: Partial<typeof itemRequests.$inferInsert> = {}, itemOverrides: Partial<typeof items.$inferInsert> = {}) {
  const [item] = await db
    .insert(items)
    .values({
      ownerId,
      name: `${UNIQUE}-item-${itemIds.length}`,
      description: "Return damage test item",
      conditionRating: 4,
      photos: [],
      isLendable: true,
      isRentable: true,
      isSwappable: true,
      isGift: true,
      isAvailable: false,
      replacementValue: 100,
      securityDeposit: "10.00",
      lendingDuration: 7,
      shareCoinsReward: "0",
      shareCoinPrice: "7.00",
      ...itemOverrides,
    })
    .returning({ id: items.id, name: items.name });
  itemIds.push(item.id);
  const [request] = await db
    .insert(itemRequests)
    .values({
      itemId: item.id,
      requesterId: borrowerId,
      requestType: "BORROW",
      status: "PENDING",
      startDate: new Date("2026-10-05T00:00:00.000Z"),
      endDate: new Date("2026-10-08T00:00:00.000Z"),
      depositMethod: "in_app",
      ...overrides,
    })
    .returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return { id: request.id, itemId: item.id, itemName: item.name };
}

const hold = (overrides: Partial<typeof itemRequests.$inferInsert> = {}): Partial<typeof itemRequests.$inferInsert> => ({
  status: "DEPOSIT_CONFIRMED",
  depositPaymentIntentId: "pi_deposit_hold",
  depositStatus: "authorized",
  depositMode: "authorization",
  trustDepositAmount: "42.00",
  ...overrides,
});

const load = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];
const score = async (id: number) => (await db.select({ s: users.trustScore }).from(users).where(eq(users.id, id)))[0].s;
const acts = (userId: number, requestId?: number) =>
  db.select().from(reputationActivities).where(requestId ? and(eq(reputationActivities.userId, userId), eq(reputationActivities.requestId, requestId)) : eq(reputationActivities.userId, userId));

before(async () => {
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  await ensureCancellationRecord();
  const password = await hashPassword(PASSWORD);
  const created = await db
    .insert(users)
    .values(
      ["owner", "borrower"].map((role) => ({
        username: `${UNIQUE}-${role}`,
        password,
        emailVerified: true,
        trustScore: 80,
        reputationLevel: "Neighbour",
        shareCoins: "50.00",
      })),
    )
    .returning({ id: users.id, username: users.username });
  userIds.push(...created.map((u) => u.id));
  [ownerId, borrowerId] = [created[0].id, created[1].id];

  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  const server = registerRoutes(app, { startBackgroundJobs: false, now: () => CLOCK, stripe: stripe.client });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));

  owner = new TestClient();
  borrower = new TestClient();
  await owner.login(created[0].username);
  await borrower.login(created[1].username);
});

after(async () => {
  try {
    if (requestIds.length) {
      await db.delete(reputationActivities).where(inArray(reputationActivities.requestId, requestIds));
      await db.delete(depositSettlementOperations).where(inArray(depositSettlementOperations.requestId, requestIds));
      await db.delete(securityClaims).where(inArray(securityClaims.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (userIds.length) {
      await db.delete(reputationActivities).where(inArray(reputationActivities.userId, userIds));
      await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, userIds));
      await db.delete(notifications).where(inArray(notifications.userId, userIds));
    }
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    if (userIds.length) {
      // A confirmed return awards coins, achievements and so on; clear every row that still points at the test users.
      const refs = await pool.query<{ table_name: string; column_name: string }>(`
        SELECT kcu.table_name, kcu.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
        JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
        WHERE tc.constraint_type = 'FOREIGN KEY' AND ccu.table_name = 'users' AND tc.table_schema = 'public'`);
      for (let pass = 0; pass < 3; pass += 1) {
        for (const { table_name, column_name } of refs.rows) {
          await pool.query(`DELETE FROM "${table_name}" WHERE "${column_name}" = ANY($1::int[])`, [userIds]).catch(() => undefined);
        }
      }
      await db.delete(users).where(inArray(users.id, userIds));
    }
  } finally {
    if (closeServer) await closeServer();
    await pool.end();
  }
});


const claimsFor = (requestId: number) => db.select().from(securityClaims).where(eq(securityClaims.requestId, requestId));

// Once the borrower marks an overdue item returned, the request waits on the owner: no overdue stage, no overdue
// reminders, and no non-return claim. If the owner says it never arrived, the stage the deadline implies is restored
// and the claim is available again.

const overdueBorrow = (overrides: Partial<typeof itemRequests.$inferInsert> = {}) =>
  newRequest(hold({ status: "IN_PROGRESS", overdueStage: "OVERDUE", endDate: new Date("2026-09-20T00:00:00.000Z"), ...overrides }));
const nonReturnClaim = (id: number) =>
  owner.post(`/api/requests/${id}/claims`, { requestedAmount: 20, reason: "Never returned", claimType: "non_return", evidence: ["https://example.test/photo.jpg"] });
const lifecycleOf = async (id: number) => ((await (await owner.get(`/api/requests/${id}/lifecycle`)).json()) as { lifecycle: { stage: string; actions: string[] } }).lifecycle;

test("overdue and not yet marked returned: the owner can open a non-return claim", async () => {
  const { id } = await overdueBorrow();
  const lifecycle = await lifecycleOf(id);
  assert.equal(lifecycle.stage, "OVERDUE");
  assert.ok(lifecycle.actions.includes("open_claim"));
  assert.ok(lifecycle.actions.includes("arrange_return"));
  const response = await nonReturnClaim(id);
  assert.equal(response.status, 201, await response.clone().text());
  assert.equal((await claimsFor(id)).length, 1);
});

test("marking it returned clears the overdue stage and leaves the owner only Confirm return; a non-return claim is refused", async () => {
  const { id } = await overdueBorrow();
  const marked = await borrower.post(`/api/requests/${id}/return`);
  assert.equal(marked.status, 200, await marked.clone().text());
  const row = await load(id);
  assert.equal(row.status, "RETURN_REQUESTED");
  assert.equal(row.overdueStage, "ACTIVE");
  const lifecycle = await lifecycleOf(id);
  assert.equal(lifecycle.stage, "ACTIVE");
  assert.deepEqual(lifecycle.actions, ["confirm_return"]);
  const refused = await nonReturnClaim(id);
  assert.equal(refused.status, 409);
  assert.equal((await claimsFor(id)).length, 0);
});

test("an old row still holding an overdue stage is reported as no stage while the return is requested", async () => {
  const { id } = await overdueBorrow({ status: "RETURN_REQUESTED", returnRequestedAt: new Date("2026-10-01T00:00:00.000Z") });
  assert.equal((await load(id)).overdueStage, "OVERDUE");
  const lifecycle = await lifecycleOf(id);
  assert.equal(lifecycle.stage, "ACTIVE");
  assert.deepEqual(lifecycle.actions, ["confirm_return"]);
});

test("the overdue sweep leaves a requested return alone: no stage change and no overdue reminders", async () => {
  const { id } = await newRequest(hold({ status: "RETURN_REQUESTED", overdueStage: "ACTIVE", returnRequestedAt: new Date("2026-10-01T00:00:00.000Z"), endDate: new Date("2026-09-20T00:00:00.000Z") }));
  const { id: inProgress } = await overdueBorrow({ overdueStage: "ACTIVE" });
  const response = await borrower.post("/api/notifications/check-return-reminders");
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await load(id)).overdueStage, "ACTIVE");
  const reminders = (await db.select().from(notifications).where(eq(notifications.requestId, id))).filter((n) => /^return_(stage|reminder)/.test(n.type));
  assert.equal(reminders.length, 0, "no overdue reminders for a return waiting on the owner");
  // The same sweep still advances an item the borrower has not returned.
  assert.notEqual((await load(inProgress)).overdueStage, "ACTIVE");
});

test("Not received sends it back to in progress, restores the overdue stage, and the non-return claim works again", async () => {
  const { id } = await overdueBorrow();
  assert.equal((await borrower.post(`/api/requests/${id}/return`)).status, 200);
  assert.equal((await nonReturnClaim(id)).status, 409);

  const back = await owner.post(`/api/requests/${id}/return-not-received`);
  assert.equal(back.status, 200, await back.clone().text());
  const row = await load(id);
  assert.equal(row.status, "IN_PROGRESS");
  // Due Sep 20 (end of day in Vancouver), now Oct 3 noon: about 12 and a half days late.
  assert.equal(row.overdueStage, "SERIOUSLY_OVERDUE");
  const lifecycle = await lifecycleOf(id);
  assert.equal(lifecycle.stage, "SERIOUSLY_OVERDUE");
  assert.ok(lifecycle.actions.includes("open_claim"));

  const claim = await nonReturnClaim(id);
  assert.equal(claim.status, 201, await claim.clone().text());
  assert.equal((await claimsFor(id)).length, 1);
});

test("Not received on an item that is not late restores no overdue stage", async () => {
  const { id } = await overdueBorrow({ overdueStage: "ACTIVE", endDate: new Date("2026-10-20T00:00:00.000Z") });
  assert.equal((await borrower.post(`/api/requests/${id}/return`)).status, 200);
  assert.equal((await owner.post(`/api/requests/${id}/return-not-received`)).status, 200);
  assert.equal((await load(id)).overdueStage, "ACTIVE");
});
