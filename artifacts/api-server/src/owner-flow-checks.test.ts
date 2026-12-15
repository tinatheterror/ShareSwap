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
import { depositSettlementOperations, evidenceUploads, requestLifecycleEvents, securityClaims, shareCoinsTransactions } from "@workspace/db";
import { fakeStripe, noStripeCalls } from "./test-fixtures/fake-stripe.js";

const CLOCK = new Date("2026-10-03T19:00:00.000Z"); // Oct 3, noon in Vancouver
const UNIQUE = `owner-flow-checks-${Date.now()}`;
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

// ── An owner cannot request their own item ───────────────────────────────────

test("an owner who requests their own item is refused for every request type, and no request is created", async () => {
  const { itemId } = await newRequest({}, { isAvailable: true });
  const before = (await db.select().from(itemRequests).where(eq(itemRequests.itemId, itemId))).length;
  for (const requestType of ["GIFT", "RENT", "BORROW", "SWAP"]) {
    const response = await owner.post(`/api/items/${itemId}/request`, {
      requestType, startDate: "2026-10-05", endDate: "2026-10-08", message: "Mine", depositMethod: requestType === "BORROW" ? "in_app" : undefined,
    });
    assert.equal(response.status, 403, `${requestType}: ${await response.clone().text()}`);
  }
  const gift = await owner.post(`/api/items/${itemId}/request`, { requestType: "GIFT", message: "Mine" });
  assert.equal(((await gift.json()) as { error: string }).error, "You cannot request your own item");
  assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.itemId, itemId))).length, before);
});

// ── Not received works for a rental too ──────────────────────────────────────

test("Not received on a rental sends it back to in progress and tells the renter", async () => {
  const { id, itemName } = await newRequest(hold({ requestType: "RENT", status: "RETURN_REQUESTED", returnRequestedAt: new Date("2026-10-02T00:00:00.000Z"), endDate: new Date("2026-10-20T00:00:00.000Z") }));
  const response = await owner.post(`/api/requests/${id}/return-not-received`);
  assert.equal(response.status, 200, await response.clone().text());
  const row = await load(id);
  assert.equal(row.status, "IN_PROGRESS");
  assert.equal(row.returnRequestedAt, null);
  const note = (await db.select().from(notifications).where(and(eq(notifications.requestId, id), eq(notifications.type, "return_not_received"))))[0];
  assert.ok(note, "the renter is notified");
  assert.equal(note.userId, borrowerId);
  assert.match(note.message, new RegExp(itemName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(note.message, /mark it returned again/);
});

test("only the owner can say it was not received, and only while a return is waiting", async () => {
  const waiting = await newRequest(hold({ status: "RETURN_REQUESTED", returnRequestedAt: new Date("2026-10-02T00:00:00.000Z") }));
  assert.equal((await borrower.post(`/api/requests/${waiting.id}/return-not-received`)).status, 403);
  assert.equal((await load(waiting.id)).status, "RETURN_REQUESTED");
  const inProgress = await newRequest(hold({ status: "IN_PROGRESS" }));
  assert.equal((await owner.post(`/api/requests/${inProgress.id}/return-not-received`)).status, 400);
});

// ── A damaged return opens a claim on the deposit, with 48 hours to respond ──

const HOUR = 3_600_000;
const uploadTokens: string[] = [];
async function ownerReturnPhoto() {
  const token = `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(32, "0").slice(0, 32);
  uploadTokens.push(token);
  await db.insert(evidenceUploads).values({ token, storageKey: `test-${token}`, contentType: "image/jpeg", userId: ownerId, purpose: "return_dispute" });
  return `/api/private-files/${token}`;
}
test("the owner confirming a return as Damaged opens a damage claim on the deposit, and the borrower has 48 hours", async () => {
  const { id } = await newRequest(hold({ status: "RETURN_REQUESTED", returnRequestedAt: new Date("2026-10-02T00:00:00.000Z") }));
  const startedAt = Date.now();
  const response = await owner.post(`/api/requests/${id}/confirm-return`, {
    triggerDispute: true, conditionRating: 1, conditionNotes: "Cracked screen", sameCondition: false, disputePhotoUrl: await ownerReturnPhoto(),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const body: any = await response.json();
  assert.equal(body.disputeOpened, true);
  const row = await load(id);
  assert.equal(row.status, "DISPUTED");
  const claims = await claimsFor(id);
  assert.equal(claims.length, 1);
  assert.equal(claims[0].claimType, "damage");
  assert.equal(claims[0].status === "CUSTOMER_RESPONSE_PENDING" || claims[0].status === "UNDER_REVIEW", true, claims[0].status);
  assert.equal(claims[0].reason, "Cracked screen");
  assert.equal((claims[0].evidence as unknown[]).length, 1);
  const window = claims[0].responseDeadlineAt!.getTime() - startedAt;
  assert.ok(window > 47.9 * HOUR && window < 48.1 * HOUR, `response window is 48 hours, got ${window / HOUR}`);
  const told = await db.select().from(notifications).where(and(eq(notifications.requestId, id), eq(notifications.type, "dispute_opened")));
  assert.equal(told.length, 1);
  assert.equal(told[0].userId, borrowerId);
});

test("the borrower can respond inside the 48 hours, which moves the damage claim to review", async () => {
  const { id } = await newRequest(hold({ status: "RETURN_REQUESTED" }));
  const photo = await ownerReturnPhoto();
  assert.equal((await owner.post(`/api/requests/${id}/confirm-return`, { triggerDispute: true, conditionRating: 1, conditionNotes: "Smashed", sameCondition: false, disputePhotoUrl: photo })).status, 200);
  const [claim] = await claimsFor(id);
  assert.equal(claim.status, "CUSTOMER_RESPONSE_PENDING");
  assert.ok(claim.responseDeadlineAt!.getTime() > Date.now());
  const responded = await borrower.post(`/api/claims/${claim.id}/respond`, { response: "It was already cracked", evidence: [] });
  assert.equal(responded.status, 200, await responded.clone().text());
  assert.equal((await claimsFor(id))[0].status, "UNDER_REVIEW");
});

test("a claim the owner opens on an overdue item gives the borrower 48 hours and tries to charge the deposit", async () => {
  const { id } = await newRequest(hold({ status: "IN_PROGRESS", overdueStage: "OVERDUE", endDate: new Date("2026-09-20T00:00:00.000Z") }));
  const startedAt = Date.now();
  const response = await owner.post(`/api/requests/${id}/claims`, { requestedAmount: 20, reason: "Never returned", claimType: "non_return", evidence: ["https://example.test/photo.jpg"] });
  assert.equal(response.status, 201, await response.clone().text());
  const [claim] = await claimsFor(id);
  const window = claim.responseDeadlineAt!.getTime() - startedAt;
  assert.ok(window > 47.9 * HOUR && window < 48.1 * HOUR, `response window is 48 hours, got ${window / HOUR}`);
  const outcome = ((await response.json()) as { depositCapture?: { status: string } }).depositCapture;
  assert.ok(outcome && ["captured", "pending"].includes(outcome.status), "opening the claim tries to charge the deposit and says how it went");
});

test("a claim is not allowed before the item is 24 hours overdue", async () => {
  // Due Oct 3 (end of day, Vancouver); the clock is Oct 3 noon: not late yet.
  const { id } = await newRequest(hold({ status: "IN_PROGRESS", overdueStage: "ACTIVE", endDate: new Date("2026-10-03T00:00:00.000Z") }));
  const response = await owner.post(`/api/requests/${id}/claims`, { requestedAmount: 20, reason: "Late", claimType: "non_return", evidence: ["https://example.test/photo.jpg"] });
  assert.equal(response.status, 409);
  assert.equal((await claimsFor(id)).length, 0);
});
