import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, pool, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";

// Whether someone has seen the first-run tour is one flag on the account, so the web and the mobile app agree.

const UNIQUE = `tour-${Date.now()}`;
const PASSWORD = "Tour!42pass";
const userIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;
let counter = 0;

async function makeUser(label: string) {
  const n = ++counter;
  const [row] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-${label}`, password: await hashPassword(PASSWORD), emailVerified: true, handle: `${UNIQUE}h${n}`, displayName: `Name ${label}`, referralCode: `${UNIQUE}r${n}` })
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

const flag = async (client: Client) => ((await (await client.get("/api/user")).json()) as { onboardingTutorialCompletedAt: string | null }).onboardingTutorialCompletedAt;

before(async () => {
  ({ baseUrl, close: closeServer } = await startApp());
});

after(async () => {
  try {
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
    await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  } finally {
    await closeServer?.();
    await pool.end();
  }
});

test("a new account has not seen the tour; finishing or skipping saves it; asking again clears it", async () => {
  const user = await makeUser("flag");
  const client = await signIn(user);
  assert.equal(await flag(client), null, "not seen yet, and nothing was backfilled");

  const done = await client.post("/api/user/onboarding-tutorial", { completed: true });
  assert.equal(done.status, 200);
  assert.ok(await flag(client), "saved on the account");
  const [row] = await db.select().from(users).where(eq(users.id, user.id));
  assert.ok(row.onboardingTutorialCompletedAt instanceof Date);

  const again = await client.post("/api/user/onboarding-tutorial", { completed: false });
  assert.equal(again.status, 200);
  assert.equal(await flag(client), null, "Take the app tour clears it, so the tour starts again");
  assert.equal((await db.select().from(users).where(eq(users.id, user.id)))[0].onboardingTutorialCompletedAt, null);
});

test("it is the same account on every device, and one account's flag never touches another's", async () => {
  const a = await makeUser("device-a");
  const b = await makeUser("device-b");
  const phone = await signIn(a);
  const browser = await signIn(a);
  const other = await signIn(b);
  await phone.post("/api/user/onboarding-tutorial", { completed: true });
  assert.ok(await flag(browser), "the web sees what mobile saved");
  assert.equal(await flag(other), null);
});

test("it needs a sign-in and a true or false", async () => {
  const client = await signIn(await makeUser("bad-input"));
  const anonymous = new Client(baseUrl);
  await anonymous.fetchCsrfToken();
  assert.equal((await anonymous.post("/api/user/onboarding-tutorial", { completed: true })).status, 401);
  for (const bad of [{}, { completed: "true" }, { completed: 1 }, { completed: null }]) {
    assert.equal((await client.post("/api/user/onboarding-tutorial", bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(await flag(client), null);
});
