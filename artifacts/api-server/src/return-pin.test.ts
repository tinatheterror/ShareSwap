import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db, depositSettlementOperations, evidenceUploads, itemRequests, items, messages, notifications, pool, requestLifecycleEvents, returnPins, securityClaims, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { registerRoutes, type ScheduledJobRunners } from "./routes/routes.js";
import { ensureCancellationRecord, ensureJobSwitchesTable, ensureReturnPinsTable, ensureScheduledJobRunsTable } from "./startup-migrations.js";
import { findStuckReturnPinRefunds, formatReportBy, returnPinState, usesReturnPin } from "./return-pin.js";

// The Return PIN (return-pin.ts): the owner is given a 4-digit PIN at pickup, the borrower types it to hand the item back, and an in-app deposit
// is refunded when the owner confirms or by itself 48 hours later unless a claim is open. The PIN lives in its own table and never reaches the borrower.

const UNIQUE = `return-pin-${Date.now()}`;
const PASSWORD = "ReturnPin!4242";
const PIN = "7391";
const HOUR = 3_600_000;
const T0 = new Date("2026-10-03T19:00:00.000Z");
let clock = T0;
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
const uploadTokens: string[] = [];
let ownerId: number;
let borrowerId: number;
let strangerId: number;
let baseUrl: string;
let closeServer: () => Promise<void>;
let jobs: ScheduledJobRunners;
let owner: Client, borrower: Client, stranger: Client;

/** Everything the server logs while a test runs: the PIN must never be in it. */
const logged: string[] = [];
const realConsole = { log: console.log, error: console.error, warn: console.warn, info: console.info };
for (const level of ["log", "error", "warn", "info"] as const) {
  (console as any)[level] = (...args: unknown[]) => { logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); };
}

/** A Stripe stand-in for a refundable-charge deposit: one refund per idempotency key, and a switch that makes refunds fail. */
const refundCalls: { params: any; options: any }[] = [];
let failRefunds = false;
const refundsByKey = new Map<string, any>();
const intents = new Map<string, any>();
const stripeStub = {
  paymentIntents: {
    retrieve: async (id: string) => intents.get(id) ?? { id, status: "succeeded", amount: 10_000, amount_received: 10_000, capture_method: "automatic" },
    cancel: async (id: string) => ({ id, status: "canceled" }),
    create: async () => { throw new Error("a return must never create a payment"); },
    capture: async () => { throw new Error("a return must never capture"); },
  },
  refunds: {
    list: async (params: any) => ({ data: [...refundsByKey.values()].filter((r) => r.payment_intent === params.payment_intent), has_more: false }),
    create: async (params: any, options: any = {}) => {
      if (failRefunds) throw new Error("stripe unavailable");
      refundCalls.push({ params, options });
      const prior = options.idempotencyKey ? refundsByKey.get(options.idempotencyKey) : undefined;
      if (prior) return prior;
      const refund = { id: `re_pin_${refundCalls.length}`, payment_intent: params.payment_intent, amount: params.amount, status: "succeeded", metadata: params.metadata ?? {} };
      if (options.idempotencyKey) refundsByKey.set(options.idempotencyKey, refund);
      return refund;
    },
    retrieve: async (id: string) => ({ id, balance_transaction: { fee: 0 } }),
  },
};

class Client {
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
      const i = pair.indexOf("=");
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return response;
  }
  post(path: string, body: unknown = {}) { return this.request(path, { method: "POST", body: JSON.stringify(body) }); }
  get(path: string) { return this.request(path); }
  async login(username: string) {
    assert.equal((await this.request("/api/login", { method: "POST", body: JSON.stringify({ username, password: PASSWORD }) })).status, 200);
    this.csrfToken = ((await (await this.request("/api/csrf-token")).json()) as { csrfToken: string }).csrfToken;
    return this;
  }
}

let seq = 0;
async function newRequest(opts: { status?: string; inPerson?: boolean; end?: Date; pin?: boolean; entered?: boolean; enteredAt?: Date; request?: Partial<typeof itemRequests.$inferInsert> } = {}) {
  seq += 1;
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-item-${seq}`, description: "Return PIN test item", conditionRating: 4, photos: [], isLendable: true, isAvailable: false,
    replacementValue: 300, shareCoinsReward: "0", shareCoinPrice: "0",
  }).returning({ id: items.id, name: items.name });
  itemIds.push(item.id);
  const end = opts.end ?? new Date(T0.getTime() + 24 * HOUR);
  const intentId = `pi_pin_${UNIQUE}_${seq}`;
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId: borrowerId, requestType: "BORROW", status: opts.status ?? "IN_PROGRESS",
    startDate: new Date(T0.getTime() - 24 * HOUR), endDate: end, returnDeadlineAt: end, overdueStage: "ACTIVE",
    trustDepositAmount: "100.00", depositStatus: "SECURED_REFUNDABLE", depositMode: "refundable_charge", depositMethod: opts.inPerson ? "in_person" : "in_app",
    depositPaymentIntentId: opts.inPerson ? null : intentId, paymentCurrency: "cad", handoffConfirmedAt: new Date(T0.getTime() - 24 * HOUR),
    ...opts.request,
  }).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  if (opts.pin !== false) {
    await db.insert(returnPins).values({ requestId: request.id, pin: PIN, ...(opts.entered ? { enteredAt: opts.enteredAt ?? T0, refundDueAt: new Date((opts.enteredAt ?? T0).getTime() + 48 * HOUR) } : {}) });
  }
  return { id: request.id, itemId: item.id, itemName: item.name, intentId };
}
const load = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];
const pinRow = async (id: number) => (await db.select().from(returnPins).where(eq(returnPins.requestId, id)))[0];
const notes = (userId: number, requestId: number, type?: string) =>
  db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.requestId, requestId), ...(type ? [eq(notifications.type, type)] : [])));
const claimOn = (requestId: number, status = "OPEN") =>
  db.insert(securityClaims).values({ requestId, ownerId, borrowerId, claimType: "damage", reason: "Cracked", evidence: ["x"], requestedAmount: "50.00", status }).returning({ id: securityClaims.id });
const withEnv = async <T>(vars: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> => {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  try { return await run(); } finally { for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v)); }
};
const enter = (client: Client, id: number, pin: string) => client.post(`/api/requests/${id}/return-pin/verify`, { pin });
const wrongPin = (n: number) => String(1000 + n).padStart(4, "0") === PIN ? "0000" : String(1000 + n);
async function ownerPhoto() {
  const token = `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(32, "0").slice(0, 32);
  uploadTokens.push(token);
  await db.insert(evidenceUploads).values({ token, storageKey: `test-${token}`, contentType: "image/jpeg", userId: ownerId, purpose: "return_dispute" });
  return `/api/private-files/${token}`;
}
/** Runs the timer for just these requests, so one test never refunds (or fails on) another test's rows in the shared database. */
const runTimer = (...ids: number[]) => jobs.runReturnPinRelease("live", () => {}, { onlyRequestIds: ids });

before(async () => {
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  await ensureCancellationRecord();
  await ensureReturnPinsTable();
  const password = await hashPassword(PASSWORD);
  const created = await db.insert(users).values(["owner", "borrower", "stranger"].map((role) => ({
    username: `${UNIQUE}-${role}`, displayName: role === "borrower" ? "Bella Borrower" : role, password, emailVerified: true, trustScore: 80, reputationLevel: "Neighbour",
  }))).returning({ id: users.id });
  userIds.push(...created.map((u) => u.id));
  [ownerId, borrowerId, strangerId] = created.map((u) => u.id);
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  const server = registerRoutes(app, { startBackgroundJobs: false, now: () => clock, stripe: stripeStub as any, onScheduledJobs: (j) => { jobs = j; } });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  owner = await new Client().login(`${UNIQUE}-owner`);
  borrower = await new Client().login(`${UNIQUE}-borrower`);
  stranger = await new Client().login(`${UNIQUE}-stranger`);
});

after(async () => {
  Object.assign(console, realConsole);
  if (process.env.DEBUG_PIN) for (const line of logged) if (/return-pin|return-recovery|error/i.test(line)) console.log("LOG:", line.slice(0, 300));
  try {
    if (requestIds.length) {
      await pool.query("DELETE FROM reputation_activities WHERE request_id = ANY($1::int[])", [requestIds]).catch(() => undefined);
      await db.delete(depositSettlementOperations).where(inArray(depositSettlementOperations.requestId, requestIds));
      await db.delete(securityClaims).where(inArray(securityClaims.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
    }
    if (uploadTokens.length) await db.delete(evidenceUploads).where(inArray(evidenceUploads.token, uploadTokens));
    if (userIds.length) {
      await pool.query("DELETE FROM user_achievements WHERE user_id = ANY($1::int[])", [userIds]).catch(() => undefined);
      await pool.query("DELETE FROM share_coins_transactions WHERE user_id = ANY($1::int[])", [userIds]).catch(() => undefined);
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

test("the pickup makes the Return PIN, unless RETURN_PIN is off", async () => {
  for (const [label, env, expectPin] of [["on", undefined, true], ["off", "off", false]] as const) {
    const [item] = await db.insert(items).values({ ownerId, name: `${UNIQUE}-pickup-${label}`, description: "x", conditionRating: 4, photos: [], isAvailable: false, replacementValue: 100, shareCoinsReward: "0", shareCoinPrice: "0" }).returning({ id: items.id });
    itemIds.push(item.id);
    const [request] = await db.insert(itemRequests).values({
      itemId: item.id, requesterId: borrowerId, requestType: "BORROW", status: "DEPOSIT_CONFIRMED", acceptedAt: new Date(), handoffPin: "5555", pinExpiresAt: new Date(Date.now() + 24 * HOUR),
      startDate: new Date(T0.getTime() - 24 * HOUR), endDate: new Date(T0.getTime() + 24 * HOUR), depositMethod: "in_app", depositMode: "refundable_charge", trustDepositAmount: "100.00",
      depositPaymentIntentId: `pi_pickup_${label}_${UNIQUE}`, depositStatus: "SECURED_REFUNDABLE", paymentCurrency: "cad",
    }).returning({ id: itemRequests.id });
    requestIds.push(request.id);
    const res = await withEnv({ RETURN_PIN: env }, () => borrower.post(`/api/requests/${request.id}/verify-pin`, { pin: "5555" }));
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await load(request.id)).status, "IN_PROGRESS");
    assert.equal(!!(await pinRow(request.id)), expectPin, `a Return PIN is ${expectPin ? "made" : "not made"} when RETURN_PIN is ${label}`);
    if (expectPin) assert.match((await pinRow(request.id)).pin, /^\d{4}$/);
  }
});

test("only the owner is shown the PIN, only while the item is out; the borrower's answers never carry it", async () => {
  const r = await newRequest();
  const ownerView: any = await (await owner.get(`/api/requests/${r.id}/return-pin`)).json();
  assert.equal(ownerView.pin, PIN);
  assert.equal(ownerView.usesReturnPin, true);
  const borrowerRes = await borrower.get(`/api/requests/${r.id}/return-pin`);
  assert.equal(borrowerRes.status, 200);
  const borrowerText = await borrowerRes.text();
  assert.ok(!("pin" in JSON.parse(borrowerText)), "the borrower's answer has no pin key");
  assert.ok(!borrowerText.includes(PIN));
  assert.equal((await stranger.get(`/api/requests/${r.id}/return-pin`)).status, 403);
  assert.equal((await new Client().get(`/api/requests/${r.id}/return-pin`)).status, 401);

  // Every borrower-facing answer around a return, a wrong try and a right one, and everything written to the database or the log.
  const texts: string[] = [];
  const wrong = await enter(borrower, r.id, wrongPin(1));
  texts.push(await wrong.text());
  const right = await enter(borrower, r.id, PIN);
  assert.equal(right.status, 200);
  texts.push(await right.text());
  for (const path of [`/api/requests/${r.id}/return-pin`, "/api/requests", "/api/notifications", `/api/requests/${r.id}`]) texts.push(await (await borrower.get(path)).text());
  for (const text of texts) assert.ok(!text.includes(PIN), "the PIN is in no borrower response");
  const stored = JSON.stringify([await notes(borrowerId, r.id), await notes(ownerId, r.id), await db.select().from(messages).where(eq(messages.requestId, r.id))]);
  assert.ok(!stored.includes(PIN), "the PIN is in no notification or chat message");
  assert.ok(!logged.some((line) => line.includes(PIN)), "the PIN is in no log line");
  // Once typed, the owner's card is gone too.
  assert.ok(!("pin" in ((await (await owner.get(`/api/requests/${r.id}/return-pin`)).json()) as object)));
});

test("a right PIN marks the item returned at that moment, tells the owner once, and the borrower gets no new notification", async () => {
  const r = await newRequest();
  const res = await enter(borrower, r.id, PIN);
  assert.equal(res.status, 200);
  const body: any = await res.json();
  assert.equal(body.returned, true);
  assert.equal(body.reportBy, new Date(T0.getTime() + 48 * HOUR).toISOString());
  const request = await load(r.id);
  assert.equal(request.status, "RETURN_REQUESTED");
  assert.equal(request.actualReturnAt?.toISOString(), T0.toISOString());
  assert.equal(request.returnRequestedAt?.toISOString(), T0.toISOString());
  const ownerNotes = await notes(ownerId, r.id, "return_initiated");
  assert.equal(ownerNotes.length, 1);
  assert.ok(ownerNotes[0].message.includes(`Report any problem by ${formatReportBy(new Date(T0.getTime() + 48 * HOUR))}.`), ownerNotes[0].message);
  assert.ok(!/Bella|Borrower/.test(ownerNotes[0].message + ownerNotes[0].title), "no borrower name");
  assert.equal((await notes(borrowerId, r.id)).length, 0, "the borrower is sent nothing at this point");
  assert.equal((await db.select().from(messages).where(eq(messages.requestId, r.id))).length, 1);
  // Typing it again changes nothing and sends nothing.
  assert.equal((await enter(borrower, r.id, PIN)).status, 409);
  assert.equal((await notes(ownerId, r.id, "return_initiated")).length, 1);
  // The owner cannot use "not received", and a PIN request cannot be returned without it.
  assert.equal((await owner.post(`/api/requests/${r.id}/return-not-received`)).status, 409);
  assert.equal((await load(r.id)).status, "RETURN_REQUESTED");
});

test("only the borrower can type it, and a request without a PIN uses the old flow", async () => {
  const r = await newRequest();
  assert.equal((await enter(owner, r.id, PIN)).status, 403);
  assert.equal((await enter(stranger, r.id, PIN)).status, 403);
  assert.equal((await borrower.post(`/api/requests/${r.id}/return`)).status, 409, "marking it returned alone is refused while a PIN exists");
  assert.equal((await load(r.id)).status, "IN_PROGRESS");
  const old = await newRequest({ pin: false });
  assert.equal((await enter(borrower, old.id, PIN)).status, 409);
  assert.equal((await borrower.post(`/api/requests/${old.id}/return`)).status, 200, "no Return PIN: the old return flow, untouched");
  assert.equal((await load(old.id)).status, "RETURN_REQUESTED");
  assert.equal((await pinRow(old.id)), undefined);
  // With the switch off, an item not yet returned goes back to the old flow too; entering is refused.
  const later = await newRequest();
  await withEnv({ RETURN_PIN: "off" }, async () => {
    assert.equal((await enter(borrower, later.id, PIN)).status, 409);
    assert.equal((await borrower.post(`/api/requests/${later.id}/return`)).status, 200);
  });
  assert.equal(usesReturnPin({ enteredAt: null }, false), false);
  assert.equal(usesReturnPin({ enteredAt: new Date() }, false), true, "a return already waiting keeps using the PIN");
});

test("wrong tries: 5 lock it for 15 minutes, 10 in total lock it until support steps in", async () => {
  const r = await newRequest();
  for (let i = 1; i <= 4; i += 1) {
    const res = await enter(borrower, r.id, wrongPin(i));
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as any).attemptsRemaining, 5 - i);
  }
  const fifth = await enter(borrower, r.id, wrongPin(5));
  assert.equal(fifth.status, 429);
  assert.equal(((await fifth.json()) as any).minutesRemaining, 15);
  assert.equal((await enter(borrower, r.id, PIN)).status, 429, "even the right PIN waits out the lock");
  assert.equal((await load(r.id)).status, "IN_PROGRESS");
  const state: any = await (await borrower.get(`/api/requests/${r.id}/return-pin`)).json();
  assert.equal(state.locked, true);
  clock = new Date(clock.getTime() + 16 * 60_000);
  try {
    for (let i = 6; i <= 9; i += 1) assert.equal((await enter(borrower, r.id, wrongPin(i))).status, 400);
    const tenth = await enter(borrower, r.id, wrongPin(10));
    assert.equal(tenth.status, 423);
    const body: any = await tenth.json();
    assert.equal(body.supportLocked, true);
    assert.equal(body.supportEmail, "support@shareswap.app");
    clock = new Date(clock.getTime() + 24 * HOUR);
    const afterWait = await enter(borrower, r.id, PIN);
    assert.equal(afterWait.status, 423, "no waiting unlocks it; support completes the return");
    assert.equal((await load(r.id)).status, "IN_PROGRESS");
    assert.equal((await pinRow(r.id)).wrongTotal, 10);
  } finally {
    clock = T0;
  }
});

test("an in-person deposit: the PIN completes the return at once, with no deadline and no refund, and the owner can still rate it once", async () => {
  refundCalls.length = 0;
  const r = await newRequest({ inPerson: true });
  const res = await enter(borrower, r.id, PIN);
  assert.equal(res.status, 200);
  const body: any = await res.json();
  assert.equal(body.reportBy, null);
  assert.equal(body.completed, true);
  const request = await load(r.id);
  assert.ok(["COMPLETED", "COMPLETED_EARLY"].includes(request.status), request.status);
  assert.equal(request.returnConditionRating, null, "no automatic rating");
  assert.equal(refundCalls.length, 0);
  const ownerNote = (await notes(ownerId, r.id, "return_initiated"))[0];
  assert.ok(!ownerNote.message.includes("Report any problem"), "no deadline sentence for an in-person deposit");
  const state: any = await (await owner.get(`/api/requests/${r.id}/return-pin`)).json();
  assert.equal(state.reportBy, null);
  assert.equal(state.inPerson, true);
  const rated = await owner.post(`/api/requests/${r.id}/confirm-return`, { sameCondition: false, conditionRating: 4, conditionNotes: "Small scratch" });
  assert.equal(rated.status, 200, await rated.clone().text());
  assert.equal((await load(r.id)).returnConditionRating, 4);
  await owner.post(`/api/requests/${r.id}/confirm-return`, { sameCondition: true, conditionRating: 5 });
  assert.equal((await load(r.id)).returnConditionRating, 4, "the first rating stands");
  assert.equal((await load(r.id)).returnConditionNotes, "Small scratch");
});

test("the timer refunds once after 48 hours, writes no rating, and finishes returns whatever RETURN_PIN says", async () => {
  refundCalls.length = 0;
  const r = await newRequest();
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  clock = new Date(T0.getTime() + 47 * HOUR);
  try {
    assert.equal((await runTimer(r.id)).released, 0, "not before the 48 hours are over");
    assert.equal((await load(r.id)).status, "RETURN_REQUESTED");
    clock = new Date(T0.getTime() + 49 * HOUR);
    // Two timers at once, with the switch off: the deposit is refunded exactly once.
    const results = await withEnv({ RETURN_PIN: "off" }, () => Promise.all([runTimer(r.id), runTimer(r.id)]));
    assert.equal(results.reduce((n, x) => n + x.released, 0), 1);
    assert.equal(refundCalls.length, 1);
    assert.equal(refundCalls[0].params.amount, 10_000);
    const done = await load(r.id);
    assert.ok(["COMPLETED", "COMPLETED_EARLY"].includes(done.status), done.status);
    assert.equal(done.depositStatus, "released");
    assert.equal(done.returnConditionRating, null, "no automatic 5 stars");
    assert.equal((await runTimer(r.id)).checked, 0);
    assert.equal(refundCalls.length, 1);
    assert.equal((await notes(borrowerId, r.id, "return_confirmed")).length, 1);
  } finally {
    clock = T0;
  }
});

test("lateness goes by when the PIN was typed: an on-time return stays on time though the refund comes after the end date", async () => {
  const r = await newRequest({ end: new Date(T0.getTime() + 24 * HOUR) });
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  clock = new Date(T0.getTime() + 60 * HOUR); // two and a half days later: well past the end date
  try {
    assert.equal((await runTimer(r.id)).released, 1);
  } finally {
    clock = T0;
  }
  const activities = await pool.query("SELECT activity_type FROM reputation_activities WHERE request_id = $1 AND user_id = $2", [r.id, borrowerId]);
  assert.ok(activities.rows.length >= 1, "trust points were awarded");
  for (const row of activities.rows) assert.ok(!/late|overdue|critical|severe/.test(row.activity_type), `on time, not ${row.activity_type}`);
  assert.equal((await load(r.id)).actualReturnAt?.toISOString(), T0.toISOString());
  // And a PIN typed after the end date is late, whenever the refund happens.
  const late = await newRequest({ end: new Date(T0.getTime() - 3 * 24 * HOUR) });
  assert.equal((await enter(borrower, late.id, PIN)).status, 200);
  clock = new Date(T0.getTime() + 49 * HOUR);
  try { await runTimer(late.id); } finally { clock = T0; }
  const lateRows = await pool.query("SELECT activity_type FROM reputation_activities WHERE request_id = $1 AND user_id = $2", [late.id, borrowerId]);
  assert.ok(lateRows.rows.some((row) => /late/.test(row.activity_type)), JSON.stringify(lateRows.rows));
});

test("a claim stops the refund: nothing is refunded while one is open", async () => {
  refundCalls.length = 0;
  const r = await newRequest();
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  const [claim] = await claimOn(r.id);
  clock = new Date(T0.getTime() + 49 * HOUR);
  try {
    const result = await runTimer(r.id);
    assert.equal(result.released, 0);
    assert.equal(refundCalls.length, 0);
    assert.equal((await load(r.id)).status, "RETURN_REQUESTED");
    // Closed claims no longer hold it back.
    await db.update(securityClaims).set({ status: "REJECTED" }).where(eq(securityClaims.id, claim.id));
    assert.equal((await runTimer(r.id)).released, 1);
    assert.equal(refundCalls.length, 1);
  } finally {
    clock = T0;
  }
});

test("the owner can confirm early and the deposit is refunded at once; the timer then does nothing", async () => {
  refundCalls.length = 0;
  const r = await newRequest();
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  const res = await owner.post(`/api/requests/${r.id}/confirm-return`, { sameCondition: true, conditionRating: 5, conditionNotes: "" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(refundCalls.length, 1);
  assert.ok(["COMPLETED", "COMPLETED_EARLY"].includes((await load(r.id)).status));
  assert.equal((await load(r.id)).returnConditionRating, 5);
  clock = new Date(T0.getTime() + 49 * HOUR);
  try { await runTimer(r.id); } finally { clock = T0; }
  assert.equal(refundCalls.length, 1, "refunded once");
  // Reporting damage still needs a photo.
  const another = await newRequest();
  assert.equal((await enter(borrower, another.id, PIN)).status, 200);
  const noPhoto = await owner.post(`/api/requests/${another.id}/confirm-return`, { sameCondition: false, conditionRating: 1, conditionNotes: "Smashed", triggerDispute: true });
  assert.equal(noPhoto.status, 400);
  assert.equal((await load(another.id)).status, "RETURN_REQUESTED");
});

test("a damage report that cannot open its claim does not confirm the return or refund the deposit", async () => {
  refundCalls.length = 0;
  // A deposit hold that has already been released: there is nothing left to claim against.
  const r = await newRequest({ request: { depositMode: "authorization", depositStatus: "released" } });
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  const res = await owner.post(`/api/requests/${r.id}/confirm-return`, {
    triggerDispute: true, sameCondition: false, conditionRating: 1, conditionNotes: "Smashed", disputePhotoUrl: await ownerPhoto(),
  });
  assert.equal(res.status, 409);
  const body: any = await res.json();
  assert.match(body.error, /could not be opened/);
  assert.match(body.error, /Try again before/);
  const request = await load(r.id);
  assert.equal(request.status, "RETURN_REQUESTED");
  assert.equal(request.returnConfirmedAt, null);
  assert.equal(refundCalls.length, 0);
  assert.equal((await db.select().from(securityClaims).where(eq(securityClaims.requestId, r.id))).length, 0);
});

test("a failed refund keeps the return open, fails the run so the job alerts see it, and is retried safely", async () => {
  refundCalls.length = 0;
  const r = await newRequest();
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  clock = new Date(T0.getTime() + 49 * HOUR);
  try {
    failRefunds = true;
    await assert.rejects(runTimer(r.id), /Return PIN refund/);
    assert.equal((await load(r.id)).status, "RETURN_REQUESTED");
    assert.equal(refundCalls.length, 0);
    failRefunds = false;
    const retry = await runTimer(r.id);
    assert.equal(retry.released, 1);
    assert.equal(refundCalls.length, 1);
    assert.ok(["COMPLETED", "COMPLETED_EARLY"].includes((await load(r.id)).status));
    assert.equal((await runTimer(r.id)).released, 0);
    assert.equal(refundCalls.length, 1, "never refunded twice");
  } finally {
    failRefunds = false;
    clock = T0;
  }
});

test("the old 48-hour auto-confirm leaves a Return PIN return alone", async () => {
  const { runReturnAutoConfirmSweep } = await import("./return-auto-confirm.js");
  const r = await newRequest();
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  const result = await runReturnAutoConfirmSweep({ stripe: stripeStub, onCompleted: async () => undefined } as any, "dry-run", new Date(T0.getTime() + 72 * HOUR), { onlyRequestIds: [r.id], log: () => {}, push: async () => undefined } as any);
  assert.equal(result.checked, 0);
  assert.equal((await load(r.id)).status, "RETURN_REQUESTED");
});

test("a dispute stops the refund, and the job alerts can find a refund that is a day late", async () => {
  refundCalls.length = 0;
  const r = await newRequest();
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  // Reporting damage moves the request out of "return requested": the timer never touches it.
  await db.update(itemRequests).set({ status: "DISPUTED" }).where(eq(itemRequests.id, r.id));
  clock = new Date(T0.getTime() + 49 * HOUR);
  try {
    assert.equal((await runTimer(r.id)).checked, 0);
    assert.equal(refundCalls.length, 0);
  } finally {
    clock = T0;
  }
  const late = await newRequest({ status: "RETURN_REQUESTED", entered: true, enteredAt: new Date(T0.getTime() - 80 * HOUR) });
  const fresh = await newRequest({ status: "RETURN_REQUESTED", entered: true, enteredAt: new Date(T0.getTime() - 10 * HOUR) });
  const stuck = (await findStuckReturnPinRefunds(new Date(T0.getTime() - 24 * HOUR), 500)).map((x) => x.requestId);
  assert.ok(stuck.includes(late.id), "a refund due more than a day ago is reported");
  assert.ok(!stuck.includes(fresh.id) && !stuck.includes(r.id));
});

test("state and wording: the report-by text, and no deadline for an in-person deposit", () => {
  const row = { requestId: 1, pin: PIN, createdAt: T0, wrongSinceLock: 0, wrongTotal: 0, lockedUntil: null, supportLockedAt: null, enteredAt: T0, refundDueAt: new Date(T0.getTime() + 48 * HOUR) };
  const inApp = returnPinState({ row, role: "borrower", status: "RETURN_REQUESTED", depositMethod: "in_app", now: T0 });
  assert.equal(inApp.reportByText, formatReportBy(row.refundDueAt));
  assert.match(inApp.reportByText!, /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M P[SD]T$/);
  assert.equal(returnPinState({ row, role: "owner", status: "RETURN_REQUESTED", depositMethod: "in_person", now: T0 }).reportByText, null);
  assert.ok(!("pin" in returnPinState({ row: { ...row, enteredAt: null }, role: "borrower", status: "IN_PROGRESS", depositMethod: "in_app", now: T0 })));
});

const completeEvents = (requestId: number) => db.select().from(messages).where(and(eq(messages.requestId, requestId), eq(messages.messageType, "event")))
  .then((rows) => rows.filter((m) => (m.metadata as any)?.eventType === "return_complete"));

test("every normal return ends with one neutral 'Return complete' line, whatever the rating and whether or not the owner answered", async () => {
  refundCalls.length = 0;
  // Owner confirms with a Fair rating, the owner never answers (timer), and an in-person deposit.
  const confirmed = await newRequest();
  assert.equal((await enter(borrower, confirmed.id, PIN)).status, 200);
  assert.equal((await owner.post(`/api/requests/${confirmed.id}/confirm-return`, { sameCondition: true, conditionRating: 3, conditionNotes: "" })).status, 200);
  const silent = await newRequest();
  assert.equal((await enter(borrower, silent.id, PIN)).status, 200);
  clock = new Date(T0.getTime() + 49 * HOUR);
  try { assert.equal((await runTimer(silent.id)).released, 1); } finally { clock = T0; }
  const cash = await newRequest({ inPerson: true });
  assert.equal((await enter(borrower, cash.id, PIN)).status, 200);

  for (const [r, kind] of [[confirmed, "refunded"], [silent, "refunded"], [cash, "in_person"]] as const) {
    const events = await completeEvents(r.id);
    assert.equal(events.length, 1, `one chat line for request ${r.id}`);
    assert.equal(events[0].content, "✅ Return complete.", "the saved text is neutral, true for both people");
    assert.deepEqual(events[0].metadata, { eventType: "return_complete", returnDeposit: kind });
    const all = await db.select().from(messages).where(eq(messages.requestId, r.id));
    assert.ok(!all.some((m) => /in good condition/i.test(m.content ?? "")), "no line claims a condition nobody checked");
    // The borrower's notification says the return is complete, with no condition and no name.
    const [notice] = await notes(borrowerId, r.id, "return_confirmed");
    assert.match(notice.message, /return complete/i);
    assert.doesNotMatch(notice.message, /condition|Bella|borrower/i);
  }
});

test("the borrower sees 'refund pending' only for a Return PIN return with an in-app deposit", async () => {
  const r = await newRequest();
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  const state = await (await borrower.get(`/api/requests/${r.id}/return-pin`)).json() as any;
  assert.equal(state.refundPending, true);
  assert.ok(!("pin" in state));
  // The owner's inbox and the borrower's inbox word the waiting state for their own side.
  const ownerInbox = await (await owner.get("/api/inbox")).json() as any[];
  const borrowerInbox = await (await borrower.get("/api/inbox")).json() as any[];
  assert.match(ownerInbox.find((x) => x.requestId === r.id).lane.statusLine, /returned the item with the Return PIN/);
  assert.equal(borrowerInbox.find((x) => x.requestId === r.id).lane.statusLine, "Refund pending");
  // The old flow and an in-person deposit keep their own wording: no refund is pending.
  const old = await newRequest({ pin: false, status: "RETURN_REQUESTED" });
  const borrowerInbox2 = await (await borrower.get("/api/inbox")).json() as any[];
  assert.match(borrowerInbox2.find((x) => x.requestId === old.id).lane.statusLine, /Waiting on .* to confirm the return/);
  const cash = await newRequest({ inPerson: true });
  assert.equal((await enter(borrower, cash.id, PIN)).status, 200);
  assert.equal(((await (await borrower.get(`/api/requests/${cash.id}/return-pin`)).json()) as any).refundPending, false);
});

test("Admin Complete refunds only the deposit, like a normal return: the processing fee stays", async () => {
  refundCalls.length = 0;
  const [admin] = await db.insert(users).values({ username: `${UNIQUE}-admin`, displayName: "admin", password: await hashPassword(PASSWORD), emailVerified: true, isAdmin: true, trustScore: 80, reputationLevel: "Neighbour" }).returning({ id: users.id });
  userIds.push(admin.id);
  const adminClient = await new Client().login(`${UNIQUE}-admin`);
  const r = await newRequest({ status: "RETURN_REQUESTED", entered: true });
  // A $100 deposit paid with a $5 processing fee in one $105 payment.
  intents.set(r.intentId, { id: r.intentId, status: "succeeded", amount: 10_500, amount_received: 10_500, capture_method: "automatic", metadata: { depositAmount: "100" } });
  const list = await (await adminClient.get(`/api/admin/transactions?search=${r.id}`)).json() as any;
  const row = list.transactions.find((t: any) => t.id === r.id);
  assert.equal(row.depositMethod, "in_app");
  assert.equal(row.depositMode, "refundable_charge");
  const res = await adminClient.post(`/api/admin/transactions/${r.id}/override`, { action: "complete" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(refundCalls.length, 1);
  assert.equal(refundCalls[0].params.amount, 10_000, "the $100 deposit, not the $105 payment");
  assert.equal((await load(r.id)).status, "COMPLETED");
  const chat = await db.select().from(messages).where(eq(messages.requestId, r.id));
  assert.ok(chat.some((m) => m.content === "✅ Support completed this return. The deposit was refunded."));
});

test("a rental with a deposit: the pickup makes the Return PIN, and the 48-hour timer refunds only the deposit (rental and processing fee stay)", async () => {
  refundCalls.length = 0;
  // Pickup of a rental: the same Pickup PIN step makes the Return PIN.
  const [pickupItem] = await db.insert(items).values({ ownerId, name: `${UNIQUE}-rental-pickup`, description: "x", conditionRating: 4, photos: [], isAvailable: false, isRentable: true, replacementValue: 300, shareCoinsReward: "0", shareCoinPrice: "0" }).returning({ id: items.id });
  itemIds.push(pickupItem.id);
  const [pickup] = await db.insert(itemRequests).values({
    itemId: pickupItem.id, requesterId: borrowerId, requestType: "RENT", status: "DEPOSIT_CONFIRMED", acceptedAt: new Date(), handoffPin: "5656", pinExpiresAt: new Date(Date.now() + 24 * HOUR),
    startDate: new Date(T0.getTime() - 24 * HOUR), endDate: new Date(T0.getTime() + 24 * HOUR), depositMethod: "in_app", depositMode: "refundable_charge", trustDepositAmount: "100.00",
    depositPaymentIntentId: `pi_rental_pickup_${UNIQUE}`, depositStatus: "SECURED_REFUNDABLE", paymentCurrency: "cad",
  }).returning({ id: itemRequests.id });
  requestIds.push(pickup.id);
  assert.equal((await borrower.post(`/api/requests/${pickup.id}/verify-pin`, { pin: "5656" })).status, 200);
  assert.match((await pinRow(pickup.id)).pin, /^\d{4}$/, "a rental gets a Return PIN too");

  // Return: ONE payment of $100 deposit + $40 rental + $7 processing fee = $147.
  const r = await newRequest({ request: { requestType: "RENT", rentalAmount: "40.00", rentalProcessingFee: "7.00" } });
  intents.set(r.intentId, { id: r.intentId, status: "succeeded", amount: 14_700, amount_received: 14_700, capture_method: "automatic", metadata: { depositAmount: "100", rentalAmountCharged: "40", processingFee: "7" } });
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  const state = await (await borrower.get(`/api/requests/${r.id}/return-pin`)).json() as any;
  assert.equal(state.refundPending, true, "same wait and wording as a borrow");
  assert.ok(state.reportByText);
  clock = new Date(T0.getTime() + 49 * HOUR);
  try { assert.equal((await runTimer(r.id)).released, 1); } finally { clock = T0; }
  assert.equal(refundCalls.length, 1);
  assert.equal(refundCalls[0].params.amount, 10_000, "only the $100 deposit goes back, not the $147 payment");
  const done = await load(r.id);
  assert.ok(["COMPLETED", "COMPLETED_EARLY"].includes(done.status), done.status);
  assert.equal(done.returnConditionRating, null);
  const events = await completeEvents(r.id);
  assert.deepEqual(events.map((m) => (m.metadata as any).returnDeposit), ["refunded"]);
});

test("a rental with a deposit: the owner confirming early refunds only the deposit too", async () => {
  refundCalls.length = 0;
  const r = await newRequest({ request: { requestType: "RENT", rentalAmount: "40.00", rentalProcessingFee: "7.00" } });
  intents.set(r.intentId, { id: r.intentId, status: "succeeded", amount: 14_700, amount_received: 14_700, capture_method: "automatic", metadata: { depositAmount: "100", rentalAmountCharged: "40", processingFee: "7" } });
  assert.equal((await enter(borrower, r.id, PIN)).status, 200);
  const res = await owner.post(`/api/requests/${r.id}/confirm-return`, { sameCondition: true, conditionRating: 5, conditionNotes: "" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(refundCalls.length, 1);
  assert.equal(refundCalls[0].params.amount, 10_000);
});
