import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, pool, users } from "@workspace/db";
import { Client, startApp } from "./auth-test-client.js";
import { sentMail } from "./mail.js";

// An email sign-up keeps its address in `username` (the `email` column stays empty). Every place that looks an account up by address has
// to find it that way, whatever case the address is typed in; Google and Apple accounts are the other way round (a generated username,
// the address in `email`). These tests sign up through the real /api/register and then ask each endpoint.

const UNIQUE = `signup-lookup-${Date.now()}`;
const PASSWORD = "Lookup!4242pass";
const ADDRESS = `${UNIQUE}-tina@example.com`;
const userIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;
let signUpClient: Client;

const clearLimiters = () => pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%' OR key LIKE 'email-exists:%'");
const post = async (path: string, body: unknown, client = new Client(baseUrl)) => {
  const response = await client.post(path, body);
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> };
};
const signUp = async (username: string) => {
  const client = new Client(baseUrl);
  await client.fetchCsrfToken();
  const result = await post(
    "/api/register",
    { username, password: PASSWORD, acceptedTerms: true, firstName: "Tina", lastName: "Lee", dateOfBirth: "1990-01-01", region: "CA-ON" },
    client,
  );
  return { client, ...result };
};
const mailTo = (address: string) => sentMail.filter((m) => [m.to].flat().map((a) => String(a).toLowerCase()).includes(address.toLowerCase()));
const waitForMail = async (address: string, subject: RegExp) => {
  for (let i = 0; i < 40; i++) {
    const found = mailTo(address).filter((m) => subject.test(m.subject));
    if (found.length) return found;
    await new Promise((r) => setTimeout(r, 25));
  }
  return [];
};

before(async () => {
  ({ baseUrl, close: closeServer } = await startApp());
  await clearLimiters();
  // One real sign-up, typed with capitals the way a person might.
  const made = await signUp(ADDRESS.toUpperCase());
  assert.equal(made.status, 201, JSON.stringify(made.body));
  signUpClient = made.client;
  userIds.push(made.body.id);
});

after(async () => {
  try {
    if (userIds.length) {
      await pool.query("DELETE FROM notifications WHERE user_id = ANY($1::int[])", [userIds]).catch(() => {});
      await db.delete(users).where(inArray(users.id, userIds));
    }
    await clearLimiters();
  } finally {
    await closeServer?.();
    await pool.end();
  }
});

test("the sign-up stores the address in username (lowercased), with no email column value", async () => {
  const [row] = await db.select().from(users).where(eq(users.id, userIds[0]));
  assert.equal(row.username, ADDRESS);
  assert.equal(row.email, null);
  assert.equal(row.emailVerified, false);
});

test("email-exists finds the email sign-up, however the address is typed", async () => {
  await clearLimiters();
  for (const typed of [ADDRESS, ADDRESS.toUpperCase(), `  ${ADDRESS}  `]) {
    const result = await post("/api/auth/email-exists", { email: typed });
    assert.deepEqual(result, { status: 200, body: { exists: true, hasPassword: true, providers: [] } }, `typed ${typed}`);
  }
});

test("login finds the email sign-up by the address, in the case it was stored or any other", async () => {
  await clearLimiters();
  for (const typed of [ADDRESS, ADDRESS.toUpperCase()]) {
    const client = new Client(baseUrl);
    await client.fetchCsrfToken();
    const result = await post("/api/login", { username: typed, password: PASSWORD }, client);
    assert.equal(result.status, 200, `typed ${typed}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.id, userIds[0]);
  }
  const wrong = new Client(baseUrl);
  await wrong.fetchCsrfToken();
  assert.equal((await post("/api/login", { username: ADDRESS, password: "not-the-password" }, wrong)).status, 401);
});

test("resend-verification emails the address the account signed up with", async () => {
  // The sign-up itself sent the first email; make the one-a-minute limit allow another.
  await pool.query("UPDATE users SET email_verification_expires = now() + interval '23 hours' WHERE id = $1", [userIds[0]]);
  sentMail.length = 0;
  const result = await post("/api/auth/resend-verification", {}, signUpClient);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const sent = await waitForMail(ADDRESS, /verify/i);
  assert.equal(sent.length, 1);
});

test("forgot-password finds the email sign-up by its address, in any case, and sends the reset to it", async () => {
  for (const typed of [ADDRESS, ADDRESS.toUpperCase()]) {
    await clearLimiters();
    sentMail.length = 0;
    const result = await post("/api/auth/forgot-password", { email: typed });
    assert.equal(result.status, 200);
    const sent = await waitForMail(ADDRESS, /reset/i);
    assert.equal(sent.length, 1, `a reset email goes out for ${typed}`);
  }
  // An address nobody has gets the same answer and no email.
  await clearLimiters();
  sentMail.length = 0;
  assert.equal((await post("/api/auth/forgot-password", { email: `${UNIQUE}-nobody@example.com` })).status, 200);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(mailTo(`${UNIQUE}-nobody@example.com`).length, 0);
});

test("signing up again with the same address, in any case, is refused", async () => {
  await clearLimiters();
  for (const typed of [ADDRESS, ADDRESS.toUpperCase()]) {
    const again = await signUp(typed);
    assert.equal(again.status, 409, `typed ${typed}`);
    assert.equal(again.body.code, "EMAIL_ALREADY_REGISTERED");
  }
});

test("a Google account (generated username, address in email) is found by its address, and that address cannot be signed up again", async () => {
  await clearLimiters();
  const address = `${UNIQUE}-gina@example.com`;
  const [google] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-gina`, email: address, emailVerified: true, googleId: `${UNIQUE}-gid`, authProvider: "google", password: null })
    .returning({ id: users.id });
  userIds.push(google.id);

  assert.deepEqual(await post("/api/auth/email-exists", { email: address }), { status: 200, body: { exists: true, hasPassword: false, providers: ["google"] } });
  assert.deepEqual(await post("/api/auth/email-exists", { email: address.toUpperCase() }), { status: 200, body: { exists: true, hasPassword: false, providers: ["google"] } });

  const again = await signUp(address);
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "EMAIL_ALREADY_REGISTERED");
});

test("an address nobody has is still reported as not existing", async () => {
  await clearLimiters();
  assert.deepEqual(await post("/api/auth/email-exists", { email: `${UNIQUE}-nobody@example.com` }), {
    status: 200,
    body: { exists: false, hasPassword: false, providers: [] },
  });
});
