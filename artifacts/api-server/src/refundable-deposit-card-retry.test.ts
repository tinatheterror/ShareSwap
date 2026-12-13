/**
 * A borrower whose card is refused for the refundable deposit charge can pay with another card.
 *
 * The charge is made off-session with the saved card, so a bank that insists on 3D Secure (a card that always authenticates) refuses it with
 * `authentication_required`. That used to be a 500, and the idempotency key (request + amount only) made Stripe replay the first failure for
 * any later card. Now: a card error is a 402 with the "extra verification" message, the request is left as it was, and the key names the card
 * and the attempt, so the next card (or the same card, after a decline) is a fresh payment.
 *
 * The fake Stripe copies the one rule that matters here: a key's FIRST answer is replayed for every later request with that key (an error
 * included), and the same key with different parameters is refused.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, messages, notifications, pool, users } from "@workspace/db";
import { CARD_VERIFICATION_MESSAGE, CARD_VERIFICATION_REQUIRED_CODE } from "./card-verification.js";
import { processingFeeFor } from "./deposit-bands.js";
import { confirmRefundableDeposit } from "./routes/routes.js";

const UNIQUE = `refundable-card-retry-${Date.now()}`;

type Behaviour = "authenticate" | "decline" | "ok" | "outage";
const cardBehaviour: Record<string, Behaviour> = {
  pm_always_authenticate: "authenticate",
  pm_declined: "decline",
  pm_good: "ok",
  pm_outage: "outage",
};

function fakeStripe() {
  const calls: { params: any; key: string }[] = [];
  const replay = new Map<string, { fingerprint: string; outcome: { error: any } | { intent: any } }>();
  let seq = 0;
  return {
    calls,
    paymentIntents: {
      create: async (params: any, opts: { idempotencyKey: string }) => {
        calls.push({ params, key: opts.idempotencyKey });
        const fingerprint = JSON.stringify([params.amount, params.currency, params.customer, params.payment_method]);
        const seen = replay.get(opts.idempotencyKey);
        if (seen) {
          if (seen.fingerprint !== fingerprint) throw Object.assign(new Error("Keys for idempotent requests can only be used with the same parameters"), { type: "StripeIdempotencyError" });
          if ("error" in seen.outcome) throw seen.outcome.error;
          return seen.outcome.intent;
        }
        const behaviour = cardBehaviour[params.payment_method] ?? "ok";
        let outcome: { error: any } | { intent: any };
        if (behaviour === "authenticate") {
          outcome = { error: Object.assign(new Error("Your card was declined. This transaction requires authentication."), { type: "StripeCardError", code: "authentication_required", raw: { type: "card_error", code: "authentication_required" } }) };
        } else if (behaviour === "decline") {
          outcome = { error: Object.assign(new Error("Your card was declined."), { type: "StripeCardError", code: "card_declined", decline_code: "generic_decline", raw: { type: "card_error", code: "card_declined" } }) };
        } else if (behaviour === "outage") {
          outcome = { error: Object.assign(new Error("connection reset"), { type: "StripeConnectionError" }) };
        } else {
          const id = `pi_${UNIQUE}_${++seq}`;
          outcome = { intent: { id, client_secret: `${id}_secret`, status: "succeeded", amount: params.amount, currency: params.currency, metadata: params.metadata, payment_method: params.payment_method } };
        }
        replay.set(opts.idempotencyKey, { fingerprint, outcome });
        if ("error" in outcome) throw outcome.error;
        return outcome.intent;
      },
      retrieve: async (id: string) => ({ id, status: "succeeded" }),
    },
  } as any;
}

const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
let ownerId: number;
let itemId: number;

async function borrowerWithCard(paymentMethodId: string) {
  const [u] = await db.insert(users).values({
    username: `${UNIQUE}-borrower-${userIds.length}`, emailVerified: true, trustScore: 0, shareCoins: "100",
    stripeCustomerId: `cus_${UNIQUE}`, stripePaymentMethodId: paymentMethodId,
  }).returning({ id: users.id });
  userIds.push(u.id);
  return u.id;
}

async function chargedBorrow(requesterId: number) {
  const [r] = await db.insert(itemRequests).values({
    itemId, requesterId, requestType: "BORROW", status: "ACCEPTED", depositMethod: "in_app",
    startDate: new Date(Date.now() + 3_600_000), endDate: new Date(Date.now() + 3 * 86_400_000),
    maxLiabilityAmount: "200.00", depositMode: "refundable_charge", depositSelectionState: "consent_required",
  }).returning();
  requestIds.push(r.id);
  return r;
}

const load = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];
const switchCard = (userId: number, paymentMethodId: string) => db.update(users).set({ stripePaymentMethodId: paymentMethodId }).where(eq(users.id, userId));

before(async () => {
  const [owner] = await db.insert(users).values({ username: `${UNIQUE}-owner`, trustScore: 100 }).returning({ id: users.id });
  ownerId = owner.id;
  userIds.push(owner.id);
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-item`, description: "card retry test", category: "Home & Kitchen", tier: 2, conditionRating: 4, photos: [],
    shareCoinsReward: "0", shareCoinPrice: "0", replacementValue: 200,
  }).returning({ id: items.id });
  itemId = item.id;
  itemIds.push(item.id);
});

after(async () => {
  if (requestIds.length) {
    await db.delete(messages).where(inArray(messages.requestId, requestIds));
    await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
    await pool.query("DELETE FROM sharecoin_holds WHERE request_id = ANY($1)", [requestIds]);
    await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
  }
  if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  await pool.end();
});

test("an always-authenticate card is a 402 with the extra-verification message, and the request is left clean", async () => {
  const userId = await borrowerWithCard("pm_always_authenticate");
  const request = await chargedBorrow(userId);
  const stripe = fakeStripe();
  const result = await confirmRefundableDeposit({ requestId: request.id, userId, stripeClient: stripe });
  assert.equal(result.status, 402, JSON.stringify(result.body));
  assert.equal(result.body.code, CARD_VERIFICATION_REQUIRED_CODE);
  assert.equal(result.body.error, "Your bank needs extra verification for this card. Try a different card.");
  assert.equal(result.body.error, CARD_VERIFICATION_MESSAGE);
  assert.equal(stripe.calls.length, 1);
  const after = await load(request.id);
  assert.equal(after.status, "ACCEPTED", "still waiting for the deposit");
  assert.equal(after.depositPaymentIntentId, null, "no payment recorded");
  assert.equal(after.depositStatus, null);
  assert.equal(after.trustDepositAmount, null);
  assert.equal(after.depositConsentAt, null);
  assert.equal(after.depositHoldAttemptNum, 1, "the next try is a new attempt");
});

test("fail with an always-authenticate card, then pay with a different card: the second payment goes through", async () => {
  const userId = await borrowerWithCard("pm_always_authenticate");
  const request = await chargedBorrow(userId);
  const stripe = fakeStripe();

  const failed = await confirmRefundableDeposit({ requestId: request.id, userId, stripeClient: stripe });
  assert.equal(failed.status, 402);
  assert.equal(failed.body.code, CARD_VERIFICATION_REQUIRED_CODE);

  await switchCard(userId, "pm_good");
  const paid = await confirmRefundableDeposit({ requestId: request.id, userId, stripeClient: stripe });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(paid.body.selectionState, "confirmed");

  assert.equal(stripe.calls.length, 2);
  assert.notEqual(stripe.calls[0].key, stripe.calls[1].key, "a different card and attempt is a different payment");
  assert.match(stripe.calls[0].key, /pm_always_authenticate/);
  assert.match(stripe.calls[1].key, /pm_good/);
  assert.equal(stripe.calls[1].params.payment_method, "pm_good");
  const deposit = Number(paid.body.depositAmount);
  assert.equal(stripe.calls[1].params.amount, Math.round((deposit + processingFeeFor(deposit)) * 100), "the deposit and its fee, as one payment");

  const done = await load(request.id);
  assert.equal(done.status, "DEPOSIT_CONFIRMED");
  assert.equal(done.depositStatus, "held");
  assert.equal(done.depositMode, "refundable_charge");
  assert.ok(done.depositPaymentIntentId);
  assert.ok(done.depositConsentAt);
});

test("the same key would have replayed the first failure: the old key shape is refused by the fake as Stripe would", async () => {
  const stripe = fakeStripe();
  const base = { amount: 12490, currency: "cad", customer: "cus_x", confirm: true, off_session: true };
  const key = "refundable-deposit-1-12490"; // what the key was before: request and amount only
  await assert.rejects(() => stripe.paymentIntents.create({ ...base, payment_method: "pm_always_authenticate" }, { idempotencyKey: key }), /authentication/);
  await assert.rejects(() => stripe.paymentIntents.create({ ...base, payment_method: "pm_good" }, { idempotencyKey: key }), /same parameters/);
});

test("the same card again after a decline is a new attempt too, and a bank that now says yes is charged", async () => {
  const userId = await borrowerWithCard("pm_declined");
  const request = await chargedBorrow(userId);
  const stripe = fakeStripe();
  const declined = await confirmRefundableDeposit({ requestId: request.id, userId, stripeClient: stripe });
  assert.equal(declined.status, 402);
  assert.equal(declined.body.code, "card_declined");
  assert.notEqual(declined.body.code, CARD_VERIFICATION_REQUIRED_CODE);
  assert.equal((await load(request.id)).status, "ACCEPTED");

  cardBehaviour.pm_declined = "ok"; // the card was topped up
  try {
    const paid = await confirmRefundableDeposit({ requestId: request.id, userId, stripeClient: stripe });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.notEqual(stripe.calls[0].key, stripe.calls[1].key, "the attempt moved on, so the decline was not replayed");
  } finally {
    cardBehaviour.pm_declined = "decline";
  }
});

test("a retry of the same attempt (a timeout, a double tap) keeps the same key, so Stripe finds the same payment", async () => {
  const userId = await borrowerWithCard("pm_outage");
  const request = await chargedBorrow(userId);
  const stripe = fakeStripe();
  for (let i = 0; i < 2; i += 1) await assert.rejects(() => confirmRefundableDeposit({ requestId: request.id, userId, stripeClient: stripe }), /connection reset/);
  assert.equal(stripe.calls.length, 2);
  assert.equal(stripe.calls[0].key, stripe.calls[1].key);
  assert.match(stripe.calls[0].key, new RegExp(`^refundable-deposit-${request.id}-\\d+-pm_outage-0$`));
});

test("an error that is not a card error is still an error, and does not use up an attempt", async () => {
  const userId = await borrowerWithCard("pm_outage");
  const request = await chargedBorrow(userId);
  await assert.rejects(() => confirmRefundableDeposit({ requestId: request.id, userId, stripeClient: fakeStripe() }), /connection reset/);
  const after = await load(request.id);
  assert.equal(after.status, "ACCEPTED");
  assert.equal(after.depositHoldAttemptNum, 0);
});
