import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  itemRequests,
  itemAvailabilitySubscribers,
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
import { notifyAvailabilitySubscribers, sendMissedAvailabilityNotices, itemAvailableCopy } from "./availability-subscribers.js";
import { processHandoffDeadlines } from "./handoff-deadline-service.js";
import { fakeStripe, noStripeCalls } from "./test-fixtures/fake-stripe.js";

const CLOCK = new Date("2026-10-03T19:00:00.000Z"); // Oct 3, noon in Vancouver
const UNIQUE = `availability-notify-${Date.now()}`;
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
let watcherId: number;
let watcher: TestClient;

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
      ["owner", "borrower", "watcher"].map((role) => ({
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
  [ownerId, borrowerId, watcherId] = [created[0].id, created[1].id, created[2].id];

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
  watcher = new TestClient();
  await watcher.login(created[2].username);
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
    if (itemIds.length) await db.delete(itemAvailabilitySubscribers).where(inArray(itemAvailabilitySubscribers.itemId, itemIds));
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




const HOUR = 3_600_000;
/** An item that is out with a neighbour right now: an in-progress borrow holds it. */
const outItem = async (itemOverrides: Partial<typeof items.$inferInsert> = {}) =>
  newRequest({ status: "IN_PROGRESS", requestType: "BORROW", endDate: new Date("2026-10-20T00:00:00.000Z") }, { isAvailable: false, ...itemOverrides });
const watchers = (itemId: number) => db.select().from(itemAvailabilitySubscribers).where(eq(itemAvailabilitySubscribers.itemId, itemId));
const noticesFor = (itemId: number, userId?: number) =>
  db.select().from(notifications).where(and(eq(notifications.itemId, itemId), eq(notifications.type, "item_available"), ...(userId ? [eq(notifications.userId, userId)] : [])));
const watch = (itemId: number, userId = watcherId) => db.insert(itemAvailabilitySubscribers).values({ itemId, userId }).onConflictDoNothing();
type Push = NonNullable<Parameters<typeof notifyAvailabilitySubscribers>[2]>["push"];
const pushSpy = () => {
  const calls: { userId: number; payload: any; category: unknown }[] = [];
  const push = (async (userId: number, payload: any, category?: unknown) => { calls.push({ userId, payload, category }); }) as unknown as Push;
  return { calls, push };
};

// ── Subscribe and unsubscribe ────────────────────────────────────────────────

test("subscribing to an item that is out saves it once; the page then says subscribed; unsubscribing removes it", async () => {
  const { itemId } = await outItem();
  assert.deepEqual(await (await watcher.get(`/api/items/${itemId}/notify-me`)).json(), { subscribed: false });
  assert.equal((await watcher.post(`/api/items/${itemId}/notify-me`)).status, 200);
  assert.equal((await watcher.post(`/api/items/${itemId}/notify-me`)).status, 200, "tapping again changes nothing");
  assert.equal((await watchers(itemId)).length, 1);
  assert.deepEqual(await (await watcher.get(`/api/items/${itemId}/notify-me`)).json(), { subscribed: true });
  const removed = await watcher.request(`/api/items/${itemId}/notify-me`, { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { subscribed: false });
  assert.equal((await watchers(itemId)).length, 0);
});

test("subscribing is refused with 404 for an item that does not exist", async () => {
  const response = await watcher.post("/api/items/999999999/notify-me");
  assert.equal(response.status, 404);
});

test("subscribing is refused with 400 when the item is not out: available, or its request already ended", async () => {
  const free = await newRequest({ status: "COMPLETED" }, { isAvailable: true });
  const noRequest = await watcher.post(`/api/items/${free.itemId}/notify-me`);
  assert.equal(noRequest.status, 400);
  assert.equal(((await noRequest.json()) as { code: string }).code, "ITEM_NOT_OUT");
  assert.equal((await watchers(free.itemId)).length, 0);
  // A request that is still only pending does not hold the item either.
  const pending = await newRequest({ status: "PENDING" }, { isAvailable: true });
  assert.equal((await watcher.post(`/api/items/${pending.itemId}/notify-me`)).status, 400);
});

test("an owner cannot subscribe to their own item, even while it is out", async () => {
  const { itemId } = await outItem();
  const response = await owner.post(`/api/items/${itemId}/notify-me`);
  assert.equal(response.status, 403);
  assert.equal(((await response.json()) as { code: string }).code, "OWN_ITEM");
  assert.equal((await watchers(itemId)).length, 0);
});

test("a request past its handoff cutoff no longer holds the item, so there is nothing to wait for", async () => {
  const { itemId } = await newRequest({ status: "ACCEPTED", requestType: "BORROW", startDate: new Date("2026-09-01T00:00:00.000Z"), endDate: new Date("2026-09-03T00:00:00.000Z") }, { isAvailable: false });
  assert.equal((await watcher.post(`/api/items/${itemId}/notify-me`)).status, 400);
});

// ── The notice itself ────────────────────────────────────────────────────────

test("the notice is '<item> is now available.', in the app and as a push that opens the item, and the subscription is used up", async () => {
  const { itemId, itemName } = await outItem();
  await watch(itemId);
  await watch(itemId, borrowerId);
  const spy = pushSpy();
  assert.equal(await notifyAvailabilitySubscribers(itemId, itemName, { push: spy.push }), 2);

  const copy = itemAvailableCopy(itemName);
  assert.equal(copy.message, `${itemName.length > 22 ? `${itemName.slice(0, 22)}…` : itemName} is now available.`);
  const notices = await noticesFor(itemId);
  assert.deepEqual(notices.map((n) => n.userId).sort(), [borrowerId, watcherId].sort());
  for (const n of notices) {
    assert.equal(n.title, "Item Now Available");
    assert.equal(n.message, copy.message);
    assert.ok(!/borrow or rent/.test(n.message));
  }
  assert.equal(spy.calls.length, 2);
  for (const call of spy.calls) {
    assert.equal(call.payload.title, "Item Now Available");
    assert.equal(call.payload.body, copy.message);
    assert.deepEqual(call.payload.data, { screen: "item", itemId, type: "item_available" });
    assert.equal(call.category, "requests");
  }
  assert.equal((await watchers(itemId)).length, 0, "one-shot: the subscriptions are gone");
});

test("one-shot: telling again, or from two paths at once, never notifies anyone twice", async () => {
  const { itemId, itemName } = await outItem();
  await watch(itemId);
  const spy = pushSpy();
  const counts = await Promise.all([1, 2, 3].map(() => notifyAvailabilitySubscribers(itemId, itemName, { push: spy.push })));
  assert.equal(counts.reduce((a, b) => a + b, 0), 1);
  assert.equal((await noticesFor(itemId)).length, 1);
  assert.equal(spy.calls.length, 1);
  assert.equal(await notifyAvailabilitySubscribers(itemId, itemName, { push: spy.push }), 0);
  assert.equal((await noticesFor(itemId)).length, 1);
});

test("a push that fails still leaves the in-app notice and the used-up subscription", async () => {
  const { itemId, itemName } = await outItem();
  await watch(itemId);
  const failing = (async () => { throw new Error("push is down"); }) as unknown as Push;
  assert.equal(await notifyAvailabilitySubscribers(itemId, itemName, { push: failing }), 1);
  assert.equal((await noticesFor(itemId)).length, 1);
  assert.equal((await watchers(itemId)).length, 0);
});

test("a long item name is cut to 22 characters in the notice", () => {
  assert.equal(itemAvailableCopy("A very long camera name indeed").message, "A very long camera nam… is now available.");
  assert.equal(itemAvailableCopy("Tent").message, "Tent is now available.");
});

// ── Every path that frees an item ────────────────────────────────────────────

test("path: an unpaid deposit expires after 48 hours, the item is freed and the subscriber is told once", async () => {
  const { id, itemId } = await newRequest({
    status: "ACCEPTED", requestType: "BORROW", depositMethod: "in_app", acceptedAt: new Date(Date.now() - 49 * HOUR),
    startDate: new Date(Date.now() + 10 * 24 * HOUR), endDate: new Date(Date.now() + 14 * 24 * HOUR),
  }, { isAvailable: false });
  await watch(itemId);
  const result = await processHandoffDeadlines({ onlyRequestIds: [id] });
  assert.equal(result.depositExpiredCount, 1);
  assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0].status, "CANCELLED");
  assert.equal((await noticesFor(itemId, watcherId)).length, 1);
  assert.equal((await watchers(itemId)).length, 0);
  await processHandoffDeadlines({ onlyRequestIds: [id] });
  assert.equal((await noticesFor(itemId, watcherId)).length, 1, "running the sweep again tells nobody twice");
});

test("path: the owner turns the listing back on (relist) and the subscriber is told", async () => {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-relist`, description: "x", conditionRating: 4, photos: [], isLendable: true, isAvailable: false,
    replacementValue: 100, securityDeposit: "10.00", lendingDuration: 7, shareCoinsReward: "0", shareCoinPrice: "7.00",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  await watch(item.id);
  const response = await owner.post(`/api/items/${item.id}/relist`, {});
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await db.select().from(items).where(eq(items.id, item.id)))[0].isAvailable, true);
  // The notice goes out right after the response; give it a moment.
  for (let i = 0; i < 50 && (await noticesFor(item.id, watcherId)).length === 0; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await noticesFor(item.id, watcherId)).length, 1);
  assert.equal((await watchers(item.id)).length, 0);
});

test("relisting an item that a request still holds does not tell anyone it is available", async () => {
  const { itemId } = await outItem();
  await watch(itemId);
  const response = await owner.post(`/api/items/${itemId}/relist`, {});
  assert.equal(response.status, 200, await response.clone().text());
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await noticesFor(itemId)).length, 0);
  assert.equal((await watchers(itemId)).length, 1, "still waiting");
});

test("the backstop tells subscribers of an item that came back through any path, and leaves one that is still out", async () => {
  const back = await newRequest({ status: "COMPLETED" }, { isAvailable: true });
  const stillOut = await outItem({ isAvailable: true });
  const unlisted = await newRequest({ status: "COMPLETED" }, { isAvailable: false });
  for (const { itemId } of [back, stillOut, unlisted]) await watch(itemId);
  const spy = pushSpy();
  await sendMissedAvailabilityNotices(new Date(), { push: spy.push });
  assert.equal((await noticesFor(back.itemId, watcherId)).length, 1);
  assert.equal((await watchers(back.itemId)).length, 0);
  assert.equal((await noticesFor(stillOut.itemId)).length, 0, "an item a request holds is not announced");
  assert.equal((await watchers(stillOut.itemId)).length, 1);
  assert.equal((await noticesFor(unlisted.itemId)).length, 0, "an unlisted item is not announced");
  assert.ok(spy.calls.some((c) => c.payload.data.itemId === back.itemId));
  await sendMissedAvailabilityNotices(new Date(), { push: spy.push });
  assert.equal((await noticesFor(back.itemId, watcherId)).length, 1, "running it again tells nobody twice");
});

test("path: the owner confirms the return, the item is back and the subscriber is told once", async () => {
  const { id, itemId } = await newRequest({
    status: "RETURN_REQUESTED", requestType: "BORROW", depositMethod: "in_person", depositPaymentIntentId: null,
    trustDepositAmount: "42.00", returnRequestedAt: new Date("2026-10-02T00:00:00.000Z"),
  }, { isAvailable: false });
  await watch(itemId);
  const response = await owner.post(`/api/requests/${id}/confirm-return`, { conditionRating: 5, sameCondition: true, conditionNotes: "Fine" });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await db.select().from(items).where(eq(items.id, itemId)))[0].isAvailable, true);
  assert.equal((await noticesFor(itemId, watcherId)).length, 1);
  assert.equal((await watchers(itemId)).length, 0);
});
