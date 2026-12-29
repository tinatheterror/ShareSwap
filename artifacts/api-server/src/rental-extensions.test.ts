import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db, extensionRequests, itemRequests, items, messages, notifications, pool, rentalPayouts, requestLifecycleEvents, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { registerRoutes } from "./routes/routes.js";
import { ensureCancellationRecord, ensureJobSwitchesTable, ensurePaidExtensionColumns, ensureScheduledJobRunsTable } from "./startup-migrations.js";
import { autoDeclineExpiredExtensions, extensionDeadline, extensionPriceLine, extensionQuote } from "./rental-extensions.js";
import { processingFeeFor, setHoldsEnabledForTests } from "./deposit-bands.js";
import { releaseStrandedRentalPayouts } from "./rental-payout-service.js";
import { upfrontRefundTargets } from "./request-refunds.js";

const CLOCK = new Date("2026-10-03T19:00:00.000Z");
const UNIQUE = `rental-extensions-${Date.now()}`;
const PASSWORD = "ReturnRequested!42";
const requestIds: number[] = [];
const itemIds: number[] = [];
const userIds: number[] = [];

/** A Stripe stand-in that records every charge; `declineNext` makes the next charges fail like a declined card. */
const charges: { params: any; options: any }[] = [];
let declineCharges = false;
const stripeStub = {
  paymentIntents: {
    create: async (params: any, options: any) => {
      charges.push({ params, options });
      if (declineCharges) throw Object.assign(new Error("Your card was declined."), { type: "StripeCardError", code: "card_declined", statusCode: 402 });
      return { id: `pi_ext_${charges.length}`, status: "succeeded" };
    },
    retrieve: async (id: string) => ({ id, customer: "cus_x", payment_method: "pm_x" }),
    cancel: async (id: string) => ({ id, status: "canceled" }),
  },
  refunds: { create: async () => ({ id: "re_1" }) },
};
let baseUrl: string;
let closeServer: () => Promise<void>;
let owner: TestClient;
let renter: TestClient;
let ownerId: number;
let renterId: number;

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

const WEEKLY = "70.00"; // $10 a day
async function rentalInProgress(opts: { type?: "RENT" | "BORROW"; end?: string; request?: Partial<typeof itemRequests.$inferInsert>; item?: Partial<typeof items.$inferInsert> } = {}) {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-item-${itemIds.length}`, description: "Extension test item", conditionRating: 4, photos: [],
    isLendable: true, isRentable: true, isSwappable: false, isGift: false, isAvailable: false, replacementValue: 300,
    securityDeposit: "30.00", dollarsPrice: WEEKLY, lendingDuration: 7, shareCoinsReward: "0", shareCoinPrice: "7.00", ...opts.item,
  }).returning({ id: items.id, name: items.name });
  itemIds.push(item.id);
  const end = new Date(opts.end ?? "2026-10-05T19:00:00.000Z");
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId: renterId, requestType: opts.type ?? "RENT", status: "IN_PROGRESS",
    startDate: new Date("2026-10-01T19:00:00.000Z"), endDate: end, returnDeadlineAt: end, overdueStage: "ACTIVE",
    depositMethod: "in_app", paymentCurrency: "cad", depositPaymentIntentId: "pi_deposit", depositMode: "refundable_charge", handoffConfirmedAt: new Date("2026-10-01T19:00:00.000Z"),
    ...opts.request,
  }).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return { id: request.id, itemId: item.id, itemName: item.name, end };
}
const load = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];
const exts = (requestId: number) => db.select().from(extensionRequests).where(eq(extensionRequests.requestId, requestId));
const payouts = (requestId: number) => db.select().from(rentalPayouts).where(eq(rentalPayouts.requestId, requestId));
const noteFor = async (userId: number, requestId: number, type: string) =>
  (await db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.requestId, requestId), eq(notifications.type, type))))[0];
const ask = async (requestId: number, days = 2) => {
  const res = await renter.post(`/api/requests/${requestId}/extension`, { days });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as { id: number };
};
const total = (days: number) => { const q = extensionQuote({ replacementValue: 300, category: null, securityDeposit: "30.00", dollarsPrice: WEEKLY }, days)!; return q; };

before(async () => {
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  await ensureCancellationRecord();
  await ensurePaidExtensionColumns();
  const password = await hashPassword(PASSWORD);
  const created = await db.insert(users).values(["owner", "renter"].map((role) => ({
    username: `${UNIQUE}-${role}`, password, emailVerified: true, trustScore: 80, reputationLevel: "Neighbour", shareCoins: "50.00",
    ...(role === "renter" ? { stripeCustomerId: "cus_renter", stripePaymentMethodId: "pm_renter" } : {}),
  }))).returning({ id: users.id, username: users.username });
  userIds.push(...created.map((u) => u.id));
  [ownerId, renterId] = [created[0].id, created[1].id];
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  const server = registerRoutes(app, { startBackgroundJobs: false, now: () => CLOCK, stripe: stripeStub as any });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  owner = new TestClient();
  renter = new TestClient();
  await owner.login(created[0].username);
  await renter.login(created[1].username);
});

after(async () => {
  setHoldsEnabledForTests(null);
  try {
    if (requestIds.length) {
      await pool.query("DELETE FROM wallet_transactions WHERE request_id = ANY($1::int[]) OR user_id = ANY($2::int[])", [requestIds, userIds]).catch(() => undefined);
      await db.delete(extensionRequests).where(inArray(extensionRequests.requestId, requestIds));
      await db.delete(rentalPayouts).where(inArray(rentalPayouts.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
    }
    if (userIds.length) {
      const refs = await pool.query<{ table_name: string; column_name: string }>(`
        SELECT kcu.table_name, kcu.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
        JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
        WHERE tc.constraint_type = 'FOREIGN KEY' AND ccu.table_name = 'users' AND tc.table_schema = 'public'`);
      for (const t of ["wallet_transactions"]) await pool.query(`DELETE FROM ${t} WHERE user_id = ANY($1::int[])`, [userIds]).catch(() => undefined);
      if (requestIds.length) await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
      if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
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

test("the price is the daily rate x the extra days plus the usual processing fee, and the sheet line says so", () => {
  const q = total(2);
  assert.equal(q.dailyRate, 10);
  assert.equal(q.rentalAmount, 20);
  assert.equal(q.processingFee, Math.round(processingFeeFor(20) * 100) / 100);
  assert.equal(q.total, Math.round((20 + q.processingFee) * 100) / 100);
  assert.equal(extensionPriceLine(q), `2 extra days: $20 + $${q.processingFee.toFixed(2)} fee. You'll only be charged if the owner accepts.`);
  assert.match(extensionPriceLine(total(1)), /^1 extra day: \$10 \+/);
});

test("the quote route prices 1-3 days for a rental and says a borrow is free", async () => {
  const rent = await rentalInProgress();
  const res = await renter.get(`/api/requests/${rent.id}/extension-quote`);
  const body = (await res.json()) as { paid: boolean; quotes: { days: number; rentalAmount: number }[] };
  assert.equal(body.paid, true);
  assert.deepEqual(body.quotes.map((q) => [q.days, q.rentalAmount]), [[1, 10], [2, 20], [3, 30]]);
  const borrow = await rentalInProgress({ type: "BORROW" });
  const free = (await (await renter.get(`/api/requests/${borrow.id}/extension-quote`)).json()) as { paid: boolean; quotes: unknown[] };
  assert.deepEqual(free, { paid: false, quotes: [] });
});

test("a rental extension request stores its price; the owner's chat card carries the amount", async () => {
  const rent = await rentalInProgress();
  const ext = await ask(rent.id, 2);
  const [row] = await exts(rent.id);
  assert.equal(row.id, ext.id);
  assert.equal(Number(row.rentalAmount), 20);
  assert.equal(Number(row.processingFee), total(2).processingFee);
  const [event] = await db.select().from(messages).where(and(eq(messages.requestId, rent.id), eq(messages.receiverId, ownerId)));
  const meta = event.metadata as Record<string, unknown>;
  assert.equal(meta.eventType, "extension_requested");
  assert.equal(meta.amount, 20);
  assert.equal(meta.processingFee, total(2).processingFee);
  assert.equal(charges.length, 0, "asking charges nothing");
});

test("accepting charges the renter's saved card, moves the date, and adds the amount to the owner's payout", async () => {
  charges.length = 0;
  const rent = await rentalInProgress();
  await ask(rent.id, 2);
  const res = await owner.post(`/api/requests/${rent.id}/extension/respond`, { action: "accept" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(charges.length, 1);
  assert.equal(charges[0].params.amount, Math.round(total(2).total * 100));
  assert.equal(charges[0].params.customer, "cus_renter");
  assert.equal(charges[0].params.off_session, true);
  assert.match(charges[0].options.idempotencyKey, /^extension-charge-\d+-1$/);
  const after = await load(rent.id);
  assert.equal(after.endDate!.toISOString(), "2026-10-07T19:00:00.000Z");
  assert.equal(after.returnDeadlineAt!.toISOString(), "2026-10-07T19:00:00.000Z");
  const [extRow] = await exts(rent.id);
  assert.equal(extRow.status, "accepted");
  assert.equal(extRow.paymentStatus, "charged");
  const rows = await payouts(rent.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "extension");
  assert.equal(rows[0].status, "held");
  assert.equal(Number(rows[0].rentalAmount), 20);
  assert.equal(Number(rows[0].platformFee), 0, "no platform fee before June 2027, the same rule as the rental");
  assert.equal(Number(rows[0].netAmount), 20);
  assert.equal(rows[0].stripePaymentIntentId, "pi_ext_1");
  assert.ok(await noteFor(renterId, rent.id, "extension_accepted"));
  const again = await owner.post(`/api/requests/${rent.id}/extension/respond`, { action: "accept" });
  assert.equal(again.status, 404);
  assert.equal(charges.length, 1, "a second accept charges nobody");
});

test("a failed payment keeps the date, tells both, and the renter can retry", async () => {
  charges.length = 0;
  declineCharges = true;
  const rent = await rentalInProgress();
  await ask(rent.id, 1);
  const res = await owner.post(`/api/requests/${rent.id}/extension/respond`, { action: "accept" });
  assert.equal(res.status, 402);
  assert.equal(((await res.json()) as { error: string }).error, "Payment failed. Extension not applied.");
  assert.equal((await load(rent.id)).endDate!.toISOString(), rent.end.toISOString());
  const [failed] = await exts(rent.id);
  assert.equal(failed.status, "payment_failed");
  assert.equal(failed.paymentStatus, "failed");
  assert.equal((await payouts(rent.id)).length, 0);
  assert.match((await noteFor(renterId, rent.id, "extension_payment_failed")).message, /^Payment failed\. Extension not applied\./);
  assert.match((await noteFor(ownerId, rent.id, "extension_payment_failed")).message, /^Payment failed, return date unchanged/);

  assert.equal((await owner.post(`/api/requests/${rent.id}/extension/retry-payment`)).status, 403, "only the renter retries");
  declineCharges = false;
  const retry = await renter.post(`/api/requests/${rent.id}/extension/retry-payment`);
  assert.equal(retry.status, 200, await retry.clone().text());
  assert.match(charges.at(-1)!.options.idempotencyKey, /-2$/, "a new attempt is a new charge key");
  assert.equal((await load(rent.id)).endDate!.toISOString(), "2026-10-06T19:00:00.000Z");
  assert.equal((await exts(rent.id))[0].status, "accepted");
  assert.equal((await payouts(rent.id)).length, 1);
});

test("a borrow extension stays free: no charge, no payout, the date moves", async () => {
  charges.length = 0;
  const borrow = await rentalInProgress({ type: "BORROW" });
  await ask(borrow.id, 3);
  const [row] = await exts(borrow.id);
  assert.equal(row.rentalAmount, null);
  const res = await owner.post(`/api/requests/${borrow.id}/extension/respond`, { action: "accept" });
  assert.equal(res.status, 200);
  assert.equal(charges.length, 0);
  assert.equal((await payouts(borrow.id)).length, 0);
  assert.equal((await load(borrow.id)).endDate!.toISOString(), "2026-10-08T19:00:00.000Z");
});

test("declining a rental extension charges nothing", async () => {
  charges.length = 0;
  const rent = await rentalInProgress();
  await ask(rent.id, 2);
  assert.equal((await owner.post(`/api/requests/${rent.id}/extension/respond`, { action: "decline" })).status, 200);
  assert.equal(charges.length, 0);
  assert.equal((await load(rent.id)).endDate!.toISOString(), rent.end.toISOString());
});

test("unanswered requests are declined at the return deadline they were asked before (and the overdue 'one more day' request is not)", async () => {
  const rent = await rentalInProgress({ end: "2026-10-02T19:00:00.000Z" });
  const before = new Date("2026-10-01T19:00:00.000Z");
  const [unanswered] = await db.insert(extensionRequests).values({
    requestId: rent.id, borrowerId: renterId, ownerId, requestedEndDate: new Date("2026-10-04T19:00:00.000Z"), previousEndDate: rent.end,
    status: "pending", message: "+2d", rentalAmount: "20.00", processingFee: "1.15", createdAt: before,
  }).returning();
  const late = await rentalInProgress({ end: "2026-10-02T19:00:00.000Z" });
  const [afterDeadline] = await db.insert(extensionRequests).values({
    requestId: late.id, borrowerId: renterId, ownerId, requestedEndDate: new Date("2026-10-03T19:00:00.000Z"), previousEndDate: late.end,
    status: "pending", message: "+1d", rentalAmount: "10.00", processingFee: "0.60", createdAt: new Date("2026-10-02T21:00:00.000Z"),
  }).returning();
  const run = await autoDeclineExpiredExtensions(CLOCK);
  assert.ok(run.declined >= 1);
  const [a] = await db.select().from(extensionRequests).where(eq(extensionRequests.id, unanswered.id));
  const [b] = await db.select().from(extensionRequests).where(eq(extensionRequests.id, afterDeadline.id));
  assert.equal(a.status, "declined");
  assert.equal(b.status, "pending");
  assert.equal((await load(rent.id)).endDate!.toISOString(), rent.end.toISOString());
  assert.match((await noteFor(renterId, rent.id, "extension_declined")).message, /not answered before the return date.*not charged/);
  assert.ok(await noteFor(ownerId, rent.id, "extension_declined"));
  assert.equal((await autoDeclineExpiredExtensions(CLOCK)).deliveries.filter((d) => d.notification?.requestId === rent.id).length, 0, "once");
});

test("the server's timer and the scheduled script running together decline an extension once and tell each person once", async () => {
  const rent = await rentalInProgress({ end: "2026-10-02T19:00:00.000Z" });
  await db.insert(extensionRequests).values({
    requestId: rent.id, borrowerId: renterId, ownerId, requestedEndDate: new Date("2026-10-04T19:00:00.000Z"), previousEndDate: rent.end,
    status: "pending", message: "+2d", rentalAmount: "20.00", processingFee: "1.15", createdAt: new Date("2026-10-01T19:00:00.000Z"),
  });
  const [a, b] = await Promise.all([autoDeclineExpiredExtensions(CLOCK), autoDeclineExpiredExtensions(CLOCK)]);
  const mine = [...a.deliveries, ...b.deliveries].filter((d) => d.notification?.requestId === rent.id);
  assert.equal(mine.length, 2, "one message for the renter and one for the owner, not four");
  assert.equal(a.failed + b.failed, 0);
});

test("the protection review flag is skipped when holds are off, and set when they are on", async () => {
  const hold = { depositMode: "authorization", depositAuthorizationExpiresAt: new Date("2026-10-05T00:00:00.000Z"), depositRenewalStatus: "none" } as const;
  setHoldsEnabledForTests(false);
  const off = await rentalInProgress({ type: "BORROW", request: hold });
  await ask(off.id, 2);
  assert.equal((await owner.post(`/api/requests/${off.id}/extension/respond`, { action: "accept" })).status, 200);
  assert.equal((await load(off.id)).depositRenewalStatus, "none");
  assert.equal((await exts(off.id))[0].depositProtectionReviewRequired, false);
  setHoldsEnabledForTests(true);
  const on = await rentalInProgress({ type: "BORROW", request: hold });
  await ask(on.id, 2);
  assert.equal((await owner.post(`/api/requests/${on.id}/extension/respond`, { action: "accept" })).status, 200);
  assert.equal((await load(on.id)).depositRenewalStatus, "protection_review_required");
  assert.equal((await exts(on.id))[0].depositProtectionReviewRequired, true);
  setHoldsEnabledForTests(null);
});

test("an applied extension charge is not a refund target; the rental's own payout still is", async () => {
  const rent = await rentalInProgress();
  await db.insert(rentalPayouts).values([
    { userId: ownerId, requestId: rent.id, amount: "70.00", rentalAmount: "70.00", netAmount: "70.00", status: "held", kind: "rental", stripePaymentIntentId: "pi_rental_main" },
    { userId: ownerId, requestId: rent.id, amount: "20.00", rentalAmount: "20.00", netAmount: "20.00", status: "held", kind: "extension", stripePaymentIntentId: "pi_extension_1" },
  ]);
  const targets = await upfrontRefundTargets(await load(rent.id) as any, ["held", "released"]);
  assert.deepEqual(targets.map((t) => t.stripeId), ["pi_rental_main"]);
});

test("the extension earnings are released on the same hold as the rental, each on its own", async () => {
  const rent = await rentalInProgress();
  const old = new Date(CLOCK.getTime() - 10 * 86_400_000);
  await db.update(users).set({ pendingRentalBalance: "90.00", rentalBalance: "0.00" }).where(eq(users.id, ownerId));
  await db.insert(rentalPayouts).values([
    { userId: ownerId, requestId: rent.id, amount: "70.00", rentalAmount: "70.00", netAmount: "70.00", status: "held", kind: "rental", createdAt: old },
    { userId: ownerId, requestId: rent.id, amount: "20.00", rentalAmount: "20.00", netAmount: "20.00", status: "held", kind: "extension", createdAt: old },
  ]);
  const run = await releaseStrandedRentalPayouts({ onlyRequestIds: [rent.id], now: CLOCK });
  assert.equal(run.found, 2);
  assert.equal(run.released, 2);
  assert.deepEqual((await payouts(rent.id)).map((p) => p.status), ["released", "released"]);
  const [o] = await db.select({ b: users.rentalBalance }).from(users).where(eq(users.id, ownerId));
  assert.equal(Number(o.b), 90);
});

test("a rental can only be extended before its return deadline: a late request is rejected and nothing is stored or charged", async () => {
  charges.length = 0;
  const rent = await rentalInProgress({ end: "2026-10-01T19:00:00.000Z", request: { overdueStage: "OVERDUE" } });
  const res = await renter.post(`/api/requests/${rent.id}/extension`, { days: 1 });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "A rental can only be extended before its return deadline.");
  assert.equal((await exts(rent.id)).length, 0);
  assert.equal(charges.length, 0);
  // Exactly at the deadline counts as due.
  const atDeadline = await rentalInProgress({ end: CLOCK.toISOString() });
  assert.equal((await renter.post(`/api/requests/${atDeadline.id}/extension`, { days: 1 })).status, 400);
});

test("a rental's extension deadline is returnDeadlineAt, falling back to the end date (the rule the apps use for 'Need more time?')", async () => {
  charges.length = 0;
  // The return deadline has passed but the end date has not: the request is rejected, as the apps hide the button.
  const pastDeadline = await rentalInProgress({ end: "2026-10-06T19:00:00.000Z", request: { returnDeadlineAt: new Date("2026-10-02T19:00:00.000Z") } });
  const rejected = await renter.post(`/api/requests/${pastDeadline.id}/extension`, { days: 1 });
  assert.equal(rejected.status, 400);
  assert.equal(((await rejected.json()) as { error: string }).error, "A rental can only be extended before its return deadline.");
  assert.equal((await exts(pastDeadline.id)).length, 0);
  // The end date has passed but the return deadline has not: the request is accepted, and counts from the deadline.
  const deadline = new Date("2026-10-05T19:00:00.000Z");
  const beforeDeadline = await rentalInProgress({ end: "2026-10-02T19:00:00.000Z", request: { returnDeadlineAt: deadline } });
  const ok = await renter.post(`/api/requests/${beforeDeadline.id}/extension`, { days: 2 });
  assert.equal(ok.status, 200);
  const [row] = await exts(beforeDeadline.id);
  assert.equal(row.previousEndDate!.toISOString(), deadline.toISOString());
  assert.equal(row.requestedEndDate.toISOString(), "2026-10-07T19:00:00.000Z");
  // No return deadline: the end date decides.
  const noDeadline = await rentalInProgress({ end: "2026-10-02T19:00:00.000Z", request: { returnDeadlineAt: null } });
  assert.equal((await renter.post(`/api/requests/${noDeadline.id}/extension`, { days: 1 })).status, 400);
  assert.equal(charges.length, 0);
});

test("a rental extension asked for in time but accepted after the deadline is not accepted (and so not charged)", async () => {
  charges.length = 0;
  const rent = await rentalInProgress({ end: "2026-10-04T19:00:00.000Z" });
  const [row] = await db.insert(extensionRequests).values({
    requestId: rent.id, borrowerId: renterId, ownerId, requestedEndDate: new Date("2026-10-05T19:00:00.000Z"), previousEndDate: new Date("2026-10-02T19:00:00.000Z"),
    status: "pending", message: "+1d", rentalAmount: "10.00", processingFee: "0.60", createdAt: new Date("2026-10-01T19:00:00.000Z"),
  }).returning();
  const res = await owner.post(`/api/requests/${rent.id}/extension/respond`, { action: "accept" });
  assert.equal(res.status, 400);
  assert.equal(charges.length, 0);
  assert.equal((await load(rent.id)).endDate!.toISOString(), "2026-10-04T19:00:00.000Z");
  assert.equal((await db.select().from(extensionRequests).where(eq(extensionRequests.id, row.id)))[0].status, "pending");
});

test("a borrow can be extended after the due time: free, and the new date is now + the chosen days (never in the past)", async () => {
  charges.length = 0;
  const borrow = await rentalInProgress({ type: "BORROW", end: "2026-09-28T19:00:00.000Z", request: { overdueStage: "OVERDUE" } });
  await ask(borrow.id, 2);
  const [row] = await exts(borrow.id);
  assert.equal(row.requestedEndDate.toISOString(), "2026-10-05T19:00:00.000Z"); // CLOCK (Oct 3, 19:00) + 2 days, not Sep 28 + 2
  assert.equal(row.rentalAmount, null);
  assert.equal((await owner.post(`/api/requests/${borrow.id}/extension/respond`, { action: "accept" })).status, 200);
  assert.equal(charges.length, 0);
  assert.equal((await payouts(borrow.id)).length, 0);
  const after = await load(borrow.id);
  assert.equal(after.endDate!.toISOString(), "2026-10-05T19:00:00.000Z");
  assert.ok(after.endDate!.getTime() > CLOCK.getTime());
  // Before the due time it still counts from the due date.
  const early = await rentalInProgress({ type: "BORROW", end: "2026-10-05T19:00:00.000Z" });
  await ask(early.id, 1);
  assert.equal((await exts(early.id))[0].requestedEndDate.toISOString(), "2026-10-06T19:00:00.000Z");
});

test("a (borrow) request sent after the return deadline is declined when the owner has not answered within 24 hours", async () => {
  const mk = async (createdAt: string, extra: Partial<typeof extensionRequests.$inferInsert> = {}) => {
    const rent = await rentalInProgress({ end: "2026-10-01T19:00:00.000Z", request: { overdueStage: "OVERDUE" } });
    const [row] = await db.insert(extensionRequests).values({
      requestId: rent.id, borrowerId: renterId, ownerId, requestedEndDate: new Date("2026-10-02T19:00:00.000Z"), previousEndDate: rent.end,
      status: "pending", message: "+1d", rentalAmount: "10.00", processingFee: "0.60", createdAt: new Date(createdAt), ...extra,
    }).returning();
    return { rent, row };
  };
  const fresh = await mk("2026-10-02T21:00:00.000Z"); // 22h old at CLOCK
  const stale = await mk("2026-10-02T18:00:00.000Z"); // 25h old
  const unpaid = await mk("2026-10-02T10:00:00.000Z", { status: "payment_failed", respondedAt: new Date("2026-10-02T17:00:00.000Z") }); // failed 26h ago
  await autoDeclineExpiredExtensions(CLOCK);
  const status = async (id: number) => (await db.select().from(extensionRequests).where(eq(extensionRequests.id, id)))[0].status;
  assert.equal(await status(fresh.row.id), "pending");
  assert.equal(await status(stale.row.id), "declined");
  assert.equal(await status(unpaid.row.id), "declined");
  assert.match((await noteFor(renterId, stale.rent.id, "extension_declined")).message, /not answered within 24 hours.*not charged/);
  assert.equal((await load(stale.rent.id)).endDate!.toISOString(), stale.rent.end.toISOString());
});

test("extensionDeadline: a rental counts from returnDeadlineAt then the end date; a borrow from its end date", () => {
  const end = new Date("2026-10-04T19:00:00.000Z");
  const due = new Date("2026-10-06T19:00:00.000Z");
  assert.equal(extensionDeadline({ requestType: "RENT", endDate: end, returnDeadlineAt: due }), due);
  assert.equal(extensionDeadline({ requestType: "RENT", endDate: end, returnDeadlineAt: null }), end);
  assert.equal(extensionDeadline({ requestType: "BORROW", endDate: end, returnDeadlineAt: due }), end);
  assert.equal(extensionDeadline({ requestType: "RENT", endDate: null, returnDeadlineAt: null }), null);
});
