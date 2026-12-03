import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, pool, shareCoinsTransactions, users } from "@workspace/db";
import { Client, startApp } from "./auth-test-client.js";

// Any photo can be a profile photo (nothing is checked or sent to OpenAI). The first one earns 1 ShareCoin, once; replacing it earns
// nothing, and two uploads arriving together are paid once.

const UNIQUE = `profile-photo-${Date.now()}`;
const PASSWORD = "Photo!4242pass";
// A 1x1 PNG.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const userIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;

const uploadedUrls: string[] = [];
const upload = async (client: Client, filename = "photo.png") => {
  const response = await client.post("/api/users/profile-photo", { imageBase64: PNG_BASE64, mimeType: "image/png", filename });
  // Read a copy, so the caller can still read the body.
  const url = ((await response.clone().json().catch(() => ({}))) as { profilePhoto?: string }).profilePhoto;
  if (url) uploadedUrls.push(url);
  return response;
};

async function newMember(label: string) {
  const client = new Client(baseUrl);
  await client.fetchCsrfToken();
  const response = await client.post("/api/register", {
    username: `${UNIQUE}-${label}@example.com`,
    password: PASSWORD,
    acceptedTerms: true,
    firstName: "Pat",
    lastName: "Photo",
    dateOfBirth: "1990-01-01",
    region: "CA-ON",
  });
  const body = (await response.json()) as { id: number };
  assert.equal(response.status, 201, JSON.stringify(body));
  userIds.push(body.id);
  await client.fetchCsrfToken();
  return { client, id: body.id };
}
const coins = async (id: number) => {
  const [row] = await db.select({ shareCoins: users.shareCoins, flag: users.hasUploadedProfilePhoto, photo: users.profilePhoto }).from(users).where(eq(users.id, id));
  return row;
};
const bonusRows = async (id: number) =>
  (await db.select().from(shareCoinsTransactions).where(eq(shareCoinsTransactions.userId, id))).filter((t) => t.description === "Profile Photo Upload Bonus");

before(async () => {
  ({ baseUrl, close: closeServer } = await startApp());
  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
});

after(async () => {
  try {
    if (userIds.length) {
      // Without Object Storage the photos are written under ./uploads: take them away again.
      for (const photo of uploadedUrls) if (photo.startsWith("/uploads/")) fs.rmSync(path.join("./uploads", path.basename(photo)), { force: true });
      await pool.query("DELETE FROM notifications WHERE user_id = ANY($1::int[])", [userIds]).catch(() => {});
      await pool.query("DELETE FROM share_coins_transactions WHERE user_id = ANY($1::int[])", [userIds]).catch(() => {});
      await db.delete(users).where(inArray(users.id, userIds));
    }
  } finally {
    await closeServer?.();
    await pool.end();
  }
});

test("the first profile photo is saved without any check and earns 1 ShareCoin", async () => {
  const { client, id } = await newMember("first");
  const before = await coins(id);
  const response = await upload(client);
  const body = (await response.json()) as Record<string, any>;
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.shareCoinsAwarded, 1);
  assert.equal(body.hasAlreadyEarnedBonus, false);
  assert.equal("validationStatus" in body, false, "no photo check result any more");

  const after = await coins(id);
  assert.equal(after.flag, true);
  assert.equal(after.photo, body.profilePhoto);
  assert.equal(Number(after.shareCoins), Number(before.shareCoins) + 1);
  assert.equal((await bonusRows(id)).length, 1);
});

test("replacing the photo earns nothing and does not add another bonus row", async () => {
  const { client, id } = await newMember("replace");
  const first = (await (await upload(client)).json()) as Record<string, any>;
  const afterFirst = await coins(id);

  const response = await upload(client, "second.png");
  const body = (await response.json()) as Record<string, any>;
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.shareCoinsAwarded, 0);
  assert.equal(body.hasAlreadyEarnedBonus, true);
  assert.notEqual(body.profilePhoto, first.profilePhoto, "the new photo replaces the old one");

  const afterSecond = await coins(id);
  assert.equal(afterSecond.photo, body.profilePhoto);
  assert.equal(Number(afterSecond.shareCoins), Number(afterFirst.shareCoins));
  assert.equal((await bonusRows(id)).length, 1);
});

test("two uploads at the same moment are paid once", async () => {
  const { client, id } = await newMember("race");
  const before = await coins(id);
  const results = await Promise.all([upload(client, "a.png"), upload(client, "b.png")]);
  const bodies = (await Promise.all(results.map((r) => r.json()))) as Record<string, any>[];
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  assert.equal(bodies.filter((b) => b.shareCoinsAwarded === 1).length, 1);
  assert.equal((await bonusRows(id)).length, 1);
  assert.equal(Number((await coins(id)).shareCoins), Number(before.shareCoins) + 1);
});

test("something that is not an image is refused and earns nothing", async () => {
  const { client, id } = await newMember("notimage");
  const response = await client.post("/api/users/profile-photo", {
    imageBase64: Buffer.from("not an image at all").toString("base64"),
    mimeType: "image/png",
    filename: "x.png",
  });
  assert.ok(response.status >= 400, `status ${response.status}`);
  const row = await coins(id);
  assert.equal(row.flag, false);
  assert.equal((await bonusRows(id)).length, 0);
});
