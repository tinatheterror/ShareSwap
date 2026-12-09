import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, messages, notifications, pool, requestLifecycleEvents, shareCoinHolds, users, verifications } from "@workspace/db";
import app from "./app.js";
import { hashPassword } from "./auth.js";
import { registerRoutes } from "./routes/routes.js";
import { ensureJobSwitchesTable, ensureScheduledJobRunsTable } from "./startup-migrations.js";

// A borrow or rent request must carry the borrower's acknowledgment of the maximum non-return charge. The server checks it (not only
// the form), records the maximum and the off-session consent on the request, and refuses a borrower whose unpaid claim amount
// restricted them.

const UNIQUE = `non-return-ack-${Date.now()}`;
const PASSWORD = "NonReturnAck!42";
const DAY = 24 * 3_600_000;
const userIds: number[] = [];
const itemIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;
let borrower: Client;
let ownerId: number;
let borrowerId: number;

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

  async post(path: string, body: unknown = {}) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    const response = await this.send(path, { method: "POST", headers, body: JSON.stringify(body) });
    const text = await response.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: response.status, json, text };
  }

  async signIn(username: string) {
    assert.equal((await this.post("/api/login", { username, password: PASSWORD })).status, 200);
    this.csrfToken = ((await (await this.send("/api/csrf-token")).json()) as { csrfToken: string }).csrfToken;
    return this;
  }
}

const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

async function newItem(replacementValue: number | null = 150) {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-item-${itemIds.length}`, description: "x", conditionRating: 4, photos: [], isLendable: true, isRentable: true, isAvailable: true,
    replacementValue, dollarsPrice: "10.00", securityDeposit: "20.00", shareCoinsReward: "0", shareCoinPrice: "14.00", tier: 2,
  } as typeof items.$inferInsert).returning({ id: items.id });
  itemIds.push(item.id);
  return item.id;
}

const borrowBody = (extra: Record<string, unknown> = {}) => ({ requestType: "BORROW", startDate: day(10), endDate: day(17), depositMethod: "in_app", ...extra });
const rentBody = (extra: Record<string, unknown> = {}) => ({ requestType: "RENT", startDate: day(10), endDate: day(17), depositMethod: "in_app", ...extra });

async function requestRow(id: number) {
  return (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];
}

before(async () => {
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  const password = await hashPassword(PASSWORD);
  const [o, b] = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, displayName: "Owen Owner", password, emailVerified: true, subscriptionTier: "member", shareCoins: "0.00" },
    { username: `${UNIQUE}-borrower`, displayName: "Bea Borrower", password, emailVerified: true, subscriptionTier: "member", stripePaymentMethodId: `pm_${UNIQUE}`, shareCoins: "1000.00" },
  ]).returning({ id: users.id });
  [ownerId, borrowerId] = [o.id, b.id];
  userIds.push(o.id, b.id);
  await db.insert(verifications).values([{ userId: borrowerId, status: "approved" }] as any);
  const server = registerRoutes(app, { startBackgroundJobs: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  borrower = await new Client().signIn(`${UNIQUE}-borrower`);
});

after(async () => {
  try {
    const created = itemIds.length ? await db.select({ id: itemRequests.id }).from(itemRequests).where(inArray(itemRequests.itemId, itemIds)) : [];
    const all = created.map((r) => r.id);
    if (all.length) {
      await pool.query("DELETE FROM delivery_arrangements WHERE request_id = ANY($1)", [all]);
      await db.delete(messages).where(inArray(messages.requestId, all));
      await db.delete(notifications).where(inArray(notifications.requestId, all));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, all));
      await db.delete(shareCoinHolds).where(inArray(shareCoinHolds.requestId, all));
      await db.delete(itemRequests).where(inArray(itemRequests.id, all));
    }
    if (userIds.length) await db.delete(notifications).where(inArray(notifications.userId, userIds));
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    if (userIds.length) {
      await db.delete(verifications).where(inArray(verifications.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
  } finally {
    await closeServer();
    await pool.end();
  }
});

test("an in-app borrow request without the acknowledgment is refused by the server, and nothing is created", async () => {
  const itemId = await newItem();
  for (const missing of [{}, { replacementValueAcknowledged: false }, { replacementValueAcknowledged: "true" }]) {
    const response = await borrower.post(`/api/items/${itemId}/request`, borrowBody(missing));
    assert.equal(response.status, 400, response.text.slice(0, 200));
    assert.equal(response.json.code, "REPLACEMENT_VALUE_ACK_REQUIRED");
  }
  assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.itemId, itemId))).length, 0);
});

test("an in-person borrow needs no acknowledgment: it is created, and records no maximum charge and no off-session consent", async () => {
  const itemId = await newItem(150);
  const response = await borrower.post(`/api/items/${itemId}/request`, borrowBody({ depositMethod: "in_person" }));
  assert.equal(response.status, 201, response.text.slice(0, 300));
  const row = await requestRow(response.json.id);
  assert.equal(row.depositMethod, "in_person");
  assert.equal(row.maxLiabilityAmount, null);
  assert.equal(row.replacementValueAcknowledgedAt, null);
  assert.equal(row.offSessionConsentAt, null);
});

test("a rental can never be an in-person deposit, acknowledged or not", async () => {
  const itemId = await newItem();
  for (const extra of [{}, { replacementValueAcknowledged: true }]) {
    const response = await borrower.post(`/api/items/${itemId}/request`, rentBody({ depositMethod: "in_person", ...extra }));
    assert.equal(response.status, 400, response.text.slice(0, 200));
    assert.equal(response.json.code, "RENT_REQUIRES_IN_APP_DEPOSIT");
  }
  assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.itemId, itemId))).length, 0);
});

test("a rent request without the acknowledgment is refused too", async () => {
  const itemId = await newItem();
  const response = await borrower.post(`/api/items/${itemId}/request`, rentBody());
  assert.equal(response.status, 400, response.text.slice(0, 200));
  assert.equal(response.json.code, "REPLACEMENT_VALUE_ACK_REQUIRED");
});

test("an acknowledged borrow records the maximum, the acknowledgment time and the off-session consent on the request", async () => {
  const itemId = await newItem(150);
  const response = await borrower.post(`/api/items/${itemId}/request`, borrowBody({ replacementValueAcknowledged: true }));
  assert.equal(response.status, 201, response.text.slice(0, 300));
  const row = await requestRow(response.json.id);
  assert.equal(row.maxLiabilityAmount, "150.00");
  assert.ok(row.replacementValueAcknowledgedAt);
  assert.ok(row.offSessionConsentAt);
  assert.equal(row.trustDepositAmount, null, "the deposit is a separate field, set later");
});

test("the recorded maximum is a snapshot: changing the item's value afterwards does not change it", async () => {
  const itemId = await newItem(150);
  const response = await borrower.post(`/api/items/${itemId}/request`, borrowBody({ replacementValueAcknowledged: true }));
  assert.equal(response.status, 201, response.text.slice(0, 300));
  await db.update(items).set({ replacementValue: 900 } as any).where(eq(items.id, itemId));
  assert.equal((await requestRow(response.json.id)).maxLiabilityAmount, "150.00");
});

test("a member whose unpaid claim amount restricted them cannot send borrow or rent requests", async () => {
  await db.update(users).set({ borrowingRestrictedAt: new Date(), borrowingRestrictedReason: "ADDITIONAL_CHARGE_FAILED" }).where(eq(users.id, borrowerId));
  try {
    const itemId = await newItem();
    const refused = await borrower.post(`/api/items/${itemId}/request`, borrowBody({ replacementValueAcknowledged: true }));
    assert.equal(refused.status, 403, refused.text.slice(0, 200));
    assert.equal(refused.json.code, "BORROWING_RESTRICTED");
    const rentRefused = await borrower.post(`/api/items/${itemId}/request`, rentBody({ replacementValueAcknowledged: true }));
    assert.equal(rentRefused.status, 403);
    assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.itemId, itemId))).length, 0);
  } finally {
    await db.update(users).set({ borrowingRestrictedAt: null, borrowingRestrictedReason: null }).where(eq(users.id, borrowerId));
  }
});
