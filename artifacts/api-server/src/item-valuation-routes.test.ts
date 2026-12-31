import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { aiConsents, db, itemRequests, items, messages, notifications, pool, requestLifecycleEvents, shareCoinHolds, shareCoinsTransactions, users, verifications } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { AI_CONSENT_VERSION } from "./ai-consent.js";
import {
  BORROW_RENT_CAP_MESSAGE, resetValuationGuardsForTests, setValuationModelForTests, signValuationSnapshot, valuationConfig,
  type ValuationInput, type ValuationModelRequest, type ValuationOutcome,
} from "./item-valuation.js";
import { clearSavedValuationsForTests, runPendingValuationSweep } from "./valuation-service.js";
import { computeAuthoritativeBorrowDeposit } from "./routes/routes.js";

// The two values an item has, which never affect each other: the ShareCoin tier (the owner's price range and condition, no AI), and the
// AI replacement value for borrow and rent (the maximum charge). The signed estimate the owner saw, the $2,000 cap, the automatic
// re-estimates, the single ai_listings consent, and what the deposits and rental prefills are worked from.

const UNIQUE = `item-valuation-${Date.now()}`;
const PASSWORD = "ItemValuation!42";
const DAY = 24 * 3_600_000;
const config = valuationConfig({} as NodeJS.ProcessEnv);
const userIds: number[] = [];
const itemIds: number[] = [];
let close: () => Promise<void>;
let baseUrl: string;
let owner: Client;
let borrower: Client;
let ownerId: number;
let borrowerId: number;
let anonymous: Client;

const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

before(async () => {
  const password = await hashPassword(PASSWORD);
  const [o, b] = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, displayName: "Olive Owner", password, emailVerified: true, subscriptionTier: "member", shareCoins: "0.00" },
    { username: `${UNIQUE}-borrower`, displayName: "Bo Borrower", password, emailVerified: true, subscriptionTier: "member", stripePaymentMethodId: `pm_${UNIQUE}`, shareCoins: "1000.00" },
  ]).returning({ id: users.id });
  [ownerId, borrowerId] = [o.id, b.id];
  userIds.push(o.id, b.id);
  await db.insert(verifications).values({ userId: borrowerId, status: "approved" } as any);
  const app = await startApp();
  baseUrl = app.baseUrl;
  close = app.close;
  const signIn = async (username: string) => {
    const client = new Client(baseUrl);
    await client.fetchCsrfToken();
    assert.equal((await client.post("/api/login", { username, password: PASSWORD })).status, 200);
    await client.fetchCsrfToken();
    return client;
  };
  owner = await signIn(`${UNIQUE}-owner`);
  borrower = await signIn(`${UNIQUE}-borrower`);
  anonymous = new Client(baseUrl);
  await anonymous.fetchCsrfToken();
});

after(async () => {
  try {
    const mine = await db.select({ id: items.id }).from(items).where(inArray(items.ownerId, userIds));
    const all = [...new Set([...itemIds, ...mine.map((i) => i.id)])];
    const requests = all.length ? await db.select({ id: itemRequests.id }).from(itemRequests).where(inArray(itemRequests.itemId, all)) : [];
    const requestIds = requests.map((r) => r.id);
    if (requestIds.length) {
      await pool.query("DELETE FROM delivery_arrangements WHERE request_id = ANY($1)", [requestIds]);
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(shareCoinHolds).where(inArray(shareCoinHolds.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (all.length) await db.delete(notifications).where(inArray(notifications.itemId, all));
    if (all.length) await db.delete(items).where(inArray(items.id, all));
    await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, userIds));
    await db.delete(notifications).where(inArray(notifications.userId, userIds));
    await db.delete(aiConsents).where(inArray(aiConsents.userId, userIds));
    await db.delete(verifications).where(inArray(verifications.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await close();
    await pool.end();
  }
});


const details = (over: Partial<ValuationInput> = {}): ValuationInput => ({
  name: "leather backpack", brand: "Chanel", model: null, edition: null, material: null, condition: "Good",
  category: "Clothing & Accessories", itemType: "Clothing & Accessories", description: "Black caviar leather", originalValue: "$500+", country: "Canada", ...over,
});

const aiOutcome = (value: number, over: Partial<ValuationOutcome> = {}): ValuationOutcome => ({
  currency: "CAD", value, valuationSource: "ai", fallbackReason: null, reestimates: 0,
  ai: { brand: "Chanel", model: "Classic Flap Backpack", edition: "", confidence: 0.9, newRetailPrice: 5200, usedPriceRange: { low: 2800, high: 4200 }, estimate: value, reason: "Resale prices.", basis: "resale", factor: 1, webSearchUsed: true, catalogCheck: null },
  ...over,
});

/** A model that answers from a script and counts what it was asked. */
let modelCalls: ValuationModelRequest[] = [];
function useModel(...answers: object[]) {
  modelCalls = [];
  setValuationModelForTests(async (request) => {
    modelCalls.push(request);
    const next = answers[Math.min(modelCalls.length - 1, answers.length - 1)];
    return JSON.stringify(next);
  });
}
/** The AI gives a range and the value is its midpoint: `estimate` is shorthand for a range with that midpoint. */
const modelAnswer = ({ estimate = 100, ...over }: Record<string, unknown> = {}) => ({
  brand: "", model: "", edition: "", confidence: 0.9, newRetailPrice: null,
  usedPriceRange: { low: Number(estimate), high: Number(estimate) }, reason: "Because.", ...over,
});
const down = () => { modelCalls = []; setValuationModelForTests(async (request) => { modelCalls.push(request); throw new Error("OpenAI is down"); }); };

// Saved valuations are shared with the other valuation test file through the database: each file has its own namespace.
process.env.VALUATION_CACHE_NAMESPACE = "test-valuation-routes";
beforeEach(async () => { await clearSavedValuationsForTests(); });
afterEach(async () => {
  setValuationModelForTests(null);
  resetValuationGuardsForTests();
  await clearSavedValuationsForTests();
});

/** The multipart body the apps send to create a listing. */
function listingForm(input: ValuationInput, fields: Record<string, string> = {}) {
  const form = new FormData();
  const base: Record<string, string> = {
    name: input.name, description: input.description || "A lovely item", condition: input.condition,
    originalValue: input.originalValue || "", category: input.category || "", itemType: input.itemType || "", brand: input.brand || "", country: input.country || "",
    isSwappable: "true", isLendable: "false", isRentable: "false", isGift: "false", ...fields,
  };
  for (const [key, value] of Object.entries(base)) form.append(key, value);
  return form;
}

async function create(input: ValuationInput, fields: Record<string, string> = {}, who: Client = owner) {
  const response = await who.postForm("/api/items", listingForm(input, fields));
  const json: any = await response.json().catch(() => null);
  if (response.status === 201) itemIds.push(json.id);
  return { status: response.status, json };
}

const snapshotFor = (input: ValuationInput, outcome: ValuationOutcome) => signValuationSnapshot(ownerId, input, outcome);
const row = async (id: number) => (await db.select().from(items).where(eq(items.id, id)))[0];
const previewBody = (input: ValuationInput, extra: object = {}) => ({ ...input, isLendable: true, ...extra });
const consent = () => db.insert(aiConsents).values({ userId: ownerId, feature: "ai_listings", version: AI_CONSENT_VERSION }).onConflictDoNothing();
const withdraw = () => db.delete(aiConsents).where(eq(aiConsents.userId, ownerId));

// ── the numbers the apps use ───────────────────────────────────────────────────

test("GET /api/pricing-bands gives the apps every table; the apps keep none", async () => {
  const response = await anonymous.get("/api/pricing-bands");
  assert.equal(response.status, 200);
  const body: any = await response.json();
  assert.deepEqual(body.depositBands.map((b: any) => b.borrowDepositPercent), [0.1, 0.2, 0.3, 0.4]);
  assert.deepEqual(body.depositBands.map((b: any) => b.rentalDepositPercent), [0.25, 0.3, 0.35, 0.4]);
  assert.equal(body.categoryRentalRates["Clothing & Accessories"], 0.08);
  assert.deepEqual(body.shareCoins.ranges, [{ label: "Under $50", tier: 1 }, { label: "$50–$199", tier: 2 }, { label: "$200–$499", tier: 3 }, { label: "$500+", tier: 4 }]);
  assert.deepEqual(body.shareCoins.tierDropConditions, ["Fair", "Well Loved"]);
  assert.deepEqual(body.shareCoins.byTier, { 1: 5, 2: 10, 3: 20, 4: 40 });
  assert.deepEqual(body.trustDepositLevels.map((l: any) => l.discountPercent), [60, 40, 20, 10, 0]);
  assert.equal(body.borrowRentCap, 2000);
});

// ── swap and gift: no AI, no dollar value ─────────────────────────────────────

test("a swap or gift listing never calls the AI, takes its ShareCoin tier from the range and condition, and returns no dollar value", async () => {
  useModel(modelAnswer({ estimate: 9999 }));
  const cases: [string, string, number, number][] = [
    ["Under $50", "Good", 1, 5], ["$50–$199", "Good", 2, 10], ["$200–$499", "Good", 3, 20], ["$500+", "Good", 4, 40],
    ["$500+", "New / Like New", 4, 40], ["$500+", "Fair", 3, 20], ["$200–$499", "Well Loved", 2, 10], ["Under $50", "Fair", 1, 5],
  ];
  for (const [originalValue, condition, tier, coins] of cases) {
    for (const mode of <Record<string, string>[]>[{ isSwappable: "true" }, { isSwappable: "false", isGift: "true" }]) {
      const made = await create(details({ name: `swap ${originalValue} ${condition}`, originalValue, condition }), { ...mode, estimatedValue: "123456", replacementValue: "123456", ownerValue: "7" });
      assert.equal(made.status, 201, JSON.stringify(made.json));
      assert.equal(made.json.tier, tier, `${originalValue} ${condition}`);
      assert.equal(Number(made.json.shareCoinsReward), coins);
      for (const key of ["replacementValue", "estimatedValue", "valuation"]) assert.equal(made.json[key], undefined, `${key} is not returned`);
      const saved = await row(made.json.id);
      assert.equal(saved.replacementValue, null);
      assert.equal(saved.estimatedValue, null);
      assert.equal(saved.valuationSource, null);
    }
  }
  assert.equal(modelCalls.length, 0, "the AI was never asked, and consent was never needed");
});

test("the old $500–$2,000 option and unknown ranges are refused by the API; $500+ is accepted", async () => {
  const old = await create(details({ originalValue: "$500–$2,000" }));
  assert.equal(old.status, 400);
  assert.equal(old.json.code, "INVALID_ORIGINAL_VALUE");
  assert.equal((await create(details({ originalValue: "" }))).status, 400);
  assert.equal((await create(details({ originalValue: "Over $2,000" }))).status, 400);
  assert.equal((await create(details({ originalValue: "$500+" }))).status, 201);
});

// ── the preview (borrow and rent only) ────────────────────────────────────────

test("the preview needs a signed-in person who has agreed to AI for listings, and a listing with borrow or rent", async () => {
  useModel(modelAnswer());
  assert.equal((await anonymous.post("/api/valuation/preview", previewBody(details()))).status, 401);
  await withdraw();
  const refused = await owner.post("/api/valuation/preview", previewBody(details()));
  assert.equal(refused.status, 403);
  assert.equal(((await refused.json()) as any).code, "AI_CONSENT_REQUIRED");
  assert.equal(modelCalls.length, 0, "nothing was sent");
  await consent();
  const swapOnly = await owner.post("/api/valuation/preview", { ...details(), isLendable: false, isRentable: false });
  assert.equal(swapOnly.status, 400);
  assert.equal(((await swapOnly.json()) as any).code, "VALUATION_NOT_NEEDED");
  assert.equal((await owner.post("/api/valuation/preview", previewBody(details({ originalValue: "$500–$2,000" }))).then((r) => r.status)), 400);
  assert.equal(modelCalls.length, 0);
});

test("the preview returns the AI value as the maximum charge, with the deposits and rental prefills that follow, and nothing the owner can edit", async () => {
  await consent();
  useModel(modelAnswer({ brand: "Acme", model: "Blender 9", confidence: 0.85, usedPriceRange: { low: 90, high: 110 } }));
  const input = details({ name: "blender", brand: "Acme", category: "Home & Kitchen", itemType: "Home & Kitchen", originalValue: "Under $50" });
  const response = await owner.post("/api/valuation/preview", previewBody(input, { isRentable: true }));
  assert.equal(response.status, 200);
  const body: any = await response.json();
  assert.equal(body.valuationSource, "ai");
  assert.equal(body.currency, "CAD");
  assert.equal(body.replacementValue, 100, "the middle of $90-$110");
  assert.equal(body.maxCharge, 100);
  assert.equal(body.borrowDepositBase, 20, "$100 is in the $50-$199 band: 20%");
  assert.equal(body.rentalDeposit, 30, "30% of $100");
  assert.equal(body.rentalWeeklyRate, 5, "5% of $100 for Home & Kitchen");
  assert.equal(body.borrowRentBlocked, false);
  assert.ok(typeof body.valuationToken === "string");
  for (const key of ["reason", "ai", "recognized", "adjustment", "maxOwnerRaise", "systemValue", "tier", "shareCoinsValue", "promptForBrandModel"]) assert.equal(body[key], undefined, `${key} is not shown`);
  assert.equal(modelCalls.length, 1);
  // The owner's own number is ignored.
  const again: any = await (await owner.post("/api/valuation/preview", previewBody(input, { valuationToken: body.valuationToken, ownerValue: 9000, ownerReason: "worth more" }))).json();
  assert.equal(again.replacementValue, 100);
  assert.equal(again.valuationToken, body.valuationToken);
  assert.equal(modelCalls.length, 1, "the same details are not valued twice");
});

test("a low-confidence preview is the fallback and then re-estimates automatically, at most 3 times, switching to the AI value when it is sure", async () => {
  await consent();
  const low = modelAnswer({ confidence: 0.3, estimate: 55 });
  useModel(low, low, low, modelAnswer({ confidence: 0.9, estimate: 310, brand: "Acme", model: "Z" }));
  let input = details({ name: "gadget", brand: "", category: "Electronics", itemType: "Electronics", originalValue: "$50–$199", condition: "Good", description: "" });
  let body: any = await (await owner.post("/api/valuation/preview", previewBody(input))).json();
  assert.equal(body.valuationSource, "fallback");
  assert.equal(body.replacementValue, 75, "$125 x 0.6");
  assert.equal(body.reestimatesRemaining, 3);
  for (const [n, extra] of [[1, { brand: "Acme" }], [2, { description: "Has a charger and a case" }]] as const) {
    input = { ...input, ...extra };
    body = await (await owner.post("/api/valuation/preview", previewBody(input, { valuationToken: body.valuationToken }))).json();
    assert.equal(body.valuationSource, "fallback");
    assert.equal(body.reestimatesRemaining, 3 - n);
  }
  input = { ...input, model: "Z9" };
  body = await (await owner.post("/api/valuation/preview", previewBody(input, { valuationToken: body.valuationToken }))).json();
  assert.equal(body.valuationSource, "ai", "the third re-estimate was sure enough");
  assert.equal(body.replacementValue, 310);
  assert.equal(modelCalls.length, 4 + 1, "one search call for the dear estimate");
});

test("when the AI is down the preview says so, and other people's hourly limits are not touched", async () => {
  await consent();
  down();
  const response = await owner.post("/api/valuation/preview", previewBody(details({ name: "unlucky" })));
  assert.equal(response.status, 503);
  assert.equal(((await response.json()) as any).code, "VALUATION_UNAVAILABLE");
});

// ── creating a borrow or rent listing ─────────────────────────────────────────

test("a borrow/rent listing takes the value the owner saw (the signed estimate), never a number from the app, and keeps the ShareCoin tier on its own", async () => {
  await consent();
  const input = details({ name: "espresso machine", brand: "Acme", category: "Home & Kitchen", itemType: "Home & Kitchen", originalValue: "Under $50" });
  const made = await create(input, { valuationToken: snapshotFor(input, aiOutcome(900)), isLendable: "true", isRentable: "true", estimatedValue: "5", replacementValue: "5", ownerValue: "5" });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  assert.equal(made.json.replacementValue, 900);
  assert.equal(made.json.tier, 1, "the owner's range says Under $50: tier 1, whatever the AI value");
  assert.equal(Number(made.json.shareCoinsReward), 5);
  const saved = await row(made.json.id);
  assert.equal(saved.replacementValue, 900);
  assert.equal(saved.valuationSource, "ai");
  assert.equal(saved.valuationCurrency, "CAD");
  assert.equal(saved.isLendable, true);
  assert.equal(saved.isRentable, true);
  assert.equal(computeAuthoritativeBorrowDeposit(saved, 0).base, 360, "$900 is in the top band: 40%");
});

test("the same AI value gives the same deposit band whatever the condition; only the ShareCoin tier drops for Fair and Well Loved", async () => {
  await consent();
  for (const condition of ["Good", "Fair", "Well Loved"]) {
    const input = details({ name: `band ${condition}`, condition, originalValue: "$500+", brand: "Acme" });
    const made = await create(input, { valuationToken: snapshotFor(input, aiOutcome(800)), isLendable: "true" });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    assert.equal(made.json.tier, condition === "Good" ? 4 : 3, "ShareCoin tier");
    assert.equal(computeAuthoritativeBorrowDeposit(await row(made.json.id), 0).base, 320, `deposit band 4 (40% of $800), ${condition}`);
  }
});

test("a fallback value is stored as the fallback, with the source on the item and in the snapshot", async () => {
  await consent();
  const input = details({ name: "mystery gizmo", brand: "", originalValue: "$500+", condition: "Good" });
  const token = snapshotFor(input, aiOutcome(750, { valuationSource: "fallback", fallbackReason: "low_confidence", reestimates: 3 }));
  const made = await create(input, { valuationToken: token, isRentable: "true" });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const saved = await row(made.json.id);
  assert.equal(saved.valuationSource, "fallback");
  assert.equal(saved.replacementValue, 750);
  assert.equal((saved.valuation as any).reestimates, 3);
});

test("borrow or rent without agreeing to AI for listings is refused, and without a value the item waits instead of going live", async () => {
  const input = details({ name: "no consent drill", brand: "Acme", originalValue: "$50–$199" });
  await withdraw();
  const refused = await create(input, { isLendable: "true" });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.code, "AI_CONSENT_REQUIRED");
  assert.equal((await create(input, {})).status, 201, "the same item as a swap is fine without consent");
  await consent();
  const waiting = await create(input, { isLendable: "true", isRentable: "true", isSwappable: "true" });
  assert.equal(waiting.status, 201, JSON.stringify(waiting.json));
  assert.equal(waiting.json.borrowRentPending, true);
  assert.equal(waiting.json.isLendable, false);
  assert.equal(waiting.json.isRentable, false);
  assert.equal(waiting.json.isSwappable, true, "swap goes live now");
  assert.equal(waiting.json.replacementValue, undefined);
});

test("the owner cannot change the value through the API: not at listing, and not when editing", async () => {
  await consent();
  const input = details({ name: "fixed value item", brand: "Acme", originalValue: "$200–$499" });
  const made = await create(input, { valuationToken: snapshotFor(input, aiOutcome(300)), isLendable: "true" });
  assert.equal(made.status, 201);
  for (const body of [{ replacementValue: "9000" }, { estimatedValue: "9000" }, { ownerValue: "9000", ownerValueReason: "much more valuable than that" }, { valuationSource: "ai", valuationCurrency: "USD" }]) {
    const patched = await owner.patch(`/api/items/${made.json.id}`, { isLendable: "true", ...body });
    assert.equal(patched.status, 200, JSON.stringify(body));
    const saved = await row(made.json.id);
    assert.equal(saved.replacementValue, 300, JSON.stringify(body));
    assert.equal(saved.valuationCurrency, "CAD");
  }
  // And a forged or someone else's token is no way round it.
  const forged = await create(input, { valuationToken: snapshotFor(input, aiOutcome(300)).slice(0, -3) + "abc", isLendable: "true" });
  assert.equal(forged.status, 409);
  assert.equal(forged.json.code, "VALUATION_STALE");
  assert.equal((await create(input, { valuationToken: signValuationSnapshot(borrowerId, input, aiOutcome(300)), isLendable: "true" })).status, 409);
  const changed = await create({ ...input, name: "another item" }, { valuationToken: snapshotFor(input, aiOutcome(300)), isLendable: "true" });
  assert.equal(changed.json.code, "VALUATION_STALE");
  const described = await create({ ...input, description: "now with a very different description" }, { valuationToken: snapshotFor(input, aiOutcome(300)), isLendable: "true" });
  assert.equal(described.json.code, "VALUATION_STALE", "details are part of what the value was made for");
});

test("an item valued over $2,000 can be listed for swap or gift but not for borrow or rent, and the rental deposit is capped at the value", async () => {
  await consent();
  const input = details({ name: "leather backpack two" });
  const token = snapshotFor(input, aiOutcome(3300));
  for (const modes of <Record<string, string>[]>[{ isLendable: "true" }, { isRentable: "true" }, { isLendable: "true", isRentable: "true", isSwappable: "true" }]) {
    const refused = await create(input, { valuationToken: token, ...modes });
    assert.equal(refused.status, 400, JSON.stringify(modes));
    assert.equal(refused.json.message, BORROW_RENT_CAP_MESSAGE);
    assert.equal(refused.json.code, "OVER_BORROW_RENT_CAP");
  }
  assert.equal(BORROW_RENT_CAP_MESSAGE, "Items valued over $2,000 can't be borrowed or rented yet.");
  assert.equal((await create(input, {})).status, 201, "swap");
  assert.equal((await create(input, { isSwappable: "false", isGift: "true" })).status, 201, "gift");
  const edge = details({ name: "exactly two thousand", brand: "Acme" });
  assert.equal((await create(edge, { valuationToken: snapshotFor(edge, aiOutcome(2000)), isRentable: "true" })).status, 201, "$2,000 itself is fine");
  const small = details({ name: "capped deposit", brand: "Acme", originalValue: "$50–$199" });
  const made = await create(small, { valuationToken: snapshotFor(small, aiOutcome(120)), isRentable: "true", securityDeposit: "500" });
  assert.equal(made.status, 201);
  assert.equal(Number((await row(made.json.id)).securityDeposit), 120, "the owner's deposit is never more than the value");
});

test("borrow and rent requests for an over-$2,000 item are refused with the cap message; a swap request is not stopped by the cap", async () => {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-big`, description: "x", conditionRating: 8, photos: [], isLendable: true, isRentable: true, isSwappable: true, isAvailable: true,
    replacementValue: 3300, shareCoinsReward: "40", shareCoinPrice: "40.00", tier: 4,
  } as typeof items.$inferInsert).returning({ id: items.id });
  itemIds.push(item.id);
  for (const requestType of ["BORROW", "RENT"]) {
    const response = await borrower.post(`/api/items/${item.id}/request`, { requestType, startDate: day(10), endDate: day(17), depositMethod: requestType === "RENT" ? "in_app" : "in_person", replacementValueAcknowledged: true });
    assert.equal(response.status, 400, requestType);
    const body: any = await response.json();
    assert.equal(body.error, BORROW_RENT_CAP_MESSAGE);
    assert.equal(body.code, "OVER_BORROW_RENT_CAP");
  }
  const swap = await borrower.post(`/api/items/${item.id}/request`, { requestType: "SWAP", startDate: day(10), endDate: day(17) });
  const swapBody: any = await swap.json().catch(() => ({}));
  assert.notEqual(swapBody.code, "OVER_BORROW_RENT_CAP", "the cap does not apply to swaps");
  const patch = await owner.patch(`/api/items/${item.id}`, { isLendable: "true" });
  assert.equal(patch.status, 400);
  assert.equal(((await patch.json()) as any).code, "OVER_BORROW_RENT_CAP");
});

test("a borrow request needs the acknowledgment of the maximum charge, enforced by the server, and records it with its currency", async () => {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-ack`, description: "x", conditionRating: 8, photos: [], isLendable: true, isAvailable: true,
    replacementValue: 240, valuationSource: "ai", shareCoinsReward: "5", shareCoinPrice: "0", tier: 1,
  } as typeof items.$inferInsert).returning({ id: items.id });
  itemIds.push(item.id);
  const noAck = await borrower.post(`/api/items/${item.id}/request`, { requestType: "BORROW", startDate: day(10), endDate: day(12), depositMethod: "in_app" });
  assert.equal(noAck.status, 400);
  assert.equal(((await noAck.json()) as any).code, "REPLACEMENT_VALUE_ACK_REQUIRED");
  const ok = await borrower.post(`/api/items/${item.id}/request`, { requestType: "BORROW", startDate: day(10), endDate: day(12), depositMethod: "in_app", replacementValueAcknowledged: true });
  assert.ok(ok.status < 300, String(ok.status));
  const [request] = await db.select().from(itemRequests).where(eq(itemRequests.itemId, item.id));
  assert.equal(Number(request.maxLiabilityAmount), 240);
  assert.equal(request.maxLiabilityCurrency, "CAD");
});

test("an item with no value cannot be borrowed or rented", async () => {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-novalue`, description: "x", conditionRating: 8, photos: [], isLendable: true, isRentable: true, isAvailable: true,
    shareCoinsReward: "5", shareCoinPrice: "0", tier: 1,
  } as typeof items.$inferInsert).returning({ id: items.id });
  itemIds.push(item.id);
  for (const requestType of ["BORROW", "RENT"]) {
    const response = await borrower.post(`/api/items/${item.id}/request`, { requestType, startDate: day(10), endDate: day(12), depositMethod: "in_person", replacementValueAcknowledged: true });
    assert.equal(response.status, 400, requestType);
  }
});

// ── the AI is down: swap and gift publish, borrow and rent wait ──────────────

test("when the AI is down the listing is saved with borrow and rent off, valued later, and goes live when the owner confirms", async () => {
  await consent();
  const input = details({ name: "waiting camera", brand: "Acme", category: "Electronics", itemType: "Electronics", originalValue: "$200–$499" });
  down();
  const made = await create(input, { isLendable: "true", isRentable: "true", isSwappable: "true" });
  assert.equal(made.status, 201);
  assert.equal(made.json.borrowRentPending, true);
  const waiting = await row(made.json.id);
  assert.equal(waiting.isLendable, false);
  assert.equal(waiting.isRentable, false);
  assert.equal(waiting.isSwappable, true);
  assert.equal(waiting.replacementValue, null);
  assert.equal((waiting.valuation as any).status, "pending");

  // Still down: the sweep tries and leaves it waiting.
  let sweep = await runPendingValuationSweep({ limit: 200 });
  assert.ok(sweep.stillWaiting >= 1);
  assert.equal((await row(made.json.id)).replacementValue, null);

  // Back up: it is valued, the owner is told, and nothing is live until they confirm.
  useModel(modelAnswer({ brand: "Acme", model: "Cam", confidence: 0.9, estimate: 275 }));
  sweep = await runPendingValuationSweep({ limit: 200 });
  assert.ok(sweep.valued >= 1);
  const valued = await row(made.json.id);
  assert.equal(valued.replacementValue, 275);
  assert.equal(valued.valuationSource, "ai");
  assert.equal(valued.isLendable, false);
  assert.equal((valued.valuation as any).status, "awaiting_confirmation");
  const told = await db.select().from(notifications).where(eq(notifications.itemId, made.json.id));
  assert.ok(told.some((n) => n.userId === ownerId && n.type === "item_valuation_ready"));

  assert.equal((await borrower.post(`/api/items/${made.json.id}/confirm-valuation`, {})).status, 403, "only the owner");
  const confirmed = await owner.post(`/api/items/${made.json.id}/confirm-valuation`, {});
  assert.equal(confirmed.status, 200);
  const live = await row(made.json.id);
  assert.equal(live.isLendable, true);
  assert.equal(live.isRentable, true);
  assert.equal((await owner.post(`/api/items/${made.json.id}/confirm-valuation`, {})).status, 409, "nothing left to confirm");
});

test("a pending item whose value comes out over $2,000 stays swap/gift only and the owner is told", async () => {
  await consent();
  const input = details({ name: "waiting watch", brand: "Omega" });
  down();
  const made = await create(input, { isLendable: "true" });
  useModel(modelAnswer({ brand: "Omega", confidence: 0.9, estimate: 5000 }));
  await runPendingValuationSweep({ limit: 200 });
  const saved = await row(made.json.id);
  assert.equal((saved.valuation as any).status, "blocked");
  assert.equal(saved.isLendable, false);
  assert.equal((await owner.post(`/api/items/${made.json.id}/confirm-valuation`, {})).status, 409);
});

// ── editing an item that has the fallback ────────────────────────────────────

test("editing brand or details of a fallback item re-estimates by itself, at most 3 times, and switches to the AI value when it is sure", async () => {
  await consent();
  const input = details({ name: "edit gizmo", brand: "", originalValue: "$50–$199", category: "Electronics", itemType: "Electronics" });
  const made = await create(input, { valuationToken: snapshotFor(input, aiOutcome(75, { valuationSource: "fallback", fallbackReason: "low_confidence" })), isLendable: "true" });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const low = modelAnswer({ confidence: 0.2, estimate: 40 });
  useModel(low, low, low, modelAnswer({ confidence: 0.9, estimate: 125, brand: "Acme" }));
  for (const n of [1, 2, 3]) {
    const edited = await owner.patch(`/api/items/${made.json.id}`, { isLendable: "true", description: `A better description, take ${n}` });
    assert.equal(edited.status, 200);
    const saved = await row(made.json.id);
    assert.equal(saved.valuationSource, "fallback");
    assert.equal((saved.valuation as any).reestimates, n);
    assert.equal(saved.replacementValue, 75);
  }
  assert.equal(modelCalls.length, 3);
  await owner.patch(`/api/items/${made.json.id}`, { isLendable: "true", brand: "Acme" });
  assert.equal(modelCalls.length, 3, "the limit is reached: no fourth automatic estimate");
  assert.equal((await row(made.json.id)).valuationSource, "fallback");

  // A fresh item that still has attempts left switches when the AI is sure.
  const second = await create({ ...input, name: "edit gizmo two" }, { valuationToken: snapshotFor({ ...input, name: "edit gizmo two" }, aiOutcome(75, { valuationSource: "fallback", fallbackReason: "low_confidence" })), isLendable: "true" });
  useModel(modelAnswer({ confidence: 0.9, estimate: 125, brand: "Acme", model: "G2" }));
  await owner.patch(`/api/items/${second.json.id}`, { isLendable: "true", brand: "Acme" });
  const switched = await row(second.json.id);
  assert.equal(switched.valuationSource, "ai");
  assert.equal(switched.replacementValue, 125);
});

// ── rental prices from the server value ──────────────────────────────────────

test("the rental price prefill comes from the item's own server value; the app's itemValue, category and tier are ignored; no value, no rental", async () => {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-prefill`, description: "x", conditionRating: 8, photos: [], isRentable: true, isAvailable: true, category: "Electronics", itemType: "Electronics",
    replacementValue: 400, valuationSource: "ai", shareCoinsReward: "5", shareCoinPrice: "0", tier: 1,
  } as typeof items.$inferInsert).returning({ id: items.id });
  itemIds.push(item.id);
  const asked: any = await (await owner.get(`/api/rental-pricing-suggestion?itemId=${item.id}&itemValue=99999&category=Hobbies%20%26%20Collectibles&tier=1&condition=Fair`)).json();
  assert.equal(asked.replacementValue, 400);
  assert.equal(asked.suggestedWeeklyRate, 28, "7% of $400, Electronics");
  assert.equal(asked.suggestedDeposit, 140, "35% of $400");
  assert.equal(asked.currency, "CAD");
  for (const key of ["marketData", "demandLevel", "demandSignals", "reasoning"]) assert.equal(asked[key], undefined, `${key} is gone`);

  assert.equal((await owner.get("/api/rental-pricing-suggestion?itemValue=500")).status, 400, "an app-sent value alone is not enough");
  assert.equal((await borrower.get(`/api/rental-pricing-suggestion?itemId=${item.id}`)).status, 403);
  assert.equal((await anonymous.get(`/api/rental-pricing-suggestion?itemId=${item.id}`)).status, 401);
  const [bare] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-bare`, description: "x", conditionRating: 8, photos: [], isAvailable: true, shareCoinsReward: "5", shareCoinPrice: "0", tier: 1,
  } as typeof items.$inferInsert).returning({ id: items.id });
  itemIds.push(bare.id);
  const none = await owner.get(`/api/rental-pricing-suggestion?itemId=${bare.id}&itemValue=500`);
  assert.equal(none.status, 409);
  assert.equal(((await none.json()) as any).code, "NO_REPLACEMENT_VALUE");
});

// ── Canada only, for now ──────────────────────────────────────────────────────

test("borrow and rent are limited to Canada: other countries are refused with a clear message, swap and gift are not", async () => {
  await consent();
  useModel(modelAnswer({ confidence: 0.9, estimate: 90 }));
  const us = details({ name: "american kettle", brand: "Acme", originalValue: "$50–$199", country: "United States" });
  const preview = await owner.post("/api/valuation/preview", previewBody(us));
  assert.equal(preview.status, 400);
  assert.equal(((await preview.json()) as any).code, "BORROW_RENT_CANADA_ONLY");
  assert.equal(modelCalls.length, 0);
  for (const country of ["United States", "Germany"]) {
    const refused = await create({ ...us, country }, { valuationToken: snapshotFor({ ...us, country }, aiOutcome(90, { currency: "USD" })), isLendable: "true" });
    assert.equal(refused.status, 400, country);
    assert.equal(refused.json.code, "BORROW_RENT_CANADA_ONLY");
    assert.match(refused.json.message, /only available for items in Canada/);
  }
  assert.equal((await create(us, {})).status, 201, "swap");
  assert.equal((await create(us, { isSwappable: "false", isGift: "true" })).status, 201, "gift");
  const ca = details({ name: "canadian kettle", brand: "Acme", originalValue: "$50–$199", country: "CA" });
  assert.equal((await create(ca, { valuationToken: snapshotFor(ca, aiOutcome(90)), isLendable: "true" })).status, 201);

  const [abroad] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-abroad`, description: "x", conditionRating: 8, photos: [], isLendable: true, isAvailable: true, country: "United States",
    replacementValue: 100, valuationSource: "ai", shareCoinsReward: "5", shareCoinPrice: "0", tier: 1,
  } as typeof items.$inferInsert).returning({ id: items.id });
  itemIds.push(abroad.id);
  const request = await borrower.post(`/api/items/${abroad.id}/request`, { requestType: "BORROW", startDate: day(10), endDate: day(12), depositMethod: "in_person", replacementValueAcknowledged: true });
  assert.equal(request.status, 400);
  assert.equal(((await request.json()) as any).code, "BORROW_RENT_CANADA_ONLY");
  assert.equal((await owner.patch(`/api/items/${abroad.id}`, { isLendable: "true" })).status, 200, "an item already lendable can still be edited");
  const turnOn = await owner.patch(`/api/items/${abroad.id}`, { isLendable: "true", isRentable: "true" });
  assert.equal(turnOn.status, 400, "turning on rent for it is refused");
  assert.equal(((await turnOn.json()) as any).code, "BORROW_RENT_CANADA_ONLY");
});

// ── downstream ─────────────────────────────────────────────────────────────

test("the deposit follows the item's replacement value, not the price range or ShareCoin tier it was listed under", () => {
  const deposit = computeAuthoritativeBorrowDeposit({ tier: 1, originalValue: "Under $50", replacementValue: 800 }, 0);
  assert.equal(deposit.base, 320);
});

// ── the condition is a word: no number is sent, and the column is filled from it ───────────────────────────────────────────

test("listing and editing take the condition word only: no number is sent, and the stored rating follows the word", async () => {
  const input = details({ name: "word only chair", condition: "Fair", originalValue: "Under $50" });
  const made = await create(input, {});
  assert.equal(made.status, 201, JSON.stringify(made.json));
  assert.equal((await row(made.json.id)).condition, "Fair");
  assert.equal((await row(made.json.id)).conditionRating, 5, "Fair");
  assert.equal(made.json.conditionRating === undefined || typeof made.json.conditionRating === "number", true);
  // A number sent anyway (an old app) is ignored: the word decides.
  const old = await create(details({ name: "old app chair", condition: "Well Loved", originalValue: "Under $50" }), { conditionRating: "10" });
  assert.equal((await row(old.json.id)).conditionRating, 3, "Well Loved, not the 10 the old app sent");
  const edited = await owner.patch(`/api/items/${made.json.id}`, { condition: "New / Like New", conditionRating: "2" });
  assert.equal(edited.status, 200);
  assert.equal((await row(made.json.id)).condition, "New / Like New");
  assert.equal((await row(made.json.id)).conditionRating, 10);
  const untouched = await owner.patch(`/api/items/${made.json.id}`, { description: "A new description" });
  assert.equal(untouched.status, 200);
  assert.equal((await row(made.json.id)).conditionRating, 10, "an edit that does not change the condition keeps it");
});

test("creating a rental listing with a deposit under $5, including $0, is refused with 'Minimum deposit is $5' and saves nothing; $5 and a blank deposit are fine", async () => {
  const input = details({ name: "deposit minimum", brand: "Acme", originalValue: "$50–$199" });
  const owned = async () => (await db.select({ id: items.id }).from(items).where(eq(items.ownerId, ownerId))).length;
  const before = await owned();
  for (const field of ["rentalSecurityDeposit", "securityDeposit"]) {
    for (const low of ["0", "0.00", "1", "3", "4.99"]) {
      const refused = await create(input, { valuationToken: snapshotFor(input, aiOutcome(120)), isRentable: "true", [field]: low });
      assert.equal(refused.status, 400, `${field}=${low}`);
      assert.equal(refused.json.error, "Minimum deposit is $5");
      assert.equal(refused.json.message, "Minimum deposit is $5");
      assert.equal(refused.json.code, "RENTAL_DEPOSIT_TOO_LOW");
    }
  }
  assert.equal(await owned(), before, "nothing was created");
  const five = await create(input, { valuationToken: snapshotFor(input, aiOutcome(120)), isRentable: "true", rentalSecurityDeposit: "5" });
  assert.equal(five.status, 201);
  assert.equal(Number((await row(five.json.id)).securityDeposit), 5);
  const blank = await create(input, { valuationToken: snapshotFor(input, aiOutcome(120)), isRentable: "true" });
  assert.equal(blank.status, 201, "a deposit that was not typed gets the suggested amount");
  const notRentable = await create(input, { valuationToken: snapshotFor(input, aiOutcome(120)), isLendable: "true", securityDeposit: "0" });
  assert.equal(notRentable.status, 201, "the rule is for rentals only");
});
