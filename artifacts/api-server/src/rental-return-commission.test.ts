// The platform's commission on a rental, recorded when it is returned (platform-fee.ts): none until June 1, 2027, then 5% of the rental
// price, or 4% for a Pro renter, the same for everyone. There is no free period for a renter's first transactions.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, messages, notifications, pool, rentalReturns, users, verifications } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { registerRoutes } from "./routes/routes.js";
import { rentalPlatformFeeRate } from "./platform-fee.js";

const UNIQUE = `rental-return-commission-${Date.now()}`;
const PASSWORD = "RentalReturnCommission!42";
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];

let baseUrl = "";
let closeServer: () => Promise<void>;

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
      const at = pair.indexOf("=");
      this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }
  async login(username: string) {
    assert.equal((await this.request("/api/login", { method: "POST", body: JSON.stringify({ username, password: PASSWORD }) })).status, 200);
    this.csrfToken = ((await (await this.request("/api/csrf-token")).json()) as { csrfToken: string }).csrfToken;
  }
}

let owner: TestClient;
const renters: Record<"free" | "pro", { id: number; client: TestClient }> = {} as never;
let itemId: number;

before(async () => {
  const password = await hashPassword(PASSWORD);
  const [ownerUser, freeUser, proUser] = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, password, emailVerified: true, subscriptionTier: "member" },
    { username: `${UNIQUE}-free`, password, emailVerified: true, subscriptionTier: "free" },
    { username: `${UNIQUE}-pro`, password, emailVerified: true, subscriptionTier: "pro" },
  ]).returning({ id: users.id, username: users.username });
  userIds.push(ownerUser.id, freeUser.id, proUser.id);
  await db.insert(verifications).values(userIds.map((userId) => ({ userId, status: "approved" })));
  const [item] = await db.insert(items).values({
    ownerId: ownerUser.id, name: `${UNIQUE}-item`, description: "Rental return commission", conditionRating: 4, photos: [],
    isLendable: false, isRentable: true, isAvailable: true, dollarsPrice: "100.00", replacementValue: 100, securityDeposit: "10.00", shareCoinsReward: "0",
  }).returning({ id: items.id });
  itemId = item.id;
  itemIds.push(item.id);

  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  const server = registerRoutes(app, { startBackgroundJobs: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  owner = new TestClient();
  await owner.login(ownerUser.username);
  renters.free = { id: freeUser.id, client: new TestClient() };
  renters.pro = { id: proUser.id, client: new TestClient() };
});

after(async () => {
  try {
    if (userIds.length) {
      for (const table of ["share_coins_transactions", "reputation_activities", "user_achievements"]) {
        await pool.query(`DELETE FROM ${table} WHERE user_id = ANY($1)`, [userIds]).catch(() => undefined);
      }
    }
    if (requestIds.length) {
      await db.delete(rentalReturns).where(inArray(rentalReturns.requestId, requestIds));
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    if (userIds.length) {
      await pool.query("DELETE FROM notifications WHERE user_id = ANY($1)", [userIds]).catch(() => undefined);
      await db.delete(verifications).where(inArray(verifications.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
  } finally {
    if (closeServer) await closeServer();
    await pool.end();
  }
});

for (const tier of ["free", "pro"] as const) {
  test(`${tier} renter's first rental: the commission recorded at return follows the platform fee rule, not a first-transactions waiver`, async () => {
    const rate = rentalPlatformFeeRate(tier);
    const [request] = await db.insert(itemRequests).values({
      itemId, requesterId: renters[tier].id, requestType: "RENT", status: "ACCEPTED",
      startDate: new Date(Date.now() - 2 * 86_400_000), endDate: new Date(Date.now() + 86_400_000),
      deliveryMethod: "in_person", depositMethod: "in_person",
    }).returning({ id: itemRequests.id });
    requestIds.push(request.id);
    const response = await owner.request(`/api/rentals/${request.id}/return`, { method: "POST", body: JSON.stringify({ status: "RETURNED", notes: "" }) });
    assert.equal(response.status, 200, await response.clone().text());
    const [saved] = await db.select().from(rentalReturns).where(eq(rentalReturns.requestId, request.id));
    assert.equal(Number(saved.commissionCharged), Math.round(100 * rate * 100) / 100);
  });
}
