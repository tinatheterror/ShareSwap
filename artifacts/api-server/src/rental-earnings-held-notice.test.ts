import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, notifications, pool, userPushTokens, users } from "@workspace/db";
import { notifyEarningsOnHold } from "./rental-earnings-held-notice.js";
import { sendPushToUser } from "./push-notifications.js";

const unique = `on-hold-${Date.now()}`;
let ownerId = 0;
let itemId = 0;
let requestId = 0;
const realFetch = globalThis.fetch;
let sent: any[] = [];

before(async () => {
  const [owner] = await db.insert(users).values({ username: `${unique}-owner` }).returning({ id: users.id });
  ownerId = owner.id;
  const [item] = await db.insert(items).values({ ownerId, name: `${unique}-item`, description: "x", conditionRating: 5, photos: [], shareCoinsReward: "0" }).returning({ id: items.id });
  itemId = item.id;
  const [request] = await db.insert(itemRequests).values({ itemId, requesterId: ownerId, requestType: "RENT", status: "DEPOSIT_CONFIRMED" }).returning({ id: itemRequests.id });
  requestId = request.id;
  await db.insert(userPushTokens).values({ userId: ownerId, token: `ExponentPushToken[${unique}]` } as any);
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).includes("exp.host")) { sent.push(...JSON.parse(init.body)); return new Response(JSON.stringify({ data: [{ status: "ok" }] }), { status: 200 }); }
    return realFetch(url, init);
  }) as typeof fetch;
});
after(async () => {
  globalThis.fetch = realFetch;
  await db.delete(notifications).where(eq(notifications.userId, ownerId));
  await db.delete(userPushTokens).where(eq(userPushTokens.userId, ownerId));
  await db.delete(itemRequests).where(eq(itemRequests.id, requestId));
  await db.delete(items).where(eq(items.id, itemId));
  await db.delete(users).where(inArray(users.id, [ownerId]));
  await pool.end();
});

test("held earnings: the owner gets the in-app notification and a push that shows but does not buzz", async () => {
  sent = [];
  await notifyEarningsOnHold({ ownerId, itemId, itemName: "Cordless drill with a long name", requestId, netAmount: 47.5, chargedAt: new Date("2026-12-10T12:00:00Z") });
  const notes = await db.select().from(notifications).where(eq(notifications.userId, ownerId));
  assert.equal(notes.length, 1);
  assert.equal(notes[0].type, "rental_earnings_on_hold");
  assert.equal(notes[0].title, "Rental earnings on hold");
  assert.match(notes[0].message, /^Your \$47\.50 for "Cordless drill with …" is on hold\. It is available after the handoff, no earlier than Dec 13, 2026\.$/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, notes[0].title);
  assert.equal(sent[0].sound, undefined, "no sound");
});

test("a normal push still carries the sound, and the payments setting turns the quiet one off too", async () => {
  sent = [];
  await sendPushToUser(ownerId, { title: "Rental Payment Ready", body: "x" }, "payments");
  assert.equal(sent[0].sound, "default");
  assert.equal(sent[0].quiet, undefined, "the flag is not sent to Expo");

  sent = [];
  await db.execute(await import("drizzle-orm").then(({ sql }) => sql`INSERT INTO user_notification_prefs (user_id, payments) VALUES (${ownerId}, false) ON CONFLICT (user_id) DO UPDATE SET payments = false`));
  await notifyEarningsOnHold({ ownerId, itemId, itemName: "Drill", requestId, netAmount: 10 });
  assert.equal(sent.length, 0, "payments turned off: no push");
  assert.equal((await db.select().from(notifications).where(eq(notifications.userId, ownerId))).length, 2, "the in-app notification still arrives");
  await db.execute(await import("drizzle-orm").then(({ sql }) => sql`DELETE FROM user_notification_prefs WHERE user_id = ${ownerId}`));
});
