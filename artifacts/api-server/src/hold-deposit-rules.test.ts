import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, notifications, pool, requestLifecycleEvents, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { sendDepositOpenNotifications } from "./deposit-open-reminders.js";
import { depositOpensAt, DEPOSIT_NOT_OPEN_CODE, formatDepositOpensDay, handoffNotOpenMessage, handoffOpensAt, HANDOFF_NOT_OPEN_CODE } from "./deposit-timing.js";
import { formatClaimDeadline } from "./hold-claim-deadline.js";
import { addCalendarDays, calendarDayInZone, timezoneForRequest } from "./request-dates.js";
// The hold mechanics are tested with holds ON; HOLDS_ENABLED is false for launch (deposit-bands.ts). The flag-off rules are tested in deposit-holds-off.test.ts.
import { setHoldsEnabledForTests } from "./deposit-bands.js";
setHoldsEnabledForTests(true);

// Borrows of 3 days or less take their deposit as a HOLD, paid from 12:00 AM (platform zone) the day before the start. These tests drive the
// routes and the sweep that depend on it. None of them reaches Stripe: every call here is refused or answered before a card is touched.

const unique = `hold-deposit-rules-${Date.now()}`;
const PASSWORD = "HoldDeposit!42";
const DAY = 24 * 3_600_000;
const zone = timezoneForRequest();
const dayFrom = (offset: number) => addCalendarDays(calendarDayInZone(new Date(), zone), offset);
const asDate = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);

let ownerId: number, borrowerId: number;
let server: Awaited<ReturnType<typeof startApp>>;
let owner: Client, borrower: Client;
const itemIds: number[] = [];
const requestIds: number[] = [];

// `days` is the borrow's length the way the server counts it: return date minus start date.
async function seed(fields: Partial<typeof itemRequests.$inferInsert> & { startOffset: number; days: number }) {
  const { startOffset, days, ...rest } = fields;
  const [item] = await db.insert(items).values({
    ownerId, name: `${unique}-item-${itemIds.length}`, description: "hold rules", conditionRating: 4, photos: [], isAvailable: true,
    isLendable: true, replacementValue: 100, shareCoinsReward: "0", shareCoinPrice: "0",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId: borrowerId, requestType: "BORROW", status: "ACCEPTED", depositMethod: "in_app",
    acceptedAt: new Date(Date.now() - 3 * DAY), startDate: asDate(dayFrom(startOffset)), endDate: asDate(dayFrom(startOffset + days)),
    handoffPin: "4821", pinExpiresAt: new Date(Date.now() + 5 * DAY),
    // A normal in-app borrow has its maximum charge recorded when it is sent; the tests about a missing one pass null.
    maxLiabilityAmount: "100.00",
    ...rest,
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id, itemId: itemRequests.itemId });
  requestIds.push(request.id);
  return { id: request.id, itemId: request.itemId!, name: `${unique}-item-${itemIds.length - 1}` };
}

before(async () => {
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

// ── the owner's handoff code stays hidden until the hold is placed ───────────────────────────────

test("the owner's code is hidden for a borrow of 3 days or less until its deposit hold is placed", async () => {
  const hold = await seed({ startOffset: 1, days: 3 });
  const res = await owner.get(`/api/requests/${hold.id}/handoff-pin`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { pin: string | null; waitingForDeposit?: boolean; message?: string };
  assert.equal(body.pin, null);
  assert.equal(body.waitingForDeposit, true);
  assert.equal(body.message, "Waiting for the borrower to place their deposit hold.");
});

test("the owner sees the code once the hold is placed (DEPOSIT_CONFIRMED)", async () => {
  const placed = await seed({ startOffset: 1, days: 2, status: "DEPOSIT_CONFIRMED", depositMode: "authorization", depositStatus: "authorized" });
  const body = (await (await owner.get(`/api/requests/${placed.id}/handoff-pin`)).json()) as { pin: string | null; waitingForDeposit?: boolean };
  assert.equal(body.pin, "4821");
  assert.equal(body.waitingForDeposit, undefined);
});

test("a charged borrow (4 days or more) and a rental hide the code too until the borrower has paid", async () => {
  const charged = await seed({ startOffset: 1, days: 4 });
  const rental = await seed({ startOffset: 1, days: 2, requestType: "RENT" });
  for (const r of [charged, rental]) {
    const body = (await (await owner.get(`/api/requests/${r.id}/handoff-pin`)).json()) as { pin: string | null; waitingForDeposit?: boolean; message?: string };
    assert.equal(body.pin, null, `request ${r.id}`);
    assert.equal(body.waitingForDeposit, true);
    assert.equal(body.message, "Code will be available once the borrower has paid.");
  }
});

test("a paid rental and a paid charged borrow show the owner the code", async () => {
  const charged = await seed({ startOffset: 1, days: 4, status: "DEPOSIT_CONFIRMED", depositMode: "refundable_charge" });
  const rental = await seed({ startOffset: 1, days: 2, requestType: "RENT", status: "DEPOSIT_CONFIRMED" });
  for (const r of [charged, rental]) {
    const body = (await (await owner.get(`/api/requests/${r.id}/handoff-pin`)).json()) as { pin: string | null };
    assert.equal(body.pin, "4821", `request ${r.id}`);
  }
});

// ── the Pay deposit button opens the day before the start ────────────────────────────────────────

test("a hold's deposit cannot be placed before 12:00 AM the day before the start, and the list says when it opens", async () => {
  const early = await seed({ startOffset: 5, days: 2 });
  const res = await borrower.post("/api/stripe/create-deposit-hold", { requestId: early.id });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { code: string; error: string; opensAt: string };
  assert.equal(body.code, DEPOSIT_NOT_OPEN_CODE);
  const expected = depositOpensAt(asDate(dayFrom(5)))!;
  assert.equal(body.opensAt, expected.toISOString());
  assert.match(body.error, /the day before the borrow starts/);

  const list = (await (await borrower.get("/api/requests")).json()) as Array<{ id: number; depositOpensAt: string | null; depositNotYetOpen: boolean }>;
  const row = list.find((r) => r.id === early.id)!;
  assert.equal(row.depositOpensAt, expected.toISOString());
  assert.equal(row.depositNotYetOpen, true);
});

test("the list shows no opening time for a charged borrow, and an open button for a hold starting tomorrow", async () => {
  const charged = await seed({ startOffset: 5, days: 4 });
  const tomorrow = await seed({ startOffset: 1, days: 2 });
  const list = (await (await borrower.get("/api/requests")).json()) as Array<{ id: number; depositOpensAt: string | null; depositNotYetOpen: boolean }>;
  const c = list.find((r) => r.id === charged.id)!;
  assert.equal(c.depositOpensAt, null);
  assert.equal(c.depositNotYetOpen, false);
  const t = list.find((r) => r.id === tomorrow.id)!;
  assert.ok(t.depositOpensAt, "a hold has an opening time");
  assert.equal(t.depositNotYetOpen, false, "tomorrow's borrow opened at 12:00 AM today");
});

// ── claims on a hold ─────────────────────────────────────────────────────────────────────────────

async function holdOnRequest(fields: Partial<typeof itemRequests.$inferInsert> & { startOffset: number; days: number }) {
  return seed({
    status: "IN_PROGRESS", depositMode: "authorization", depositStatus: "authorized", depositPaymentIntentId: "pi_test_not_real",
    ...fields,
  });
}
const claim = (id: number, claimType = "non_return") =>
  owner.post(`/api/requests/${id}/claims`, { claimType, reason: "not returned", requestedAmount: 10, evidence: ["a photo"] });

test("a claim cannot be opened on a hold in the last 24 hours before it expires, with a clear message", async () => {
  // Expires in 12 hours: the claim deadline (24 hours before) passed 12 hours ago.
  const late = await holdOnRequest({ startOffset: -3, days: 1, depositAuthorizationExpiresAt: new Date(Date.now() + 12 * 3_600_000) });
  const res = await claim(late.id);
  assert.equal(res.status, 409);
  const { error } = (await res.json()) as { error: string };
  assert.match(error, /deadline to open a claim on this deposit hold passed on /);
  assert.match(error, /released and can no longer be charged/);
});

test("on a hold before its deadline a non-return claim waits for 24 hours overdue, like any deposit", async () => {
  const early = await holdOnRequest({ startOffset: -1, days: 4, depositAuthorizationExpiresAt: new Date(Date.now() + 6 * DAY) });
  const res = await claim(early.id);
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as { error: string }).error, "Non-return claims require the item to be at least 24 hours overdue");
});

test("a charged deposit keeps the 24-hours-overdue rule and has no claim deadline", async () => {
  const charged = await seed({
    startOffset: -1, days: 4, status: "IN_PROGRESS", depositMode: "refundable_charge", depositStatus: "SECURED_REFUNDABLE",
    depositPaymentIntentId: "pi_test_not_real", depositAuthorizationExpiresAt: new Date(Date.now() + 12 * 3_600_000),
  });
  const res = await claim(charged.id);
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as { error: string }).error, "Non-return claims require the item to be at least 24 hours overdue");
});

// ── the "You can now pay the deposit" notification ───────────────────────────────────────────────

const noPush = () => {
  const sent: Array<{ userId: number; title: string; body: string }> = [];
  const push = (async (userId: number, payload: { title: string; body: string }) => { sent.push({ userId, ...payload }); }) as never;
  return { sent, push };
};
const notified = async (requestId: number) =>
  (await db.select().from(notifications)).filter((n) => n.requestId === requestId && n.type === "deposit_open");

test("the borrower is told once, when the button opens: 'You can now pay the deposit for <item>.'", async () => {
  const r = await seed({ startOffset: 1, days: 2 });
  const { sent, push } = noPush();
  assert.equal(await sendDepositOpenNotifications(new Date(), { onlyRequestIds: [r.id], push }), 1);
  assert.equal(await sendDepositOpenNotifications(new Date(), { onlyRequestIds: [r.id], push }), 0, "claimed once");
  const rows = await notified(r.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].userId, borrowerId);
  assert.equal(rows[0].message, `You can now pay the deposit for ${r.name}.`);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].userId, borrowerId);
  assert.equal(sent[0].body, `You can now pay the deposit for ${r.name}.`);
  assert.equal((await db.select().from(notifications)).filter((n) => n.requestId === r.id && n.userId === ownerId).length, 0, "the owner is not told");
});

test("nobody is told before it opens, after it was already open at acceptance, once paid, or for a charged deposit", async () => {
  const notYet = await seed({ startOffset: 5, days: 2 });
  const openAtAcceptance = await seed({ startOffset: 1, days: 2, acceptedAt: new Date() });
  const paid = await seed({ startOffset: 1, days: 2, depositPaymentIntentId: "pi_test_not_real" });
  const charged = await seed({ startOffset: 1, days: 4 });
  const ids = [notYet.id, openAtAcceptance.id, paid.id, charged.id];
  const { sent, push } = noPush();
  assert.equal(await sendDepositOpenNotifications(new Date(), { onlyRequestIds: ids, push }), 0);
  assert.equal(sent.length, 0);
  for (const id of ids) assert.equal((await notified(id)).length, 0);
});

test("nobody is told late: a request whose start date has passed gets no 'you can now pay' notice, and two runs at once send one", async () => {
  const old = await seed({ startOffset: -1, days: 2 });
  const fresh = await seed({ startOffset: 1, days: 2 });
  const { sent, push } = noPush();
  const ids = [old.id, fresh.id];
  const runs = await Promise.all([
    sendDepositOpenNotifications(new Date(), { onlyRequestIds: ids, push }),
    sendDepositOpenNotifications(new Date(), { onlyRequestIds: ids, push }),
  ]);
  assert.equal(runs[0] + runs[1], 1, "the server's timer and the script together send it once");
  assert.equal((await notified(old.id)).length, 0, "the old one is not told about");
  assert.equal((await notified(fresh.id)).length, 1);
  assert.equal(sent.length, 1);
});

// ── the owner's overdue notifications on a hold ─────────────────────────────────────────────────

const ownerNotice = async (requestId: number, type: string) =>
  (await db.select().from(notifications)).filter((n) => n.requestId === requestId && n.userId === ownerId && n.type === type);

test("24 hours late on a hold: the owner is told by when a claim can be opened and what the deposit covers", async () => {
  const captureBefore = new Date(Date.now() + 5 * DAY);
  const r = await holdOnRequest({ startOffset: -3, days: 1, trustDepositAmount: "50.00", depositAuthorizationExpiresAt: captureBefore });
  assert.equal((await borrower.post("/api/notifications/check-return-reminders")).status, 200);
  const [notice] = await ownerNotice(r.id, "return_stage_overdue_grace_owner");
  assert.ok(notice, "the stage notification was sent");
  const by = formatClaimDeadline(new Date(captureBefore.getTime() - 24 * 3_600_000));
  assert.equal(
    notice.message,
    `"${r.name}" hasn't been returned. Open a claim by ${by} to be covered by the $50 deposit. After that, the deposit is released and you won't be covered.`,
  );
});

test("24 hours late on a charged deposit keeps the existing wording", async () => {
  const r = await seed({
    startOffset: -3, days: 1, status: "IN_PROGRESS", depositMode: "refundable_charge", depositStatus: "SECURED_REFUNDABLE", depositPaymentIntentId: "pi_test_not_real",
  });
  assert.equal((await borrower.post("/api/notifications/check-return-reminders")).status, 200);
  const [notice] = await ownerNotice(r.id, "return_stage_overdue_grace_owner");
  assert.equal(notice.message, `"${r.name}" has not yet been returned. You may now open a non-return claim.`);
});

test("8 days late on a hold: the daily reminder adds the claim deadline, or says the deposit has been released", async () => {
  const captureBefore = new Date(Date.now() + 2 * DAY);
  const active = await holdOnRequest({ startOffset: -9, days: 1, depositAuthorizationExpiresAt: captureBefore });
  const lapsed = await holdOnRequest({ startOffset: -9, days: 1, depositStatus: "EXPIRED_UNSECURED", depositAuthorizationExpiresAt: new Date(Date.now() - DAY) });
  assert.equal((await borrower.post("/api/notifications/check-return-reminders")).status, 200);
  const by = formatClaimDeadline(new Date(captureBefore.getTime() - 24 * 3_600_000));
  const [open] = await ownerNotice(active.id, "return_reminder_overdue_restricted");
  assert.match(open.message, /days overdue with .*Please arrange its return\. Open a claim by /);
  assert.ok(open.message.endsWith(`Open a claim by ${by} to be covered.`), open.message);
  const [released] = await ownerNotice(lapsed.id, "return_reminder_overdue_restricted");
  assert.ok(released.message.endsWith("Please arrange its return. The deposit has been released."), released.message);
  const stage = await ownerNotice(lapsed.id, "return_stage_seriously_overdue_owner");
  if (stage.length) assert.ok(stage[0].message.endsWith("The deposit has been released."), stage[0].message);
});

// ── a borrow switched from in-person to in-app has no recorded maximum charge ────────────────────

const ackFlags = async (client: Client) =>
  (await (await client.get("/api/requests")).json()) as Array<{ id: number; maxChargeAckNeeded: boolean }>;
const rowOf = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];

test("an in-app borrow with no recorded maximum charge is flagged for the borrower only", async () => {
  const unrecorded = await seed({ startOffset: 5, days: 2, maxLiabilityAmount: null });
  const recorded = await seed({ startOffset: 5, days: 2 });
  const inPerson = await seed({ startOffset: 5, days: 2, depositMethod: "in_person", maxLiabilityAmount: null });
  const mine = await ackFlags(borrower);
  assert.equal(mine.find((r) => r.id === unrecorded.id)?.maxChargeAckNeeded, true);
  assert.equal(mine.find((r) => r.id === recorded.id)?.maxChargeAckNeeded, false);
  assert.equal(mine.find((r) => r.id === inPerson.id)?.maxChargeAckNeeded, false, "an in-person deposit needs none");
  assert.equal((await ackFlags(owner)).find((r) => r.id === unrecorded.id)?.maxChargeAckNeeded, false, "the owner sees nothing extra");
});

test("the borrower cannot start paying until they acknowledge the maximum, and acknowledging records it", async () => {
  const r = await seed({ startOffset: 5, days: 2, maxLiabilityAmount: null });
  for (const call of [
    () => borrower.post("/api/stripe/create-deposit-hold", { requestId: r.id }),
    () => borrower.post("/api/stripe/create-deposit-hold", { requestId: r.id, replacementValueAcknowledged: "true" }),
    () => borrower.post(`/api/requests/${r.id}/pay-deposit`, {}),
    () => borrower.post(`/api/requests/${r.id}/confirm-refundable-deposit`, {}),
  ]) {
    const res = await call();
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, "REPLACEMENT_VALUE_ACK_REQUIRED");
  }
  assert.equal((await rowOf(r.id)).maxLiabilityAmount, null, "nothing is recorded without the tick");

  // With the tick it goes on (here to the hold not being open yet, before any card is touched) and the terms are recorded.
  const ok = await borrower.post("/api/stripe/create-deposit-hold", { requestId: r.id, replacementValueAcknowledged: true });
  assert.equal(ok.status, 409);
  assert.equal(((await ok.json()) as { code: string }).code, DEPOSIT_NOT_OPEN_CODE);
  const row = await rowOf(r.id);
  assert.equal(row.maxLiabilityAmount, "100.00");
  assert.equal(row.maxLiabilityCurrency, "CAD");
  assert.ok(row.replacementValueAcknowledgedAt);
  assert.ok(row.offSessionConsentAt);
  assert.equal((await ackFlags(borrower)).find((x) => x.id === r.id)?.maxChargeAckNeeded, false, "once recorded the box is gone");
  // A later call no longer asks.
  const again = await borrower.post("/api/stripe/create-deposit-hold", { requestId: r.id });
  assert.equal(again.status, 409);
});

test("only the borrower is asked or recorded: the owner calling the same routes is refused as before", async () => {
  const r = await seed({ startOffset: 5, days: 2, maxLiabilityAmount: null });
  const res = await owner.post("/api/stripe/create-deposit-hold", { requestId: r.id, replacementValueAcknowledged: true });
  assert.equal(res.status, 403);
  assert.equal((await rowOf(r.id)).maxLiabilityAmount, null);
});

// ── the handoff opens at 12:00 AM the day before the start (borrows and rentals) ─────────────────

type PinBody = { pin: string | null; waitingForDeposit?: boolean; handoffNotYetOpen?: boolean; handoffOpensAt?: string; message?: string };
const ownerPin = async (id: number) => (await (await owner.get(`/api/requests/${id}/handoff-pin`)).json()) as PinBody;

test("the owner sees \"Handoff opens <day>.\" in place of the code until the day before the start", async () => {
  for (const requestType of ["BORROW", "RENT"] as const) {
    const early = await seed({ startOffset: 5, days: 2, requestType, status: "DEPOSIT_CONFIRMED", depositMode: requestType === "RENT" ? "refundable_charge" : "authorization" });
    const body = await ownerPin(early.id);
    const opensAt = handoffOpensAt({ requestType, startDate: asDate(dayFrom(5)) })!;
    assert.equal(body.pin, null, requestType);
    assert.equal(body.handoffNotYetOpen, true);
    assert.equal(body.handoffOpensAt, opensAt.toISOString());
    assert.equal(body.message, handoffNotOpenMessage(opensAt));
    assert.match(body.message!, new RegExp(`^Handoff opens ${formatDepositOpensDay(opensAt)}\\.$`));
  }
});

test("from 12:00 AM the day before the start the owner sees the code, and a borrow of any length gets the same wait", async () => {
  const tomorrow = await seed({ startOffset: 1, days: 2, status: "DEPOSIT_CONFIRMED", depositMode: "authorization" });
  const open = await ownerPin(tomorrow.id);
  assert.equal(open.pin, "4821");
  assert.equal(open.handoffNotYetOpen, undefined);
  const longBorrow = await seed({ startOffset: 6, days: 5, status: "DEPOSIT_CONFIRMED", depositMode: "refundable_charge" });
  const wait = await ownerPin(longBorrow.id);
  assert.equal(wait.pin, null);
  assert.equal(wait.handoffNotYetOpen, true, "a charged borrow waits too");
});

test("an unpaid deposit keeps the existing deposit message, not the handoff date", async () => {
  const unpaid = await seed({ startOffset: 5, days: 2 }); // ACCEPTED, in-app, nothing paid
  const body = await ownerPin(unpaid.id);
  assert.equal(body.waitingForDeposit, true);
  assert.equal(body.message, "Waiting for the borrower to place their deposit hold.");
  assert.equal(body.handoffNotYetOpen, undefined);
});

test("a gift has no handoff wait", async () => {
  const gift = await seed({ startOffset: 9, days: 2, requestType: "GIFT" });
  const body = await ownerPin(gift.id);
  assert.equal(body.pin, "4821");
  assert.equal(body.handoffNotYetOpen, undefined);
});

test("entering the code before the handoff opens is refused with the date, and does not use up a try or the code", async () => {
  const early = await seed({ startOffset: 5, days: 2, status: "DEPOSIT_CONFIRMED", depositMode: "authorization" });
  const res = await borrower.post(`/api/requests/${early.id}/verify-pin`, { pin: "4821" });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { code: string; error: string; handoffOpensAt: string };
  assert.equal(body.code, HANDOFF_NOT_OPEN_CODE);
  assert.equal(body.handoffOpensAt, handoffOpensAt({ requestType: "BORROW", startDate: asDate(dayFrom(5)) })!.toISOString());
  assert.match(body.error, /^Handoff opens /);
  // A wrong code is refused the same way: the gate is before the code is checked.
  assert.equal((await borrower.post(`/api/requests/${early.id}/verify-pin`, { pin: "0000" })).status, 409);
  const [row] = await db.select().from(itemRequests).where(eq(itemRequests.id, early.id));
  assert.equal(row.status, "DEPOSIT_CONFIRMED", "nothing started");
  assert.ok(!row.pinUsed, "the code was not used");
  assert.ok(!row.pinAttempts, "no try was counted");
  assert.equal(row.actualHandoffAt, null);
});

test("once it is open the code is checked as before (a wrong code is a wrong code, not a date message)", async () => {
  const tomorrow = await seed({ startOffset: 1, days: 2, status: "DEPOSIT_CONFIRMED", depositMode: "authorization" });
  const res = await borrower.post(`/api/requests/${tomorrow.id}/verify-pin`, { pin: "0000" });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { incorrect?: boolean }).incorrect, true);
});

test("the handoff screens' state and the request list carry the opening time for both people", async () => {
  const early = await seed({ startOffset: 5, days: 2, status: "DEPOSIT_CONFIRMED", depositMode: "authorization" });
  const opensAt = handoffOpensAt({ requestType: "BORROW", startDate: asDate(dayFrom(5)) })!;
  for (const client of [owner, borrower]) {
    const state = (await (await client.get(`/api/requests/${early.id}/handoff-code-state`)).json()) as { handoffNotYetOpen: boolean; handoffOpensAt: string; handoffNotOpenMessage: string };
    assert.equal(state.handoffNotYetOpen, true);
    assert.equal(state.handoffOpensAt, opensAt.toISOString());
    assert.equal(state.handoffNotOpenMessage, handoffNotOpenMessage(opensAt));
  }
  const list = (await (await borrower.get("/api/requests")).json()) as Array<{ id: number; handoffOpensAt: string | null; handoffNotYetOpen: boolean }>;
  const row = list.find((r) => r.id === early.id)!;
  assert.equal(row.handoffNotYetOpen, true);
  assert.equal(row.handoffOpensAt, opensAt.toISOString());
});
