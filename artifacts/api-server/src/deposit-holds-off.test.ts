import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { inArray } from "drizzle-orm";
import { db, itemRequests, items, notifications, pool, requestLifecycleEvents, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { HOLDS_ENABLED, borrowDepositMode, depositProcessingFee, holdsEnabled, pricingBandsPayload, processingFeeFor, setHoldsEnabledForTests } from "./deposit-bands.js";
import { depositNotYetOpen, holdDepositOpensAt, isHoldBorrow } from "./deposit-timing.js";
import { addCalendarDays, calendarDayInZone, timezoneForRequest } from "./request-dates.js";

// HOLDS_ENABLED is false for launch: every in-app trust deposit is a refundable charge with the processing fee, whatever the borrow's length.
// The rest of the suite that tests holds turns the switch on (setHoldsEnabledForTests); this file runs with it as shipped.

const unique = `holds-off-${Date.now()}`;
const PASSWORD = "HoldsOff!42";
const DAY = 24 * 3_600_000;
const zone = timezoneForRequest();
const dayFrom = (offset: number) => addCalendarDays(calendarDayInZone(new Date(), zone), offset);
const asDate = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);

let ownerId: number, borrowerId: number;
let server: Awaited<ReturnType<typeof startApp>>;
let owner: Client, borrower: Client;
const itemIds: number[] = [];
const requestIds: number[] = [];

async function seed(fields: Partial<typeof itemRequests.$inferInsert> & { startOffset: number; days: number }) {
  const { startOffset, days, ...rest } = fields;
  const [item] = await db.insert(items).values({
    ownerId, name: `${unique}-item-${itemIds.length}`, description: "holds off", conditionRating: 4, photos: [], isAvailable: true,
    isLendable: true, replacementValue: 100, shareCoinsReward: "0", shareCoinPrice: "0",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId: borrowerId, requestType: "BORROW", status: "ACCEPTED", depositMethod: "in_app",
    acceptedAt: new Date(Date.now() - 3 * DAY), startDate: asDate(dayFrom(startOffset)), endDate: asDate(dayFrom(startOffset + days)),
    handoffPin: "4821", pinExpiresAt: new Date(Date.now() + 5 * DAY), maxLiabilityAmount: "100.00",
    ...rest,
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return { id: request.id };
}

before(async () => {
  assert.equal(holdsEnabled(), false, "this file runs with the switch as shipped");
  const password = await hashPassword(PASSWORD);
  const created = await db.insert(users).values(
    ["owner", "borrower"].map((name) => ({ username: `${unique}-${name}`, password, emailVerified: true })),
  ).returning();
  [ownerId, borrowerId] = created.map((u) => u.id);
  server = await startApp();
  const sign = async (u: (typeof created)[number]) => {
    const c = new Client(server.baseUrl);
    assert.equal((await c.post("/api/login", { username: u.username, password: PASSWORD })).status, 200);
    await c.fetchCsrfToken();
    return c;
  };
  owner = await sign(created[0]);
  borrower = await sign(created[1]);
});

after(async () => {
  try {
    const users_ = [ownerId, borrowerId];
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

test("the switch ships off, and every borrow length is a refundable charge", () => {
  assert.equal(HOLDS_ENABLED, false);
  assert.deepEqual([1, 2, 3, 4, 5, 30].map(borrowDepositMode), Array(6).fill("refundable_charge"));
});

test("the apps are told nothing is held (maxHeldDays 0), and every borrow deposit carries the fee", () => {
  assert.equal(pricingBandsPayload().borrowDeposit.maxHeldDays, 0);
  for (const days of [1, 2, 3]) {
    const fee = depositProcessingFee(120, borrowDepositMode(days));
    assert.equal(fee, 4.9, `${days} days, $120 deposit`);
    assert.equal(fee, processingFeeFor(120));
  }
});

test("no borrow is a hold borrow: no opening time, never 'not yet open' (so it can be paid at once, within the usual charge rules)", () => {
  const request = { requestType: "BORROW", depositMethod: "in_app", startDate: asDate(dayFrom(5)), endDate: asDate(dayFrom(7)) };
  assert.equal(isHoldBorrow(request), false);
  assert.equal(holdDepositOpensAt(request), null);
  assert.equal(depositNotYetOpen(request), false);
});

test("the owner's code for a short borrow waits for payment, in the charged wording", async () => {
  const short = await seed({ startOffset: 1, days: 3 });
  const body = (await (await owner.get(`/api/requests/${short.id}/handoff-pin`)).json()) as { pin: string | null; waitingForDeposit?: boolean; message?: string };
  assert.equal(body.pin, null);
  assert.equal(body.waitingForDeposit, true);
  assert.equal(body.message, "Code will be available once the borrower has paid.");
});

test("a 1-3 day borrow is answered with the charge consent (deposit + fee), early or late, and no hold is attempted", async () => {
  for (const [startOffset, days] of [[1, 2], [5, 2], [1, 3]]) {
    const r = await seed({ startOffset, days });
    const res = await borrower.post("/api/stripe/create-deposit-hold", { requestId: r.id });
    assert.equal(res.status, 409, `start +${startOffset}, ${days} days`);
    const body = (await res.json()) as { depositMode: string; selectionState: string; selectionReason: string; consentRequired: boolean; processingFee: number; depositAmount: number; consentEndpoint: string; code?: string };
    assert.equal(body.code, undefined, "not the 'deposit not open yet' answer");
    assert.equal(body.depositMode, "refundable_charge");
    assert.equal(body.selectionState, "consent_required");
    assert.equal(body.consentRequired, true);
    assert.equal(body.processingFee, processingFeeFor(body.depositAmount));
    assert.ok(body.processingFee > 0);
    assert.equal(body.consentEndpoint, `/api/requests/${r.id}/confirm-refundable-deposit`);
  }
});

test("the list gives a short borrow no opening time", async () => {
  const r = await seed({ startOffset: 5, days: 2 });
  const list = (await (await borrower.get("/api/requests")).json()) as Array<{ id: number; depositOpensAt: string | null; depositNotYetOpen: boolean }>;
  const row = list.find((x) => x.id === r.id)!;
  assert.equal(row.depositOpensAt, null);
  assert.equal(row.depositNotYetOpen, false);
});

test("turning the switch back on restores the hold rules, and the test override is for tests only", () => {
  try {
    setHoldsEnabledForTests(true);
    assert.deepEqual([1, 3, 4].map(borrowDepositMode), ["authorization", "authorization", "refundable_charge"]);
    assert.equal(pricingBandsPayload().borrowDeposit.maxHeldDays, 3);
  } finally {
    setHoldsEnabledForTests(null);
  }
  assert.equal(holdsEnabled(), false);
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.throws(() => setHoldsEnabledForTests(true), /for tests only/);
  } finally {
    if (before === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before;
  }
});
