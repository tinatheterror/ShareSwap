import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { inArray } from "drizzle-orm";
import { db, pool, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";

const UNIQUE = `email-exists-${Date.now()}`;
const userIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;

const clearLimiter = () => pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'email-exists:%'");
const ask = async (email: unknown) => {
  const response = await new Client(baseUrl).post("/api/auth/email-exists", { email });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

async function makeUser(label: string, values: Partial<typeof users.$inferInsert>) {
  const username = `${UNIQUE}-${label}@example.com`;
  const [row] = await db.insert(users).values({ username, email: username, emailVerified: true, ...values }).returning({ id: users.id });
  userIds.push(row.id);
  return username;
}

before(async () => {
  ({ baseUrl, close: closeServer } = await startApp());
  await clearLimiter();
});

after(async () => {
  try {
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
    await clearLimiter();
  } finally {
    await closeServer?.();
    await pool.end();
  }
});

test("an address with no account is reported as not existing", async () => {
  await clearLimiter();
  assert.deepEqual(await ask(`${UNIQUE}-nobody@example.com`), { status: 200, body: { exists: false, hasPassword: false, providers: [] } });
});

test("an email account reports a password and no providers", async () => {
  await clearLimiter();
  const username = await makeUser("local", { password: await hashPassword("a-good-password"), authProvider: "local" });
  assert.deepEqual(await ask(username), { status: 200, body: { exists: true, hasPassword: true, providers: [] } });
});

test("an Apple-only account has no password and lists apple", async () => {
  await clearLimiter();
  const username = await makeUser("apple", { password: null, appleId: `${UNIQUE}-apple`, authProvider: "apple" });
  assert.deepEqual(await ask(username), { status: 200, body: { exists: true, hasPassword: false, providers: ["apple"] } });
});

test("a Google-only account has no password and lists google", async () => {
  await clearLimiter();
  const username = await makeUser("google", { password: null, googleId: `${UNIQUE}-google`, authProvider: "google" });
  assert.deepEqual(await ask(username), { status: 200, body: { exists: true, hasPassword: false, providers: ["google"] } });
});

test("an account with a password and both providers lists both", async () => {
  await clearLimiter();
  const username = await makeUser("both", { password: await hashPassword("a-good-password"), appleId: `${UNIQUE}-apple-b`, googleId: `${UNIQUE}-google-b` });
  assert.deepEqual(await ask(username), { status: 200, body: { exists: true, hasPassword: true, providers: ["apple", "google"] } });
});

test("the address is trimmed and lowercased before it is looked up", async () => {
  await clearLimiter();
  const username = await makeUser("case", { password: await hashPassword("a-good-password") });
  const result = await ask(`  ${username.toUpperCase()}  `);
  assert.equal(result.status, 200);
  assert.equal(result.body.exists, true);
});

test("a missing, malformed or oversized address is refused", async () => {
  await clearLimiter();
  for (const bad of [undefined, "", "   ", "no-at-sign", 42, `${"a".repeat(260)}@example.com`]) {
    assert.equal((await ask(bad)).status, 400, `refuses ${JSON.stringify(bad)?.slice(0, 20)}`);
  }
});

test("after 20 requests from one address the next is refused with 429", async () => {
  await clearLimiter();
  for (let i = 0; i < 20; i++) assert.equal((await ask(`${UNIQUE}-rate-${i}@example.com`)).status, 200);
  assert.equal((await ask(`${UNIQUE}-rate-over@example.com`)).status, 429);
  await clearLimiter();
});
