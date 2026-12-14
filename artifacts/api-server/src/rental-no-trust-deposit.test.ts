import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, notifications, pool, requestLifecycleEvents, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { addCalendarDays, calendarDayInZone, timezoneForRequest } from "./request-dates.js";

// A rental has no trust deposit: it pays through /api/rentals/create-payment-hold and confirm-rental-deposit, with the security deposit inside that
// one payment. The borrow-only routes must refuse a RENT (or swap) request without touching it. None of these calls reaches Stripe.

const unique = `rental-no-trust-deposit-${Date.now()}`;
const PASSWORD = "RentalNoTrust!42";
const DAY = 24 * 3_600_000;
const zone = timezoneForRequest();
const dayFrom = (offset: number) => addCalendarDays(calendarDayInZone(new Date(), zone), offset);
const asDate = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);

let ownerId: number, renterId: number;
let server: Awaited<ReturnType<typeof startApp>>;
let owner: Client, renter: Client;
const itemIds: number[] = [];
const requestIds: number[] = [];

async function seed(requestType: "RENT" | "BORROW" | "SWAP") {
  const [item] = await db.insert(items).values({
    ownerId, name: `${unique}-item-${itemIds.length}`, description: "rental has no trust deposit", conditionRating: 4, photos: [], isAvailable: true,
    isLendable: true, isRentable: true, replacementValue: 100, shareCoinsReward: "0", shareCoinPrice: "0", dollarsPrice: "14", securityDeposit: "25",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId: renterId, requestType, status: "ACCEPTED", depositMethod: "in_app",
    acceptedAt: new Date(Date.now() - DAY), startDate: asDate(dayFrom(5)), endDate: asDate(dayFrom(7)),
    handoffPin: "4821", pinExpiresAt: new Date(Date.now() + 5 * DAY), maxLiabilityAmount: "100.00",
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return request.id;
}
const load = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];

before(async () => {
  const password = await hashPassword(PASSWORD);
  const created = await db.insert(users).values(
    ["owner", "renter"].map((name) => ({ username: `${unique}-${name}`, password, emailVerified: true })),
  ).returning();
  [ownerId, renterId] = created.map((u) => u.id);
  server = await startApp();
  const sign = async (u: (typeof created)[number]) => {
    const c = new Client(server.baseUrl);
    assert.equal((await c.post("/api/login", { username: u.username, password: PASSWORD })).status, 200);
    await c.fetchCsrfToken();
    return c;
  };
  owner = await sign(created[0]);
  renter = await sign(created[1]);
});

after(async () => {
  try {
    const users_ = [ownerId, renterId];
    await db.delete(notifications).where(inArray(notifications.userId, users_));
    if (requestIds.length) {
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    await db.delete(users).where(inArray(users.id, users_));
  } finally {
    await server.close();
    await pool.end();
  }
});

test("pay-deposit refuses a rental, whatever amount or payment it carries, and leaves the request as it was", async () => {
  const id = await seed("RENT");
  for (const body of [{}, { depositAmount: 25 }, { depositAmount: 120, paymentIntentId: "pi_not_real" }]) {
    const response = await renter.post(`/api/requests/${id}/pay-deposit`, body);
    assert.equal(response.status, 400);
    const result = (await response.json()) as { code: string; error: string };
    assert.equal(result.code, "TRUST_DEPOSIT_BORROW_ONLY");
    assert.match(result.error, /A rental has no trust deposit/);
  }
  const after_ = await load(id);
  assert.equal(after_.status, "ACCEPTED", "the rental is not moved on to DEPOSIT_CONFIRMED");
  assert.equal(after_.trustDepositAmount, null);
  assert.equal(after_.depositPaymentIntentId ?? null, null);
});

test("a swap has no trust deposit either", async () => {
  const id = await seed("SWAP");
  const response = await renter.post(`/api/requests/${id}/pay-deposit`, { depositAmount: 25 });
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { code: string }).code, "TRUST_DEPOSIT_BORROW_ONLY");
  assert.equal((await load(id)).status, "ACCEPTED");
});

test("the borrow deposit hold route still refuses a rental", async () => {
  const id = await seed("RENT");
  const response = await renter.post("/api/stripe/create-deposit-hold", { requestId: id, replacementValueAcknowledged: true });
  assert.equal(response.status, 403);
  assert.equal((await load(id)).status, "ACCEPTED");
});

test("a borrow is not caught by the guard: it reaches its own amount check", async () => {
  const id = await seed("BORROW");
  const response = await renter.post(`/api/requests/${id}/pay-deposit`, { depositAmount: 1 });
  assert.equal(response.status, 400);
  const result = (await response.json()) as { code?: string; error: string };
  assert.notEqual(result.code, "TRUST_DEPOSIT_BORROW_ONLY");
  assert.match(result.error, /does not match the server-calculated amount/);
  assert.equal((await load(id)).status, "ACCEPTED");
});
