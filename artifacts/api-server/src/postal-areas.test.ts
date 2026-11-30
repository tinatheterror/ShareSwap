import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, items, pool, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { NOT_IN_CANADA_MESSAGE, normalizeFsa, normalizeRadius } from "./postal-areas.js";
import { LOCATION_REPAIR_MARKER, SNAP_MAX_KM, repairLocationsToPostalAreas, snapListingsToPostalAreas } from "./startup-migrations.js";

// Location is a Canadian postal area looked up in our own table: setup, listings and the repair of old rows all go through it.

const UNIQUE = `pa-${Date.now()}`;
const PASSWORD = "Postal!42";
const userIds: number[] = [];
const itemIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;
let counter = 0;

async function makeUser(label: string, extra: Partial<typeof users.$inferInsert> = {}) {
  const n = ++counter;
  const [row] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-${label}`, password: await hashPassword(PASSWORD), emailVerified: true, handle: `${UNIQUE}h${n}`, displayName: `Name ${label}`, referralCode: `${UNIQUE}r${n}`, ...extra })
    .returning();
  userIds.push(row.id);
  return row;
}

async function signIn(user: { username: string }) {
  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  const client = new Client(baseUrl);
  assert.equal((await client.post("/api/login", { username: user.username, password: PASSWORD })).status, 200);
  await client.fetchCsrfToken();
  return client;
}

const listingForm = (extra: Record<string, string> = {}) => {
  const form = new FormData();
  form.set("name", `${UNIQUE}-item-${++counter}`);
  form.set("description", "A listing");
  form.set("isSwappable", "true");
  form.set("condition", "Good");
  form.set("originalValue", "Under $50");
  for (const [key, value] of Object.entries(extra)) form.set(key, value);
  return form;
};

before(async () => {
  ({ baseUrl, close: closeServer } = await startApp());
});

after(async () => {
  try {
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    if (userIds.length) {
      for (const table of ["notifications", "reputation_activities", "share_coins_transactions", "user_achievements"]) {
        await pool.query(`DELETE FROM ${table} WHERE user_id = ANY($1)`, [userIds]);
      }
      await db.delete(users).where(inArray(users.id, userIds));
    }
    await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  } finally {
    await closeServer?.();
    await pool.end();
  }
});

test("a postal area is the first three characters of a real Canadian postal code", () => {
  assert.equal(normalizeFsa("V6B"), "V6B");
  assert.equal(normalizeFsa("  v6b "), "V6B");
  assert.equal(normalizeFsa("V6B 1A1"), "V6B");
  assert.equal(normalizeFsa("v6b-1a1"), "V6B");
  for (const bad of ["", "V6", "V6B1", "V6B1A", "D6B", "W1A", "V6D", "V66", "123", "90210", "SW1A 1AA", "Vancouver", "V6B 1AA", null, undefined, 6, {}]) {
    assert.equal(normalizeFsa(bad), null, String(bad));
  }
  assert.equal(normalizeRadius(undefined), 25);
  assert.equal(normalizeRadius(10), 10);
  assert.equal(normalizeRadius("50"), 50);
  for (const bad of [0, -5, 201, 2.5, "abc", {}]) assert.equal(normalizeRadius(bad), null, String(bad));
});

test("the area lookup answers with the area's name, and says Canada only for anything else", async () => {
  const client = await signIn(await makeUser("lookup"));
  const found = await client.get("/api/geo/postal/v6b");
  assert.equal(found.status, 200);
  assert.deepEqual(await found.json(), { fsa: "V6B", name: "Vancouver", province: "BC" });
  const withRest = await client.get(`/api/geo/postal/${encodeURIComponent("M5V 2T6")}`);
  assert.equal(((await withRest.json()) as { name: string }).name, "Downtown Toronto");

  for (const bad of ["90210", "SW1A", "X9Z", "Vancouver"]) {
    const response = await client.get(`/api/geo/postal/${encodeURIComponent(bad)}`);
    assert.equal(response.status, 404, bad);
    assert.deepEqual(await response.json(), { code: "NOT_IN_CANADA", error: NOT_IN_CANADA_MESSAGE });
  }
  assert.equal((await new Client(baseUrl).get("/api/geo/postal/V6B")).status, 401, "sign-in needed");
});

test("saving a location stores the area, its centre and the radius, and never trusts coordinates from the client", async () => {
  const user = await makeUser("save");
  const client = await signIn(user);

  const response = await client.post("/api/user/location", { postalCode: "v6b 1a1", radius: 10, latitude: 1, longitude: 2, city: "Nowhere" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, fsa: "V6B", name: "Vancouver", province: "BC", radius: 10 });
  const [row] = await db.select().from(users).where(eq(users.id, user.id));
  assert.equal(row.defaultPostalCode, "V6B");
  assert.equal(row.defaultCity, "Vancouver");
  assert.equal(Number(row.defaultLatitude), 49.2788);
  assert.equal(Number(row.defaultLongitude), -123.1139);
  assert.equal(row.locationRadius, 10);
  assert.equal(row.hasCompletedLocationSetup, true);
  const me = (await (await client.get("/api/user")).json()) as { defaultLatitude: string; hasCompletedLocationSetup: boolean };
  assert.equal(Number(me.defaultLatitude), 49.2788, "the signed-in member can read their own centre point");

  const outside = await client.post("/api/user/location", { postalCode: "90210", radius: 10 });
  assert.equal(outside.status, 422);
  assert.deepEqual(await outside.json(), { code: "NOT_IN_CANADA", error: NOT_IN_CANADA_MESSAGE });
  assert.equal((await client.post("/api/user/location", { postalCode: "V6B", radius: 0 })).status, 400);
  const [unchanged] = await db.select().from(users).where(eq(users.id, user.id));
  assert.equal(unchanged.defaultPostalCode, "V6B", "a refused save changes nothing");
});

test("a new member without a location is not marked complete, and the profile route cannot set a postal code around the check", async () => {
  const user = await makeUser("profile");
  const client = await signIn(user);
  assert.equal(((await (await client.get("/api/user")).json()) as { hasCompletedLocationSetup: boolean }).hasCompletedLocationSetup, false);
  await client.patch("/api/user-profile", { bio: "hello", defaultPostalCode: "90210" });
  const [row] = await db.select().from(users).where(eq(users.id, user.id));
  assert.equal(row.defaultPostalCode, null);
});

test("IP and outside geocoding endpoints are gone", async () => {
  const client = await signIn(await makeUser("gone"));
  assert.equal((await client.get("/api/geo/detect")).status, 404);
  assert.equal((await client.get("/api/geo/geocode?query=V6B")).status, 404);
});

test("a listing is placed by the server: its postal area, else its owner's area; client coordinates are ignored", async () => {
  const owner = await makeUser("lister", { defaultPostalCode: "M5V", defaultCity: "Downtown Toronto", defaultLatitude: "43.640400", defaultLongitude: "-79.399500", hasCompletedLocationSetup: true });
  const client = await signIn(owner);
  const save = async (response: Response) => {
    assert.equal(response.status, 201, await response.clone().text());
    const { id } = (await response.json()) as { id: number };
    itemIds.push(id);
    const [row] = await db.select().from(items).where(eq(items.id, id));
    return row;
  };

  const own = await save(await client.postForm("/api/items", listingForm()));
  assert.equal(Number(own.latitude), 43.6404, "no postal code: the owner's area");
  assert.equal(own.address, "M5V");

  const typed = await save(await client.postForm("/api/items", listingForm({ postalCode: "v6b", latitude: "10", longitude: "20" })));
  assert.equal(Number(typed.latitude), 49.2788, "the typed area wins and the client's 10/20 is ignored");
  assert.equal(Number(typed.longitude), -123.1139);
  assert.equal(typed.address, "V6B");
  assert.equal(typed.city, "Vancouver");
  assert.equal(typed.state, "BC");

  const outside = await client.postForm("/api/items", listingForm({ postalCode: "90210" }));
  assert.equal(outside.status, 422);
  assert.deepEqual(await outside.json(), { code: "NOT_IN_CANADA", error: NOT_IN_CANADA_MESSAGE });

  const moved = await client.patchForm(`/api/items/${typed.id}`, (() => { const form = new FormData(); form.set("postalCode", "T2P"); return form; })());
  assert.equal(moved.status, 200, await moved.clone().text());
  const [after] = await db.select().from(items).where(eq(items.id, typed.id));
  assert.equal(Number(after.latitude), 51.0708, "editing the postal code moves the listing");
  assert.equal(after.address, "T2P");
  const refused = await client.patchForm(`/api/items/${typed.id}`, (() => { const form = new FormData(); form.set("postalCode", "90210"); return form; })());
  assert.equal(refused.status, 422);
  const [stayed] = await db.select().from(items).where(eq(items.id, typed.id));
  assert.equal(stayed.address, "T2P", "a refused edit changes nothing");
});

test("the one-off repair keeps real areas, clears text from the postal code, resets the rest, and gives listings coordinates", async () => {
  const mobileStyle = await makeUser("mobile-style", { defaultPostalCode: "Surrey ", defaultCity: "Surrey ", hasCompletedLocationSetup: true });
  const typedCity = await makeUser("typed-city", { defaultPostalCode: "Vancouver", defaultCity: null, hasCompletedLocationSetup: true });
  const realArea = await makeUser("real-area", { defaultPostalCode: "v3s 1a1", defaultCity: "vancouver", hasCompletedLocationSetup: true });
  const neverSet = await makeUser("never-set", { hasCompletedLocationSetup: false });
  const [fromOwner] = await db.insert(items).values({ ownerId: realArea.id, name: `${UNIQUE}-from-owner`, description: "d", conditionRating: 3, photos: ["/uploads/p.jpg"], shareCoinsReward: "0", isGift: true } as any).returning();
  const [fromArea] = await db.insert(items).values({ ownerId: mobileStyle.id, name: `${UNIQUE}-from-area`, description: "d", conditionRating: 3, photos: ["/uploads/p.jpg"], shareCoinsReward: "0", isGift: true, address: "M5V" } as any).returning();
  const [stranded] = await db.insert(items).values({ ownerId: mobileStyle.id, name: `${UNIQUE}-stranded`, description: "d", conditionRating: 3, photos: ["/uploads/p.jpg"], shareCoinsReward: "0", isGift: true } as any).returning();
  itemIds.push(fromOwner.id, fromArea.id, stranded.id);

  await pool.query("DELETE FROM scheduled_job_runs WHERE job_name = $1", [LOCATION_REPAIR_MARKER]);
  const result = await repairLocationsToPostalAreas();
  assert.ok(result, "ran");
  assert.equal(await repairLocationsToPostalAreas(), null, "and only once");

  const row = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0];
  const kept = await row(realArea.id);
  assert.equal(kept.defaultPostalCode, "V3S");
  assert.ok(kept.defaultCity && kept.defaultCity !== "vancouver", "the city is the area's name");
  assert.ok(kept.defaultLatitude !== null);
  assert.equal(kept.hasCompletedLocationSetup, true, "a real area needs no new setup");

  const cleaned = await row(mobileStyle.id);
  assert.equal(cleaned.defaultPostalCode, null, "a city is not a postal code");
  assert.equal(cleaned.defaultCity, "Surrey", "the city is kept, trimmed");
  assert.equal(cleaned.hasCompletedLocationSetup, false, "no centre point: asked once more");
  const moved = await row(typedCity.id);
  assert.equal(moved.defaultPostalCode, null);
  assert.equal(moved.defaultCity, "Vancouver", "the typed text moves to the city");
  assert.equal((await row(neverSet.id)).hasCompletedLocationSetup, false);

  const listing = async (id: number) => (await db.select().from(items).where(eq(items.id, id)))[0];
  assert.ok((await listing(fromOwner.id)).latitude !== null, "from the owner's centre point");
  assert.equal(Number((await listing(fromArea.id)).latitude), 43.6404, "from the item's own postal area first");
  assert.equal((await listing(stranded.id)).latitude, null, "no area and an owner without one: left alone");
});

test("listings with precise coordinates move to a postal area's centre; ones abroad take their owner's area, or none", async () => {
  const withArea = await makeUser("snap-owner", { defaultPostalCode: "T2P", defaultCity: "Calgary", defaultLatitude: "51.070800", defaultLongitude: "-113.693100", hasCompletedLocationSetup: true });
  const withoutArea = await makeUser("snap-owner-none", { hasCompletedLocationSetup: false });
  const listing = async (ownerId: number, label: string, latitude: string | null, longitude: string | null, extra: Record<string, unknown> = {}) => {
    const [row] = await db.insert(items).values({ ownerId, name: `${UNIQUE}-${label}`, description: "d", conditionRating: 3, photos: ["/uploads/p.jpg"], shareCoinsReward: "0", isGift: true, latitude, longitude, ...extra } as any).returning();
    itemIds.push(row.id);
    return row;
  };
  // Near downtown Vancouver, but not at any area's centre.
  const nearVancouver = await listing(withArea.id, "near-van", "49.26087240", "-123.11395200");
  // The old IP lookup put some listings in Romania and England.
  const abroad = await listing(withArea.id, "abroad", "44.15618730", "28.60940670");
  const abroadNoOwnerArea = await listing(withoutArea.id, "abroad-none", "52.13564960", "1.50042280");
  // Already exactly at an area's centre, and one that is not in the run at all.
  const alreadyArea = await listing(withArea.id, "already", "49.27880000", "-123.11390000", { address: "V6B", city: "Vancouver", state: "BC" });
  const outOfScope = await listing(withArea.id, "out-of-scope", "49.26087240", "-123.11395200");
  const noCoordinates = await listing(withArea.id, "no-coords", null, null);

  const result = await snapListingsToPostalAreas({ itemIds: [nearVancouver.id, abroad.id, abroadNoOwnerArea.id, alreadyArea.id, noCoordinates.id] });
  assert.deepEqual(result, { snapped: 1, fromOwner: 1, cleared: 1 });

  const row = async (id: number) => (await db.select().from(items).where(eq(items.id, id)))[0];
  const snapped = await row(nearVancouver.id);
  assert.ok(snapped.address && /^V\d[A-Z]$/.test(snapped.address), "an area code is saved");
  assert.equal(snapped.state, "BC");
  assert.ok(Number(snapped.latitude) !== 49.2608724, "the precise point is gone");
  const [area] = (await pool.query("SELECT latitude, longitude FROM postal_areas WHERE fsa = $1", [snapped.address])).rows;
  assert.equal(Number(snapped.latitude), Number(area.latitude), "and it is that area's centre");
  assert.equal(Number(snapped.longitude), Number(area.longitude));
  assert.ok(Math.hypot(Number(snapped.latitude) - 49.2608724, (Number(snapped.longitude) + 123.113952) * Math.cos(0.86)) * 111.2 <= SNAP_MAX_KM);

  const fromOwner = await row(abroad.id);
  assert.equal(Number(fromOwner.latitude), 51.0708, "outside Canada: the owner's area");
  assert.equal(fromOwner.address, "T2P");
  assert.equal(fromOwner.state, "AB");

  const cleared = await row(abroadNoOwnerArea.id);
  assert.equal(cleared.latitude, null, "no owner area: no coordinates");
  assert.equal(cleared.address, null);

  const untouched = await row(alreadyArea.id);
  assert.equal(Number(untouched.latitude), 49.2788);
  assert.equal(untouched.updatedAt?.getTime(), alreadyArea.updatedAt?.getTime(), "already at an area's centre: not rewritten");
  assert.equal(Number((await row(outOfScope.id)).latitude), 49.2608724, "a listing outside the run is left alone");
  assert.equal((await row(noCoordinates.id)).latitude, null);

  assert.deepEqual(await snapListingsToPostalAreas({ itemIds: [nearVancouver.id, abroad.id, abroadNoOwnerArea.id] }), { snapped: 0, fromOwner: 0, cleared: 0 }, "a second run finds nothing to change");
});

test("the one-off snap leaves a marker with what each listing had, and runs only once", async () => {
  await pool.query("DELETE FROM scheduled_job_runs WHERE job_name = 'migration:snap-listings-to-areas'");
  const owner = await makeUser("snap-marker");
  const [mine] = await db.insert(items).values({ ownerId: owner.id, name: `${UNIQUE}-marker`, description: "d", conditionRating: 3, photos: ["/uploads/p.jpg"], shareCoinsReward: "0", isGift: true, latitude: "44.15618730", longitude: "28.60940670" } as any).returning();
  itemIds.push(mine.id);
  const first = await snapListingsToPostalAreas();
  assert.ok(first, "ran");
  assert.equal(await snapListingsToPostalAreas(), null, "and only once");
  const [marker] = (await pool.query("SELECT state FROM scheduled_job_runs WHERE job_name = 'migration:snap-listings-to-areas'")).rows;
  assert.deepEqual(marker.state.before[mine.id], { latitude: 44.1561873, longitude: 28.6094067 }, "the old point is kept so it can be put back");
  assert.equal((await db.select().from(items).where(eq(items.id, mine.id)))[0].latitude, null);
});
