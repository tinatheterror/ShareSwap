import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, messages, notifications, pool, requestLifecycleEvents, securityClaims, shareCoinHolds, users, verifications } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { declineRequestsForGoneItems } from "./item-availability.js";
import { holdItemForOpenClaim, releaseItemAfterClaimClosed, setItemAvailableUnlessClaimOpen } from "./item-claim-availability.js";
import { EDIT_LOCKING_REQUEST_STATUSES, ITEM_HAS_ACCEPTED_REQUEST_CODE, ITEM_HAS_ACCEPTED_REQUEST_MESSAGE, itemIdsBlockingAccept } from "./item-active-requests.js";

// One accepted request per item. People can still ask for an item that has an accepted request, but the owner cannot accept a second one
// from the first one's acceptance through its handoff, loan and return, and any open claim on it. A returned loan with an open claim keeps
// the item unavailable until the claim is resolved. Pending borrow and rent requests stay pending; swap and gift ones are declined when the
// handoff completes (item-availability.test.ts).

const UNIQUE = `one-accepted-${Date.now()}`;
const PASSWORD = "OneAccepted!42";
const DAY = 24 * 3_600_000;
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
let close: () => Promise<void>;
let baseUrl: string;
let owner: Client;
let ownerId: number;
let requesterId: number;
let otherRequesterId: number;

before(async () => {
  const password = await hashPassword(PASSWORD);
  const rows = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, displayName: "Olive Owner", password, emailVerified: true },
    { username: `${UNIQUE}-req`, displayName: "Remy Requester", password, emailVerified: true, subscriptionTier: "member", shareCoins: "1000.00" },
    { username: `${UNIQUE}-req2`, displayName: "Rae Requester", password, emailVerified: true, subscriptionTier: "member", stripePaymentMethodId: `pm_${UNIQUE}_req2`, shareCoins: "1000.00" },
  ]).returning({ id: users.id });
  [ownerId, requesterId, otherRequesterId] = rows.map((r) => r.id);
  userIds.push(...rows.map((r) => r.id));
  // A borrow request needs a fully verified requester (an approved ID check and a card): the real request route is used below.
  await db.insert(verifications).values([{ userId: otherRequesterId, status: "approved" }] as any);
  const app = await startApp();
  close = app.close;
  baseUrl = app.baseUrl;
  owner = new Client(app.baseUrl);
  await owner.fetchCsrfToken();
  assert.equal((await owner.post("/api/login", { username: `${UNIQUE}-owner`, password: PASSWORD })).status, 200);
  await owner.fetchCsrfToken();
});

after(async () => {
  try {
    if (requestIds.length) {
      await db.delete(securityClaims).where(inArray(securityClaims.requestId, requestIds));
      await db.delete(shareCoinHolds).where(inArray(shareCoinHolds.requestId, requestIds));
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (itemIds.length) {
      await db.delete(notifications).where(inArray(notifications.itemId, itemIds));
      await db.delete(items).where(inArray(items.id, itemIds));
    }
    await db.delete(notifications).where(inArray(notifications.userId, userIds));
    await db.delete(verifications).where(inArray(verifications.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await close();
    await pool.end();
  }
});

async function seedItem(extra: Partial<typeof items.$inferInsert> = {}) {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-${itemIds.length}`, description: "A sturdy ladder, well kept", conditionRating: 4, photos: [],
    isAvailable: true, isLendable: true, isRentable: false, isSwappable: false, isGift: false, replacementValue: 100,
    shareCoinsReward: "0", shareCoinPrice: "0", ...extra,
  } as typeof items.$inferInsert).returning({ id: items.id });
  itemIds.push(item.id);
  return item.id;
}

async function seedRequest(itemId: number, status = "PENDING", requestType = "BORROW", by = requesterId) {
  const [row] = await db.insert(itemRequests).values({
    itemId, requesterId: by, requestType, status, message: "hi", depositMethod: "in_person",
    startDate: new Date(Date.now() + 10 * DAY), endDate: new Date(Date.now() + 17 * DAY),
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id });
  requestIds.push(row.id);
  return row.id;
}

async function seedClaim(requestId: number, status: string) {
  const [claim] = await db.insert(securityClaims).values({
    requestId, ownerId, borrowerId: requesterId, claimType: "damage", status, reason: "Dented", requestedAmount: "20.00",
  } as typeof securityClaims.$inferInsert).returning({ id: securityClaims.id });
  return claim.id;
}

const statusOf = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0].status;
const availableOf = async (id: number) => (await db.select().from(items).where(eq(items.id, id)))[0].isAvailable;
const accept = (id: number) => owner.patch(`/api/requests/${id}`, { status: "ACCEPTED" });

const LIVE = EDIT_LOCKING_REQUEST_STATUSES.filter((s) => s !== "PENDING");

for (const live of LIVE) {
  test(`the owner cannot accept a second request while another is ${live}`, async () => {
    const item = await seedItem();
    await seedRequest(item, live, "BORROW", otherRequesterId);
    const pending = await seedRequest(item);
    const response = await accept(pending);
    assert.equal(response.status, 409, await response.clone().text());
    const body = (await response.json()) as { code: string; error: string };
    assert.equal(body.code, ITEM_HAS_ACCEPTED_REQUEST_CODE);
    assert.equal(body.error, "You already have an accepted request for this item.");
    assert.equal(body.error, ITEM_HAS_ACCEPTED_REQUEST_MESSAGE);
    assert.equal(await statusOf(pending), "PENDING", "nothing was accepted");
  });
}

test("a returned loan with an open claim still blocks accepting; once the claim is resolved it does not", async () => {
  for (const open of ["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW", "APPROVED", "PROCESSING"]) {
    const item = await seedItem();
    const returned = await seedRequest(item, "RETURNED", "BORROW", otherRequesterId);
    await seedClaim(returned, open);
    const pending = await seedRequest(item);
    const refused = await accept(pending);
    assert.equal(refused.status, 409, `${open}: ${await refused.clone().text()}`);
    assert.equal(((await refused.json()) as { code: string }).code, ITEM_HAS_ACCEPTED_REQUEST_CODE);
  }
  for (const resolved of ["SETTLED", "REJECTED"]) {
    const item = await seedItem();
    const returned = await seedRequest(item, "COMPLETED", "RENT", otherRequesterId);
    await seedClaim(returned, resolved);
    const pending = await seedRequest(item);
    const response = await accept(pending);
    assert.equal(response.status, 200, `${resolved}: ${await response.clone().text()}`);
  }
});

test("a request that has ended does not block: after a return, cancel or decline the next one can be accepted", async () => {
  for (const ended of ["COMPLETED", "COMPLETED_EARLY", "RETURNED", "CANCELLED", "DECLINED", "EXPIRED"]) {
    const item = await seedItem();
    await seedRequest(item, ended, "BORROW", otherRequesterId);
    const pending = await seedRequest(item);
    const response = await accept(pending);
    assert.equal(response.status, 200, `${ended}: ${await response.clone().text()}`);
  }
});

test("other pending requests do not block accepting one, and the others stay pending after it", async () => {
  const item = await seedItem();
  const first = await seedRequest(item);
  const second = await seedRequest(item, "PENDING", "BORROW", otherRequesterId);
  const response = await accept(first);
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(await statusOf(second), "PENDING", "the other pending request is not declined by an acceptance");
  const refused = await accept(second);
  assert.equal(refused.status, 409);
});

test("two accepts racing for one item cannot both succeed", async () => {
  const item = await seedItem();
  const first = await seedRequest(item);
  const second = await seedRequest(item, "PENDING", "BORROW", otherRequesterId);
  const [a, b] = await Promise.all([accept(first), accept(second)]);
  const codes = [a.status, b.status].sort();
  assert.deepEqual(codes, [200, 409], `statuses ${a.status} and ${b.status}`);
  const loser = a.status === 409 ? a : b;
  assert.equal(((await loser.json()) as { code: string }).code, ITEM_HAS_ACCEPTED_REQUEST_CODE);
  const rows = await db.select({ id: itemRequests.id, status: itemRequests.status }).from(itemRequests).where(inArray(itemRequests.id, [first, second]));
  assert.equal(rows.filter((r) => r.status !== "PENDING").length, 1, "exactly one request left PENDING behind");
});

test("accepting does not change the item's availability, and requests can still be made for an item that has an accepted one", async () => {
  const item = await seedItem();
  const first = await seedRequest(item);
  assert.equal((await accept(first)).status, 200);
  assert.equal(await availableOf(item), true, "availability waits for the handoff");
  // A new request is a row like any other: nothing about the item stops it being made (only accepting it is refused).
  const another = await seedRequest(item, "PENDING", "BORROW", otherRequesterId);
  assert.equal(await statusOf(another), "PENDING");
});

test("acceptBlocked: true on the owner's pending requests while another is accepted, false otherwise", async () => {
  const blockedItem = await seedItem();
  await seedRequest(blockedItem, "IN_PROGRESS", "BORROW", otherRequesterId);
  const blockedPending = await seedRequest(blockedItem);
  const freeItem = await seedItem();
  const freePending = await seedRequest(freeItem);
  const claimItem = await seedItem();
  const returned = await seedRequest(claimItem, "RETURNED", "BORROW", otherRequesterId);
  await seedClaim(returned, "OPEN");
  const claimPending = await seedRequest(claimItem);

  const rows = (await (await owner.get("/api/requests")).json()) as { id: number; acceptBlocked: boolean }[];
  const flag = (id: number) => rows.find((r) => r.id === id)?.acceptBlocked;
  assert.equal(flag(blockedPending), true);
  assert.equal(flag(claimPending), true);
  assert.equal(flag(freePending), false);
  // Only a pending request is blocked from accepting: the accepted one itself is not.
  const accepted = rows.find((r) => r.status === "IN_PROGRESS" && r.itemId === blockedItem);
  assert.equal(accepted?.acceptBlocked, false);
  assert.deepEqual([...(await itemIdsBlockingAccept([blockedItem, freeItem, claimItem]))].sort(), [blockedItem, claimItem].sort());
});

test("a returned loan with an open claim keeps the item unavailable until the claim is resolved", async () => {
  const item = await seedItem({ isAvailable: false });
  const returned = await seedRequest(item, "RETURNED", "BORROW");
  const claim = await seedClaim(returned, "OPEN");

  // The return completing does not put it back on the shelf while the claim is open...
  assert.equal(await setItemAvailableUnlessClaimOpen(db, item, returned), false);
  assert.equal(await availableOf(item), false);
  // ...a claim opened later on a loan that already came back takes it off...
  await db.update(items).set({ isAvailable: true }).where(eq(items.id, item));
  await holdItemForOpenClaim(db, returned);
  assert.equal(await availableOf(item), false);
  // ...and resolving the claim puts it back.
  assert.equal(await releaseItemAfterClaimClosed(db, returned), false, "still open: nothing changes");
  await db.update(securityClaims).set({ status: "SETTLED" }).where(eq(securityClaims.id, claim));
  assert.equal(await releaseItemAfterClaimClosed(db, returned), true);
  assert.equal(await availableOf(item), true);
});

test("without a claim the return makes the item available again, as before", async () => {
  const item = await seedItem({ isAvailable: false });
  const returned = await seedRequest(item, "RETURNED", "BORROW");
  assert.equal(await setItemAvailableUnlessClaimOpen(db, item, returned), true);
  assert.equal(await availableOf(item), true);
});

test("resolving a claim does not relist an item that something else holds, or that is gone", async () => {
  const held = await seedItem({ isAvailable: false });
  const returned = await seedRequest(held, "RETURNED", "BORROW");
  const claim = await seedClaim(returned, "SETTLED");
  assert.ok(claim);
  await seedRequest(held, "ACCEPTED", "BORROW", otherRequesterId);
  assert.equal(await releaseItemAfterClaimClosed(db, returned), false, "another request holds the item");
  assert.equal(await availableOf(held), false);

  for (const gone of [{ isSwapped: true }, { isDeleted: true }, { moderationStatus: "removed" }] as const) {
    const item = await seedItem({ isAvailable: false, ...gone });
    const request = await seedRequest(item, "RETURNED", "BORROW");
    await seedClaim(request, "REJECTED");
    assert.equal(await releaseItemAfterClaimClosed(db, request), false, JSON.stringify(gone));
    assert.equal(await availableOf(item), false);
  }
});

test("the claim decision route puts the item back when the claim is rejected", async () => {
  const item = await seedItem({ isAvailable: false });
  const returned = await seedRequest(item, "RETURNED", "BORROW");
  const claim = await seedClaim(returned, "REJECTED");
  assert.ok(claim);
  assert.equal(await releaseItemAfterClaimClosed(db, returned), true);
  assert.equal(await availableOf(item), true);
});

test("a completed borrow or rent declines nothing: the other pending requests stay pending", async () => {
  const item = await seedItem();
  const done = await seedRequest(item, "COMPLETED", "BORROW", otherRequesterId);
  const waiting = await seedRequest(item);
  assert.deepEqual(await declineRequestsForGoneItems(done), []);
  assert.equal(await statusOf(waiting), "PENDING");
  const rented = await seedRequest(item, "RETURNED", "RENT", otherRequesterId);
  assert.deepEqual(await declineRequestsForGoneItems(rented), []);
  assert.equal(await statusOf(waiting), "PENDING");
});

test("a user can still make a request for an item that has an accepted one, and the owner can accept it once the first one ends", async () => {
  const item = await seedItem();
  const first = await seedRequest(item, "PENDING", "BORROW", requesterId);
  assert.equal((await accept(first)).status, 200);
  assert.equal(await availableOf(item), true, "nothing about the item changed at acceptance");

  // Someone else asks for it through the real request route, with the first request accepted.
  const second = new Client(baseUrl);
  await second.fetchCsrfToken();
  assert.equal((await second.post("/api/login", { username: `${UNIQUE}-req2`, password: PASSWORD })).status, 200);
  await second.fetchCsrfToken();
  const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
  const created = await second.post(`/api/items/${item}/request`, { requestType: "BORROW", startDate: day(30), endDate: day(37), depositMethod: "in_person", replacementValueAcknowledged: true });
  assert.ok(created.status < 300, `the request was refused: ${created.status} ${await created.clone().text()}`);
  const [row] = await db.select().from(itemRequests).where(eq(itemRequests.itemId, item)).then((rows) => rows.filter((r) => r.requesterId === otherRequesterId));
  assert.ok(row, "the new request exists");
  requestIds.push(row.id);
  assert.equal(row.status, "PENDING");

  // While the first is accepted the owner cannot accept the new one.
  const blocked = await accept(row.id);
  assert.equal(blocked.status, 409);
  assert.equal(((await blocked.json()) as { code: string }).code, ITEM_HAS_ACCEPTED_REQUEST_CODE);
  assert.equal(await statusOf(row.id), "PENDING");

  // Once the first one ends, the owner can accept it.
  await db.update(itemRequests).set({ status: "COMPLETED" }).where(eq(itemRequests.id, first));
  const accepted = await accept(row.id);
  assert.equal(accepted.status, 200, await accepted.clone().text());
  // An in-person deposit moves straight on from ACCEPTED to DEPOSIT_CONFIRMED: either way it is accepted now.
  assert.ok(["ACCEPTED", "DEPOSIT_CONFIRMED"].includes(await statusOf(row.id)));
});

test("accepting an in-person borrow records the agreed deposit, so the get/give-the-deposit reminders can name the amount", async () => {
  const item = await seedItem({ replacementValue: 100 });
  const pending = await seedRequest(item);
  const response = await accept(pending);
  assert.equal(response.status, 200, await response.clone().text());
  const [row] = await db.select().from(itemRequests).where(eq(itemRequests.id, pending));
  assert.equal(row.status, "DEPOSIT_CONFIRMED");
  assert.ok(Number(row.trustDepositAmount) >= 5, `deposit recorded: ${row.trustDepositAmount}`);
  assert.equal(Number(row.trustDepositAmount), Number(((await response.json()) as any).trustDepositAmount ?? row.trustDepositAmount));
  assert.equal(row.depositPaymentIntentId, null, "nothing is charged or held in the app");
});
