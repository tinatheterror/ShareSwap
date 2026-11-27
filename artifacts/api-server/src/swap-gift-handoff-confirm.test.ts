import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, messages, notifications, pool, requestLifecycleEvents, shareCoinsTransactions, users } from "@workspace/db";
import app from "./app.js";
import { hashPassword } from "./auth.js";
import { registerRoutes } from "./routes/routes.js";
import { ensureJobSwitchesTable, ensureScheduledJobRunsTable } from "./startup-migrations.js";
import { enterHandoffCode } from "./handoff-test-helpers.js";

// A swap or a gift is handed off with ONE code: the owner shows it (GET /handoff-pin) and the requester enters it (POST /verify-pin).
// That completes it in one step, with the same rewards and coin settlement for both. There is no other way to confirm a handoff:
// the old confirm routes answer 403, and there is no denial or problem report.

const UNIQUE = `swap-gift-confirm-${Date.now()}`;
const PASSWORD = "SwapGiftConfirm!42";
const HOUR = 3_600_000;
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
let ownerId: number;
let requesterId: number;
let baseUrl: string;
let closeServer: () => Promise<void>;
let callerCount = 0;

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

  post(path: string, body: unknown = {}) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    return this.send(path, { method: "POST", headers, body: JSON.stringify(body) });
  }

  get(path: string) {
    return this.send(path);
  }

  async signIn(username: string) {
    assert.equal((await this.post("/api/login", { username, password: PASSWORD })).status, 200);
    this.csrfToken = ((await (await this.send("/api/csrf-token")).json()) as { csrfToken: string }).csrfToken;
    return this;
  }
}

let owner: Client;
let requester: Client;

async function seed(requestType: "SWAP" | "GIFT", fields: Partial<typeof itemRequests.$inferInsert> = {}) {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-${requestType}-${itemIds.length}`, description: "x", conditionRating: 4, photos: [],
    isSwappable: true, isGift: true, isAvailable: true, replacementValue: 100, shareCoinsReward: "0", shareCoinPrice: "7.00",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId, requestType, status: "ACCEPTED", acceptedAt: new Date(),
    ownerConfirmedHandoff: false, borrowerConfirmedHandoff: false,
    handoffPin: "2468", pinExpiresAt: new Date(Date.now() + 7 * 24 * HOUR),
    ...fields,
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return { id: request.id, itemId: item.id };
}

const load = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];
const notesFor = (id: number, userId: number) =>
  db.select().from(notifications).where(eq(notifications.requestId, id)).then((rows) => rows.filter((n) => n.userId === userId));

before(async () => {
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  const password = await hashPassword(PASSWORD);
  const [o, r] = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, displayName: "Olive Owner", password, emailVerified: true },
    { username: `${UNIQUE}-requester`, displayName: "Remy Requester", password, emailVerified: true },
  ]).returning({ id: users.id });
  ownerId = o.id;
  requesterId = r.id;
  userIds.push(o.id, r.id);
  const server = registerRoutes(app, { startBackgroundJobs: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  owner = await new Client().signIn(`${UNIQUE}-owner`);
  requester = await new Client().signIn(`${UNIQUE}-requester`);
});

after(async () => {
  try {
    await pool.query("DELETE FROM job_switches WHERE job_name = 'handoff-deadlines'");
    if (requestIds.length) {
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await pool.query("DELETE FROM reputation_activities WHERE request_id = ANY($1)", [requestIds]);
    }
    if (userIds.length) {
      await pool.query("DELETE FROM user_achievements WHERE user_id = ANY($1)", [userIds]);
      await pool.query("DELETE FROM share_coins_transactions WHERE user_id = ANY($1)", [userIds]);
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

for (const type of ["SWAP", "GIFT"] as const) {
  const word = type === "SWAP" ? "swap" : "gift";

  test(`${type}: the owner shows one code and the requester entering it completes the ${word}, once`, async () => {
    const { id, itemId } = await seed(type);
    const shown = await owner.get(`/api/requests/${id}/handoff-pin`);
    assert.equal(shown.status, 200);
    assert.equal(((await shown.json()) as { pin: string }).pin, "2468", "the owner sees the code");
    assert.equal((await requester.get(`/api/requests/${id}/handoff-pin`)).status, 403, "the requester is never shown it");

    const wrong = await requester.post(`/api/requests/${id}/verify-pin`, { pin: "0000" });
    assert.equal(wrong.status, 400);
    assert.equal((await load(id)).status, "ACCEPTED", "a wrong code changes nothing");

    const response = await enterHandoffCode(requester, id);
    assert.equal(response.status, 200, await response.clone().text());
    const request = await load(id);
    assert.equal(request.status, "COMPLETED", `a ${word} is finished at the handoff, not IN_PROGRESS`);
    assert.equal(request.confirmationMethod, "pin");
    assert.equal(request.pinUsed, true);
    assert.equal(request.ownerConfirmedHandoff, true);
    assert.equal(request.borrowerConfirmedHandoff, true);
    const [item] = await db.select({ isAvailable: items.isAvailable }).from(items).where(eq(items.id, itemId));
    assert.equal(item.isAvailable, false);

    const again = await enterHandoffCode(requester, id);
    assert.equal(again.status, 400, `a completed ${word} cannot be confirmed again`);
  });

  test(`${type}: the owner cannot confirm with the code, and nobody can confirm without it`, async () => {
    const { id } = await seed(type);
    assert.equal((await owner.post(`/api/requests/${id}/verify-pin`, { pin: "2468" })).status, 403, "only the requester enters the code");
    const manual = await owner.post(`/api/requests/${id}/handoff`, { confirmedBy: "owner" });
    assert.equal(manual.status, 403);
    assert.equal(((await manual.json()) as { code: string }).code, "HANDOFF_PIN_REQUIRED");
    assert.equal((await requester.post(`/api/requests/${id}/handoff`, { confirmedBy: "borrower" })).status, 403);
    const delivery = await requester.post(`/api/requests/${id}/confirm-delivery`, {});
    assert.equal(delivery.status, 403, "the old delivery confirmation no longer confirms anything");
    assert.equal(((await delivery.json()) as { code: string }).code, "HANDOFF_PIN_REQUIRED");
    assert.equal((await load(id)).deliveryConfirmed, false);
    if (type === "GIFT") {
      assert.equal((await owner.post(`/api/requests/${id}/confirm-gift-handoff`, { role: "giver" })).status, 403);
      assert.equal((await requester.post(`/api/requests/${id}/confirm-gift-handoff`, { role: "receiver" })).status, 403);
    }
    const request = await load(id);
    assert.equal(request.status, "ACCEPTED", "nothing moved");
    assert.equal(request.ownerConfirmedHandoff, false);
    assert.equal(request.borrowerConfirmedHandoff, false);
  });

  test(`${type}: there is no denial and no problem report any more`, async () => {
    const { id } = await seed(type);
    assert.equal((await requester.post(`/api/requests/${id}/deny-handoff`)).status, 404);
    assert.equal((await requester.post(`/api/requests/${id}/report-handoff-problem`, {})).status, 404);
    assert.equal((await requester.post(`/api/requests/${id}/report-no-show`, {})).status, 404);
    assert.equal((await requester.post(`/api/requests/${id}/problem-report`, { reason: "other", details: "something is wrong here" })).status, 404);
    assert.equal((await requester.post(`/api/requests/${id}/handoff-dispute-proof`, { proofText: "x" })).status, 404);
    assert.equal((await load(id)).status, "ACCEPTED");
  });
}

test("GIFT: the code completes it with the gift's rewards and messages, each once", async () => {
  const { id, itemId } = await seed("GIFT");
  const response = await enterHandoffCode(requester, id);
  assert.equal(response.status, 200);

  const request = await load(id);
  assert.equal(request.status, "COMPLETED", "a gift is finished at handoff, not IN_PROGRESS");
  assert.equal(request.depositStatus, null);
  const [item] = await db.select({ isAvailable: items.isAvailable }).from(items).where(eq(items.id, itemId));
  assert.equal(item.isAvailable, false);

  // The same completion a normal gift gets (finishCompletedGift): both people are told once, and there is one completion message.
  const giverNotes = (await notesFor(id, ownerId)).filter((n) => n.type === "gift_completed");
  const receiverNotes = (await notesFor(id, requesterId)).filter((n) => n.type === "gift_completed");
  assert.equal(giverNotes.length, 1);
  assert.equal(receiverNotes.length, 1);
  const chat = await db.select().from(messages).where(eq(messages.requestId, id));
  assert.equal(chat.filter((m) => m.content.startsWith("🎁")).length, 1, "one completion message, not two");
  assert.equal((await notesFor(id, ownerId)).filter((n) => n.type === "gift_completed").length, 1);
});

// ── Coin settlement ───────────────────────────────────────────────────────────────

/** A fresh pair of people (so the one-time first-swap and first-gift bonuses are untouched), signed in. */
async function freshPair(coins: [string, string]) {
  const password = await hashPassword(PASSWORD);
  const tag = `${UNIQUE}-pair-${callerCount++}`;
  const [o, r] = await db.insert(users).values([
    { username: `${tag}-o`, displayName: "Pair Owner", password, emailVerified: true, shareCoins: coins[0] },
    { username: `${tag}-r`, displayName: "Pair Requester", password, emailVerified: true, shareCoins: coins[1] },
  ]).returning({ id: users.id });
  userIds.push(o.id, r.id);
  return { ownerId: o.id, requesterId: r.id, ownerClient: await new Client().signIn(`${tag}-o`), requesterClient: await new Client().signIn(`${tag}-r`) };
}

async function seedSwap(pair: { ownerId: number; requesterId: number }, ownerTier: number, requesterTier: number, fields: Partial<typeof itemRequests.$inferInsert> = {}) {
  const mk = async (ownerOfItem: number, tier: number) => {
    const [item] = await db.insert(items).values({
      ownerId: ownerOfItem, name: `${UNIQUE}-settle-${itemIds.length}`, description: "x", conditionRating: 4, photos: [],
      isSwappable: true, isAvailable: true, replacementValue: 100, shareCoinsReward: "0", tier,
    } as typeof items.$inferInsert).returning({ id: items.id });
    itemIds.push(item.id);
    return item.id;
  };
  const ownerItem = await mk(pair.ownerId, ownerTier);
  const requesterItem = await mk(pair.requesterId, requesterTier);
  const [request] = await db.insert(itemRequests).values({
    itemId: ownerItem, requesterId: pair.requesterId, requestType: "SWAP", status: "ACCEPTED", acceptedAt: new Date(),
    swapOfferedItemIds: [requesterItem], ownerConfirmedHandoff: false, borrowerConfirmedHandoff: false,
    handoffPin: "2468", pinExpiresAt: new Date(Date.now() + 7 * 24 * HOUR), ...fields,
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return { id: request.id, ownerItem, requesterItem };
}

const balance = async (id: number) => Number((await db.select({ c: users.shareCoins }).from(users).where(eq(users.id, id)))[0].c);
const ledgerRows = (id: number) => db.select().from(shareCoinsTransactions).where(eq(shareCoinsTransactions.userId, id));
// (item names differ between two swaps, so they are taken out of the descriptions)
const ledger = async (id: number) =>
  (await ledgerRows(id)).map((t) => `${t.transactionType}:${Number(t.amount)}:${(t.description ?? "").replace(/swap-gift-confirm-\d+-settle-\d+/, "<item>")}`).sort();
const bonusRows = async (id: number, kind: "Swap" | "Gift") => (await ledgerRows(id)).filter((t) => t.description?.startsWith(`First Time ${kind} Bonus`));

test("a SWAP completed with the code settles coins once: the tier offset, the first-swap bonus, the trust notes and both items swapped", async () => {
  // Owner's item is tier 2 (10 SC), the requester's tier 3 (20 SC): the owner pays the 10 SC difference.
  const pair = await freshPair(["100.00", "100.00"]);
  const swap = await seedSwap(pair, 2, 3);
  assert.equal(await balance(pair.ownerId), 100, "nothing moves before the code");
  assert.equal((await enterHandoffCode(pair.requesterClient, swap.id)).status, 200);
  assert.equal((await load(swap.id)).status, "COMPLETED");

  for (const personId of [pair.ownerId, pair.requesterId]) {
    const trust = (await notesFor(swap.id, personId)).filter((n) => n.type === "trust_score_changed");
    assert.deepEqual(trust.map((n) => `${n.title}|${n.message}`), ["Trust Score|Swap completed +20"], `user ${personId}`);
  }
  // The offset is the tier difference (20 - 10): the side with the cheaper item pays it, once, and the other receives it.
  assert.ok((await ledger(pair.ownerId)).some((row) => row.startsWith("SWAP_OFFSET_PAID:-10:")), "the owner paid 10");
  assert.ok((await ledger(pair.requesterId)).some((row) => row.startsWith("SWAP_OFFSET_RECEIVED:10:")), "the requester received 10");
  assert.equal((await ledgerRows(pair.ownerId)).filter((t) => t.transactionType.startsWith("SWAP_OFFSET")).length, 1);
  assert.equal((await ledgerRows(pair.requesterId)).filter((t) => t.transactionType.startsWith("SWAP_OFFSET")).length, 1);
  assert.equal((await bonusRows(pair.ownerId, "Swap")).length, 1, "one first-swap bonus each");
  assert.equal((await bonusRows(pair.requesterId, "Swap")).length, 1);
  for (const itemId of [swap.ownerItem, swap.requesterItem]) {
    const [item] = await db.select({ isAvailable: items.isAvailable, isSwapped: items.isSwapped }).from(items).where(eq(items.id, itemId));
    assert.deepEqual(item, { isAvailable: false, isSwapped: true });
  }

  // Entering the code again changes nothing.
  const [ownerBefore, requesterBefore] = [await balance(pair.ownerId), await balance(pair.requesterId)];
  assert.equal((await enterHandoffCode(pair.requesterClient, swap.id)).status, 400);
  assert.equal(await balance(pair.ownerId), ownerBefore);
  assert.equal(await balance(pair.requesterId), requesterBefore);
});

test("a GIFT completed with the code moves no coins from the receiver; the giver gets the one-time first-gift bonus and no more", async () => {
  const pair = await freshPair(["10.00", "10.00"]);
  const [item] = await db.insert(items).values({
    ownerId: pair.ownerId, name: `${UNIQUE}-gift-settle`, description: "x", conditionRating: 4, photos: [], isGift: true, isAvailable: true, shareCoinsReward: "0", shareCoinPrice: "7.00",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId: pair.requesterId, requestType: "GIFT", status: "ACCEPTED", acceptedAt: new Date(), handoffPin: "2468", pinExpiresAt: new Date(Date.now() + 7 * 24 * HOUR),
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id });
  requestIds.push(request.id);

  assert.equal((await enterHandoffCode(pair.requesterClient, request.id)).status, 200);
  assert.equal((await load(request.id)).status, "COMPLETED");
  // Nothing is charged to the receiver and nothing is paid to the giver for the gift itself: no negative rows, no
  // borrow/lend/offset rows, and the giver's only gift row is the one-time first-gift bonus (badges may add their own).
  const receiverRows = await ledgerRows(pair.requesterId);
  assert.ok(receiverRows.every((t) => Number(t.amount) > 0), "the receiver is never debited");
  assert.ok(await balance(pair.requesterId) >= 10);
  const giverRows = await ledgerRows(pair.ownerId);
  assert.ok(giverRows.every((t) => !["BORROW_CHARGE", "LEND_REWARD", "SWAP_OFFSET_PAID", "SWAP_OFFSET_RECEIVED"].includes(t.transactionType)));
  assert.equal((await bonusRows(pair.ownerId, "Gift")).length, 1, "the first-gift bonus, once");
  assert.equal((await bonusRows(pair.requesterId, "Gift")).length, 0, "the receiver gets none");
});

test("the swap offset is capped at what the payer has, and the receiver gets exactly what the payer paid: no coins are created", async () => {
  // Owner's item is tier 1 (5 SC), the requester's tier 4 (40 SC): the owner owes 35 SC but starts with 2.
  const pair = await freshPair(["2.00", "0.00"]);
  const swap = await seedSwap(pair, 1, 4);
  assert.equal((await enterHandoffCode(pair.requesterClient, swap.id)).status, 200);
  assert.equal((await load(swap.id)).status, "COMPLETED", "the swap itself still completes");

  const sum = async (id: number) => (await ledgerRows(id)).reduce((total, row) => total + Number(row.amount), 0);
  const paidRows = (await ledgerRows(pair.ownerId)).filter((t) => t.transactionType === "SWAP_OFFSET_PAID");
  const receivedRows = (await ledgerRows(pair.requesterId)).filter((t) => t.transactionType === "SWAP_OFFSET_RECEIVED");
  assert.equal(paidRows.length, 1);
  assert.equal(receivedRows.length, 1);
  const paid = -Number(paidRows[0].amount);
  assert.ok(paid > 0 && paid < 35, `the owner paid ${paid}, less than the 35 owed`);
  assert.equal(Number(receivedRows[0].amount), paid, "the requester received exactly what the owner paid");
  // What the owner had when the offset ran: the 2 they started with plus the first-swap bonus (badges are awarded after).
  const bonus = (await bonusRows(pair.ownerId, "Swap")).reduce((total, row) => total + Number(row.amount), 0);
  assert.equal(paid, 2 + bonus, "the owner paid everything they had toward the offset, no more");
  // Every coin on both balances is in the ledger: the starting 2 plus the recorded rows, nothing from nowhere.
  assert.equal(await balance(pair.ownerId), 2 + (await sum(pair.ownerId)));
  assert.equal(await balance(pair.requesterId), 0 + (await sum(pair.requesterId)));
});
