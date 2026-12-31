import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { eq, inArray } from "drizzle-orm";
import { aiConsents, db, itemRequests, items, messages, notifications, pool, requestLifecycleEvents, securityClaims, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { ACTIVE_ITEM_REQUEST_STATUSES, EDIT_LOCKING_REQUEST_STATUSES, itemEditState, OWNER_EDIT_DECLINE_MESSAGE, pendingRequestTriggers } from "./item-active-requests.js";
import { AI_CONSENT_VERSION } from "./ai-consent.js";
import { resetValuationGuardsForTests, setValuationModelForTests } from "./item-valuation.js";
import { clearSavedValuationsForTests } from "./valuation-service.js";

// An item cannot be edited from the moment a request is accepted until its return (or handoff) is over and every claim is settled; a swap
// or gift that went through stays locked for good. While requests are only pending, editing is allowed, but changing what they were made
// against declines them (after the owner confirms). A re-valued maximum charge that differs from the one the owner saw is not saved.

const UNIQUE = `item-edit-lock-${Date.now()}`;
process.env.VALUATION_CACHE_NAMESPACE = "test-item-edit-lock";
const PASSWORD = "ItemEditLock!42";
const DAY = 24 * 3_600_000;
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
let close: () => Promise<void>;
let owner: Client;
let ownerId: number;
let borrowerId: number;

before(async () => {
  const password = await hashPassword(PASSWORD);
  const [o, b] = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, displayName: "Olive Owner", password, emailVerified: true },
    { username: `${UNIQUE}-borrower`, displayName: "Bo Borrower", password, emailVerified: true },
  ]).returning({ id: users.id });
  [ownerId, borrowerId] = [o.id, b.id];
  userIds.push(o.id, b.id);
  const app = await startApp();
  close = app.close;
  owner = new Client(app.baseUrl);
  await owner.fetchCsrfToken();
  assert.equal((await owner.post("/api/login", { username: `${UNIQUE}-owner`, password: PASSWORD })).status, 200);
  await owner.fetchCsrfToken();
});

after(async () => {
  try {
    if (requestIds.length) {
      await db.delete(securityClaims).where(inArray(securityClaims.requestId, requestIds));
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
    await db.delete(aiConsents).where(inArray(aiConsents.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    setValuationModelForTests(null);
    resetValuationGuardsForTests();
    await clearSavedValuationsForTests();
  resetValuationGuardsForTests();
    await close();
    await pool.end();
  }
});

async function seedItem(extra: Partial<typeof items.$inferInsert> = {}) {
  const [item] = await db.insert(items).values({
    ownerId, name: "Ladder", description: "A sturdy ladder, well kept", conditionRating: 4, condition: "Good", photos: [],
    isAvailable: true, isLendable: true, isRentable: true, isSwappable: false, isGift: false, itemType: "Tools & DIY", originalValue: "$50–$199",
    replacementValue: 180, valuationSource: "fallback", dollarsPrice: "12.00", securityDeposit: "40.00", tier: 2, country: "Canada",
    shareCoinsReward: "10", shareCoinPrice: "10.00", ...extra,
  } as typeof items.$inferInsert).returning({ id: items.id });
  itemIds.push(item.id);
  return item.id;
}

async function seedRequest(itemId: number, status = "PENDING", requestType = "BORROW") {
  const [row] = await db.insert(itemRequests).values({
    itemId, requesterId: borrowerId, requestType, status, startDate: new Date(Date.now() + 10 * DAY), endDate: new Date(Date.now() + 17 * DAY),
    depositMethod: "in_person", maxLiabilityAmount: "180.00",
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id });
  requestIds.push(row.id);
  return row.id;
}

/** What the edit form sends: everything, as it is now. */
const form = (over: Record<string, string> = {}) => ({
  name: "Ladder", description: "A sturdy ladder, well kept", itemType: "Tools & DIY", condition: "Good", originalValue: "$50–$199",
  isLendable: "true", isRentable: "true", isSwappable: "false", isGift: "false", dollarsPrice: "12", rentalSecurityDeposit: "40", ...over,
});

async function seedClaim(requestId: number, status: string) {
  const [claim] = await db.insert(securityClaims).values({
    requestId, ownerId, borrowerId, claimType: "damage", status, reason: "Dented", requestedAmount: "20.00",
  } as typeof securityClaims.$inferInsert).returning({ id: securityClaims.id });
  return claim.id;
}

test("pendingRequestTriggers: only real changes to what a request was made against count; name and category are not on the list", () => {
  const stored = { originalValue: "$50–$199", condition: "Good", description: "A sturdy ladder, well kept", dollarsPrice: "12.00", securityDeposit: "40.00", isLendable: true, isRentable: true, isSwappable: false, isGift: false };
  const same = { ...stored, dollarsPrice: "12", securityDeposit: "40", photosChanged: false, isLendable: true, isRentable: true, isSwappable: false, isGift: false };
  assert.deepEqual(pendingRequestTriggers(same, stored), []);
  assert.deepEqual(pendingRequestTriggers({ ...same, originalValue: undefined, condition: "", dollarsPrice: undefined, securityDeposit: null }, stored), []);
  assert.deepEqual(pendingRequestTriggers({ ...same, originalValue: "$200–$499" }, stored), ["originalValue"]);
  assert.deepEqual(pendingRequestTriggers({ ...same, condition: "Like New" }, stored), ["condition"]);
  assert.deepEqual(pendingRequestTriggers({ ...same, description: "Something else entirely" }, stored), ["description"]);
  assert.deepEqual(pendingRequestTriggers({ ...same, photosChanged: true }, stored), ["photos"]);
  assert.deepEqual(pendingRequestTriggers({ ...same, dollarsPrice: "13" }, stored), ["dollarsPrice"]);
  assert.deepEqual(pendingRequestTriggers({ ...same, securityDeposit: "41" }, stored), ["securityDeposit"]);
  assert.deepEqual(pendingRequestTriggers({ ...same, isLendable: false, isGift: true }, stored), ["isLendable", "isGift"]);
});

test("a BORROW or RENT request locks the item from acceptance through every live status; pending and ended ones do not", async () => {
  for (const type of ["BORROW", "RENT"]) {
    for (const status of EDIT_LOCKING_REQUEST_STATUSES) {
      const id = await seedItem();
      await seedRequest(id, status, type);
      assert.deepEqual(await itemEditState(id), { locked: true, pendingCount: 0 }, `${type} ${status}`);
    }
    const pending = await seedItem();
    await seedRequest(pending, "PENDING", type);
    await seedRequest(pending, "PENDING", type);
    assert.deepEqual(await itemEditState(pending), { locked: false, pendingCount: 2 }, `${type} pending`);
    for (const status of ["CANCELLED", "DECLINED", "EXPIRED"]) {
      const id = await seedItem();
      await seedRequest(id, status, type);
      assert.deepEqual(await itemEditState(id), { locked: false, pendingCount: 0 }, `${type} ${status}`);
    }
  }
});

test("a finished loan keeps the item locked only while a claim on it is still open", async () => {
  for (const status of ["RETURNED", "COMPLETED", "COMPLETED_EARLY"]) {
    const free = await seedItem();
    await seedRequest(free, status);
    assert.equal((await itemEditState(free)).locked, false, `${status} with no claim: the return is done`);

    for (const open of ["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW", "APPROVED", "PROCESSING"]) {
      const id = await seedItem();
      await seedClaim(await seedRequest(id, status, "RENT"), open);
      assert.equal((await itemEditState(id)).locked, true, `${status} with a ${open} claim`);
    }
    for (const closed of ["SETTLED", "REJECTED"]) {
      const id = await seedItem();
      await seedClaim(await seedRequest(id, status), closed);
      assert.equal((await itemEditState(id)).locked, false, `${status} with a ${closed} claim`);
    }
  }
});

test("a SWAP or GIFT locks the item from acceptance, and a completed one stays locked for good", async () => {
  for (const type of ["SWAP", "GIFT"]) {
    for (const status of [...EDIT_LOCKING_REQUEST_STATUSES, "COMPLETED", "COMPLETED_EARLY"]) {
      const id = await seedItem();
      await seedRequest(id, status, type);
      assert.equal((await itemEditState(id)).locked, true, `${type} ${status}`);
    }
    const pending = await seedItem();
    await seedRequest(pending, "PENDING", type);
    assert.deepEqual(await itemEditState(pending), { locked: false, pendingCount: 1 }, `${type} pending`);
  }
});

test("a locked item refuses any edit with 409 and is left exactly as it was", async () => {
  const cases: [string, string, Record<string, string>][] = [
    ["BORROW accepted: the name", "ACCEPTED", { name: "Renamed" }],
    ["BORROW in progress: the form sent back unchanged", "IN_PROGRESS", {}],
    ["BORROW accepted: the price range", "ACCEPTED", { originalValue: "$200–$499" }],
    ["BORROW accepted: the condition", "DEPOSIT_CONFIRMED", { condition: "Like New" }],
    ["BORROW accepted: a listing type", "ACCEPTED", { isGift: "true" }],
    ["BORROW accepted: the rate", "ACCEPTED", { dollarsPrice: "20" }],
    ["BORROW accepted: the deposit", "ACCEPTED", { rentalSecurityDeposit: "60" }],
    ["BORROW accepted: the description", "RETURN_REQUESTED", { description: "A completely different description" }],
    ["BORROW accepted: the category", "OVERDUE", { itemType: "Home & Garden" }],
  ];
  for (const [label, status, over] of cases) {
    const id = await seedItem();
    await seedRequest(id, status);
    const before = (await db.select().from(items).where(eq(items.id, id)))[0];
    const response = await owner.patch(`/api/items/${id}`, form(over));
    assert.equal(response.status, 409, label);
    const body = (await response.json()) as { code: string; error: string };
    assert.equal(body.code, "ITEM_LOCKED_ACTIVE_REQUEST", label);
    assert.equal(body.error, "This item can't be edited while it has an active request.", label);
    const after = (await db.select().from(items).where(eq(items.id, id)))[0];
    assert.deepEqual({ ...after, updatedAt: null }, { ...before, updatedAt: null }, label);
  }
  for (const type of ["SWAP", "GIFT"]) {
    const id = await seedItem({ isLendable: false, isRentable: false, isSwappable: type === "SWAP", isGift: type === "GIFT" });
    await seedRequest(id, "ACCEPTED", type);
    const response = await owner.patch(`/api/items/${id}`, form({ name: "Renamed", isLendable: "false", isRentable: "false", isSwappable: type === "SWAP" ? "true" : "false", isGift: type === "GIFT" ? "true" : "false" }));
    assert.equal(response.status, 409, `${type} accepted`);
    const done = await seedItem({ isLendable: false, isRentable: false, isSwappable: type === "SWAP", isGift: type === "GIFT" });
    await seedRequest(done, "COMPLETED", type);
    assert.equal((await owner.patch(`/api/items/${done}`, form({ name: "Renamed again" }))).status, 409, `${type} completed`);
  }
});

test("a locked item keeps its value: nothing re-values it, and the request keeps its snapshot", async () => {
  const id = await seedItem({ valuationSource: "fallback", replacementValue: 180 });
  const requestId = await seedRequest(id, "ACCEPTED");
  const response = await owner.patch(`/api/items/${id}`, form({ description: "Completely rewritten description of the ladder" }));
  assert.equal(response.status, 409);
  const [row] = await db.select().from(items).where(eq(items.id, id));
  assert.equal(row.replacementValue, 180, "no re-estimate while the item is locked");
  const [request] = await db.select({ amount: itemRequests.maxLiabilityAmount }).from(itemRequests).where(eq(itemRequests.id, requestId));
  assert.equal(request.amount, "180.00", "the request's own maximum charge is untouched");
});

test("with only pending requests the item can be edited; a name or category change leaves them alone", async () => {
  const id = await seedItem({ isLendable: false, isRentable: false, isSwappable: true, replacementValue: null });
  const requestId = await seedRequest(id, "PENDING", "SWAP");
  const sendBack = form({ isLendable: "false", isRentable: "false", isSwappable: "true", dollarsPrice: "12", rentalSecurityDeposit: "40" });
  const response = await owner.patch(`/api/items/${id}`, { ...sendBack, name: "Ladder, extra tall", itemType: "Home & Garden" });
  assert.equal(response.status, 200, await response.clone().text());
  const body = (await response.json()) as { declinedPendingRequests: number };
  assert.equal(body.declinedPendingRequests, 0);
  const [row] = await db.select().from(items).where(eq(items.id, id));
  assert.equal(row.name, "Ladder, extra tall");
  assert.equal(row.itemType, "Home & Garden");
  assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.id, requestId)))[0].status, "PENDING");
  assert.equal((await owner.patch(`/api/items/${id}`, sendBack)).status, 200, "the form sent back unchanged never warns");
});

test("each change to what a pending request was made against needs the owner's confirmation first, and then declines it", async () => {
  const swapFlags = { isLendable: "false", isRentable: "false", isSwappable: "true" };
  const triggers: [string, Record<string, string>][] = [
    ["price range", { originalValue: "$200–$499" }],
    ["rate", { dollarsPrice: "20" }],
    ["deposit", { rentalSecurityDeposit: "60" }],
    ["condition", { condition: "Like New" }],
    ["description", { description: "A completely different description of it" }],
    ["listing types", { isGift: "true" }],
  ];
  for (const [label, over] of triggers) {
    const id = await seedItem({ isLendable: false, isRentable: false, isSwappable: true, replacementValue: null });
    const first = await seedRequest(id, "PENDING", "SWAP");
    const second = await seedRequest(id, "PENDING", "SWAP");
    const before = (await db.select().from(items).where(eq(items.id, id)))[0];

    const warned = await owner.patch(`/api/items/${id}`, form({ ...swapFlags, ...over }));
    assert.equal(warned.status, 409, label);
    const warning = (await warned.json()) as { code: string; count: number; error: string };
    assert.equal(warning.code, "PENDING_REQUESTS_WILL_BE_DECLINED", label);
    assert.equal(warning.count, 2);
    assert.equal(warning.error, "Saving these changes will decline 2 pending requests.");
    const unchanged = (await db.select().from(items).where(eq(items.id, id)))[0];
    assert.deepEqual({ ...unchanged, updatedAt: null }, { ...before, updatedAt: null }, `${label}: nothing saved`);
    for (const requestId of [first, second]) assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.id, requestId)))[0].status, "PENDING", `${label}: still pending`);

    const confirmed = await owner.patch(`/api/items/${id}`, form({ ...swapFlags, ...over, confirmDeclinePending: "true" }));
    assert.equal(confirmed.status, 200, `${label}: ${await confirmed.clone().text()}`);
    assert.equal(((await confirmed.json()) as { declinedPendingRequests: number }).declinedPendingRequests, 2);
    for (const requestId of [first, second]) {
      assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.id, requestId)))[0].status, "DECLINED", label);
      const [note] = await db.select().from(notifications).where(eq(notifications.requestId, requestId));
      assert.equal(note.userId, borrowerId);
      assert.equal(note.type, "request_declined_owner_edit");
      assert.equal(note.message, "The owner updated this item. Please request again if you're still interested.");
      assert.equal(note.message, OWNER_EDIT_DECLINE_MESSAGE);
      assert.equal((await db.select().from(messages).where(eq(messages.requestId, requestId)))[0].content, OWNER_EDIT_DECLINE_MESSAGE);
    }
  }
});

test("a single pending request is warned about in the singular", async () => {
  const id = await seedItem({ isLendable: false, isRentable: false, isSwappable: true, replacementValue: null });
  await seedRequest(id, "PENDING", "SWAP");
  const warned = await owner.patch(`/api/items/${id}`, form({ isLendable: "false", isRentable: "false", isSwappable: "true", condition: "Like New" }));
  assert.equal(warned.status, 409);
  assert.equal(((await warned.json()) as { error: string }).error, "Saving these changes will decline 1 pending request.");
});

test("a changed photo set is a trigger too, and without pending requests nothing is warned or declined", async () => {
  const id = await swapItem(["/uploads/t1.jpg", "/uploads/t2.jpg"]);
  const requestId = await seedRequest(id, "PENDING", "SWAP");
  const warned = await owner.patchForm(`/api/items/${id}`, await photoForm(0, ["/uploads/t1.jpg"]));
  assert.equal(warned.status, 409);
  assert.equal(((await warned.json()) as { code: string }).code, "PENDING_REQUESTS_WILL_BE_DECLINED");
  assert.deepEqual((await db.select({ photos: items.photos }).from(items).where(eq(items.id, id)))[0].photos, ["/uploads/t1.jpg", "/uploads/t2.jpg"]);
  assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.id, requestId)))[0].status, "PENDING");
  const confirmed = await owner.patchForm(`/api/items/${id}`, await photoForm(0, ["/uploads/t1.jpg"], { confirmDeclinePending: "true" }));
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.id, requestId)))[0].status, "DECLINED");

  const quiet = await swapItem(["/uploads/u1.jpg", "/uploads/u2.jpg"]);
  const fine = await owner.patchForm(`/api/items/${quiet}`, await photoForm(0, ["/uploads/u1.jpg"]));
  assert.equal(fine.status, 200, await fine.clone().text());
});

test("if the re-valued maximum charge differs from the one the owner saw, nothing is saved or declined; resending with the new value saves", async () => {
  await db.insert(aiConsents).values({ userId: ownerId, feature: "ai_listings", version: AI_CONSENT_VERSION }).onConflictDoNothing();
  await clearSavedValuationsForTests();
  resetValuationGuardsForTests();
  setValuationModelForTests(async () => JSON.stringify({ brand: "", model: "", edition: "", confidence: 0.9, newRetailPrice: null, usedPriceRange: { low: 300, high: 300 }, reason: "Resale prices." }));
  const id = await seedItem({ valuationSource: "ai", replacementValue: 180 });
  const requestId = await seedRequest(id, "PENDING");
  const before = (await db.select().from(items).where(eq(items.id, id)))[0];

  const changed = await owner.patch(`/api/items/${id}`, form({ condition: "Like New", expectedMaxCharge: "180", confirmDeclinePending: "true" }));
  assert.equal(changed.status, 409, await changed.clone().text());
  const body = (await changed.json()) as { code: string; maxCharge: number; previousMaxCharge: number; error: string };
  assert.equal(body.code, "VALUATION_CHANGED");
  assert.equal(body.previousMaxCharge, 180);
  assert.notEqual(body.maxCharge, 180);
  assert.equal(body.error, `The maximum charge changed to $${Math.round(body.maxCharge)}.`);
  const unchanged = (await db.select().from(items).where(eq(items.id, id)))[0];
  assert.deepEqual({ ...unchanged, updatedAt: null }, { ...before, updatedAt: null }, "nothing saved");
  assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.id, requestId)))[0].status, "PENDING", "nothing declined");

  const saved = await owner.patch(`/api/items/${id}`, form({ condition: "Like New", expectedMaxCharge: String(body.maxCharge), confirmDeclinePending: "true" }));
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal((await db.select().from(items).where(eq(items.id, id)))[0].replacementValue, body.maxCharge);
  assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.id, requestId)))[0].status, "DECLINED");
});

test("without an expected maximum charge the save goes ahead, and a swap-only item is never held up by one", async () => {
  const id = await swapItem([]);
  const response = await owner.patch(`/api/items/${id}`, form({ isLendable: "false", isRentable: "false", isSwappable: "true", expectedMaxCharge: "999" }));
  assert.equal(response.status, 200, await response.clone().text());
});

test("without any request every field can be changed", async () => {
  const id = await seedItem();
  const response = await owner.patch(`/api/items/${id}`, form({ originalValue: "$200–$499", dollarsPrice: "15", isSwappable: "true" }));
  assert.equal(response.status, 200, await response.clone().text());
  const [row] = await db.select().from(items).where(eq(items.id, id));
  assert.equal(row.originalValue, "$200–$499");
  assert.equal(Number(row.dollarsPrice), 15);
  assert.equal(row.isSwappable, true);
});

test("a rental deposit under $5 (including $0) is refused with 'Minimum deposit is $5' and nothing is saved; a blank or $5 or more saves", async () => {
  const id = await seedItem();
  for (const bad of ["0", "3", "4.99"]) {
    const response = await owner.patch(`/api/items/${id}`, form({ rentalSecurityDeposit: bad, name: "Changed" }));
    assert.equal(response.status, 400, bad);
    const body = await response.json() as { error: string; code: string };
    assert.equal(body.error, "Minimum deposit is $5");
    assert.equal(body.code, "RENTAL_DEPOSIT_TOO_LOW");
  }
  let [row] = await db.select().from(items).where(eq(items.id, id));
  assert.equal(row.name, "Ladder", "a refused save changes nothing");
  assert.equal(Number(row.securityDeposit), 40);

  const five = await owner.patch(`/api/items/${id}`, form({ rentalSecurityDeposit: "5" }));
  assert.equal(five.status, 200, await five.clone().text());
  [row] = await db.select().from(items).where(eq(items.id, id));
  assert.equal(Number(row.securityDeposit), 5);

  // Not sending a deposit keeps the saved one (the app sends nothing when the field is blank).
  const { rentalSecurityDeposit: _omit, ...withoutDeposit } = form({ name: "Ladder 2" });
  const blank = await owner.patch(`/api/items/${id}`, withoutDeposit);
  assert.equal(blank.status, 200, await blank.clone().text());
  [row] = await db.select().from(items).where(eq(items.id, id));
  assert.equal(Number(row.securityDeposit), 5);
});

test("an older listing saved below $5 can still be edited when its deposit isn't changed; new requests are charged $5", async () => {
  const id = await seedItem({ securityDeposit: "3.00" });
  const { rentalSecurityDeposit: _omit, ...withoutDeposit } = form({ name: "Old ladder" });
  const response = await owner.patch(`/api/items/${id}`, withoutDeposit);
  assert.equal(response.status, 200, await response.clone().text());
  const [row] = await db.select().from(items).where(eq(items.id, id));
  assert.equal(row.name, "Old ladder");
  assert.equal(Number(row.securityDeposit), 3, "the saved amount is left alone");
});

test("the owner's item view and list say whether the item is locked and how many requests are pending", async () => {
  const free = await seedItem();
  const waiting = await seedItem();
  await seedRequest(waiting, "PENDING");
  await seedRequest(waiting, "PENDING");
  const busy = await seedItem();
  await seedRequest(busy, "IN_PROGRESS");
  const get = async (id: number) => (await (await owner.get(`/api/items/${id}`)).json()) as { editLocked: boolean; pendingRequestCount: number };
  assert.deepEqual([(await get(free)).editLocked, (await get(free)).pendingRequestCount], [false, 0]);
  assert.deepEqual([(await get(waiting)).editLocked, (await get(waiting)).pendingRequestCount], [false, 2]);
  assert.deepEqual([(await get(busy)).editLocked, (await get(busy)).pendingRequestCount], [true, 0]);
  const mine = (await (await owner.get("/api/my-items")).json()) as { id: number; editLocked: boolean; pendingRequestCount: number }[];
  assert.deepEqual([mine.find((i) => i.id === free)?.editLocked, mine.find((i) => i.id === free)?.pendingRequestCount], [false, 0]);
  assert.deepEqual([mine.find((i) => i.id === waiting)?.editLocked, mine.find((i) => i.id === waiting)?.pendingRequestCount], [false, 2]);
  assert.deepEqual([mine.find((i) => i.id === busy)?.editLocked, mine.find((i) => i.id === busy)?.pendingRequestCount], [true, 0]);
});

test("delete still refuses an item with a live request, including one waiting on a return", async () => {
  const id = await seedItem();
  await seedRequest(id, "RETURN_REQUESTED");
  const response = await owner.delete(`/api/items/${id}`);
  assert.equal(response.status, 400);
  const free = await seedItem();
  assert.equal((await owner.delete(`/api/items/${free}`)).status, 200);
});

test("without a live request, changing what the AI looks at (condition, category, details) re-values a borrow/rent item; changing only the price does not", async () => {
  await db.insert(aiConsents).values({ userId: ownerId, feature: "ai_listings", version: AI_CONSENT_VERSION }).onConflictDoNothing();
  await clearSavedValuationsForTests();
  resetValuationGuardsForTests();
  let calls = 0;
  setValuationModelForTests(async () => {
    calls += 1;
    return JSON.stringify({ brand: "", model: "", edition: "", confidence: 0.9, newRetailPrice: null, usedPriceRange: { low: 300, high: 300 }, reason: "Resale prices." });
  });
  const id = await seedItem({ valuationSource: "ai", replacementValue: 180 });

  const priceOnly = await owner.patch(`/api/items/${id}`, form({ dollarsPrice: "14" }));
  assert.equal(priceOnly.status, 200, await priceOnly.clone().text());
  assert.equal(calls, 0, "a rate change is not a reason to value the item again");
  assert.equal((await db.select().from(items).where(eq(items.id, id)))[0].replacementValue, 180);

  const changed = await owner.patch(`/api/items/${id}`, form({ condition: "Like New", dollarsPrice: "14" }));
  assert.equal(changed.status, 200, await changed.clone().text());
  assert.ok(calls >= 1, "the AI was asked again");
  const [row] = await db.select().from(items).where(eq(items.id, id));
  assert.notEqual(row.replacementValue, 180, "the new maximum charge is saved");
  assert.equal(((await changed.json()) as { valueUpdated: boolean }).valueUpdated, true);
});


// ── Photos: the kept ones stay, new ones are added after them ───────────────────────────────────────────────────────────────────
const uploaded: string[] = [];
after(() => { for (const url of uploaded) { try { fs.unlinkSync(path.join("./uploads", path.basename(url))); } catch { /* already gone */ } } });

const jpeg = (r: number) => sharp({ create: { width: 24, height: 24, channels: 3, background: { r, g: 40, b: 40 } } }).jpeg().toBuffer();
async function photoForm(files: number, existing?: string[], over: Record<string, string> = {}) {
  const body = new FormData();
  const fields: Record<string, string> = { ...form({ isLendable: "false", isRentable: "false", isSwappable: "true" }), ...over };
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  if (existing) body.append("existingPhotos", JSON.stringify(existing));
  for (let i = 0; i < files; i += 1) body.append("photos", new Blob([new Uint8Array(await jpeg(60 + i * 30))], { type: "image/jpeg" }), `new-${i}.jpg`);
  return body;
}
const swapItem = (photos: string[]) => seedItem({ isLendable: false, isRentable: false, isSwappable: true, replacementValue: null, photos });

test("photos: kept existing photos stay and new files are added after them", async () => {
  const id = await swapItem(["/uploads/keep-a.jpg", "/uploads/keep-b.jpg", "/uploads/drop-c.jpg"]);
  const response = await owner.patchForm(`/api/items/${id}`, await photoForm(2, ["/uploads/keep-a.jpg", "/uploads/keep-b.jpg"]));
  assert.equal(response.status, 200, await response.clone().text());
  const photos = ((await response.json()) as { photos: string[] }).photos;
  uploaded.push(...photos.slice(2));
  assert.equal(photos.length, 4);
  assert.deepEqual(photos.slice(0, 2), ["/uploads/keep-a.jpg", "/uploads/keep-b.jpg"]);
  assert.ok(!photos.includes("/uploads/drop-c.jpg"), "a photo the owner removed is gone");
  assert.deepEqual((await db.select({ photos: items.photos }).from(items).where(eq(items.id, id)))[0].photos, photos);
});

test("photos: removing some without adding any keeps just the rest, and a name that is not one of the item's photos is ignored", async () => {
  const id = await swapItem(["/uploads/p1.jpg", "/uploads/p2.jpg"]);
  const response = await owner.patchForm(`/api/items/${id}`, await photoForm(0, ["/uploads/p2.jpg", "/uploads/not-mine.jpg"]));
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(((await response.json()) as { photos: string[] }).photos, ["/uploads/p2.jpg"]);
});

test("photos: at most five in total", async () => {
  const id = await swapItem(["/uploads/q1.jpg", "/uploads/q2.jpg", "/uploads/q3.jpg", "/uploads/q4.jpg"]);
  const refused = await owner.patchForm(`/api/items/${id}`, await photoForm(2, ["/uploads/q1.jpg", "/uploads/q2.jpg", "/uploads/q3.jpg", "/uploads/q4.jpg"]));
  assert.equal(refused.status, 400);
  assert.equal(((await refused.json()) as { code: string }).code, "TOO_MANY_PHOTOS");
  assert.equal((await db.select({ photos: items.photos }).from(items).where(eq(items.id, id)))[0].photos?.length, 4, "nothing changed");
  const exactly = await owner.patchForm(`/api/items/${id}`, await photoForm(1, ["/uploads/q1.jpg", "/uploads/q2.jpg", "/uploads/q3.jpg", "/uploads/q4.jpg"]));
  assert.equal(exactly.status, 200, await exactly.clone().text());
  uploaded.push(...((await exactly.json()) as { photos: string[] }).photos.slice(4));
});

test("photos: new files without existingPhotos replace the photos, as older clients expect", async () => {
  const id = await swapItem(["/uploads/old-1.jpg", "/uploads/old-2.jpg"]);
  const response = await owner.patchForm(`/api/items/${id}`, await photoForm(1));
  assert.equal(response.status, 200, await response.clone().text());
  const photos = ((await response.json()) as { photos: string[] }).photos;
  uploaded.push(...photos);
  assert.equal(photos.length, 1);
  assert.ok(!photos.includes("/uploads/old-1.jpg"));
});

test("saving an edit never changes whether the item is available, whatever the form sends", async () => {
  for (const available of [true, false]) {
    const id = await seedItem({ isAvailable: available });
    const sent = await owner.patch(`/api/items/${id}`, form({ dollarsPrice: "15", isAvailable: String(!available) }));
    assert.equal(sent.status, 200, await sent.clone().text());
    const row = (await db.select().from(items).where(eq(items.id, id)))[0];
    assert.equal(row.isAvailable, available, `edit of an item that was ${available ? "available" : "unavailable"}`);
    assert.equal(Number(row.dollarsPrice), 15);
  }
});
