import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, pool, users, wishlists } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { checkSignUpName, EMAIL_ALREADY_REGISTERED_MESSAGE } from "./sign-up.js";
import { resendCooldownRemaining, VERIFICATION_TOKEN_LIFETIME_MS } from "./verification-resend.js";

const UNIQUE = `signup-${Date.now()}`;
const PASSWORD = "SignUpFlow!4242";
const userIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;
let counter = 0;

const clearAuthLimiter = () => pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");

async function makeUser(label: string, emailVerified: boolean) {
  const n = ++counter;
  const [row] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-${label}@example.com`, password: await hashPassword(PASSWORD), emailVerified, handle: `${UNIQUE}h${n}`, displayName: `Name ${label}`, referralCode: `${UNIQUE}r${n}` })
    .returning();
  userIds.push(row.id);
  return row;
}

async function signIn(user: { username: string }) {
  await clearAuthLimiter();
  const client = new Client(baseUrl);
  assert.equal((await client.post("/api/login", { username: user.username, password: PASSWORD })).status, 200);
  await client.fetchCsrfToken();
  return client;
}

const registration = (label: string, extra: Record<string, unknown> = {}) => ({
  username: `${UNIQUE}-${label}@example.com`,
  password: PASSWORD,
  firstName: "Tina",
  lastName: "Lee",
  acceptedTerms: true,
  dateOfBirth: "1990-05-05",
  region: "CA-ON",
  ...extra,
});

before(async () => {
  ({ baseUrl, close: closeServer } = await startApp());
});

after(async () => {
  try {
    await pool.query("DELETE FROM users WHERE username LIKE $1", [`${UNIQUE}-reg%`]);
    if (userIds.length) {
      await db.delete(wishlists).where(inArray(wishlists.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
    await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%' OR key LIKE 'wishlist-unverified%'");
  } finally {
    await closeServer?.();
    await pool.end();
  }
});

test("a name is a first and a last name, shown to others as the first name and the last initial", () => {
  const ok = checkSignUpName("  Tina ", "lee");
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual([ok.fullName, ok.displayName], ["Tina lee", "Tina L."]);
  assert.deepEqual(checkSignUpName("Tina", ""), { ok: false, code: "LAST_NAME_REQUIRED", message: "Please enter your last name." });
  assert.equal(checkSignUpName("   ", "Lee").ok, false);
  assert.equal(checkSignUpName("tina@example.com", "Lee").ok, false);
  const mary = checkSignUpName("Mary Ann", "van der Berg");
  if (mary.ok) assert.equal(mary.displayName, "Mary Ann V.");
});

test("another verification email is held back for a minute after the last one", () => {
  const now = Date.now();
  assert.equal(resendCooldownRemaining(null, now), 0);
  const justSent = new Date(now + VERIFICATION_TOKEN_LIFETIME_MS);
  assert.equal(resendCooldownRemaining(justSent, now), 60);
  assert.equal(resendCooldownRemaining(justSent, now + 59_000), 1);
  assert.equal(resendCooldownRemaining(justSent, now + 60_000), 0);
});

test("sign-up needs both names and a password of at least 8, and keeps the full name while showing 'Tina L.'", async () => {
  const label = "reg-names";
  const count = async () => (await pool.query("SELECT count(*)::int AS n FROM users WHERE username = $1", [`${UNIQUE}-${label}@example.com`])).rows[0].n;
  const codeOf = async (response: Response) => ((await response.json()) as { code: string }).code;

  await clearAuthLimiter();
  assert.equal(await codeOf(await new Client(baseUrl).post("/api/register", registration(label, { firstName: "" }))), "FIRST_NAME_REQUIRED");
  assert.equal(await codeOf(await new Client(baseUrl).post("/api/register", registration(label, { lastName: undefined }))), "LAST_NAME_REQUIRED");
  const short = await new Client(baseUrl).post("/api/register", registration(label, { password: "1234567" }));
  assert.equal(short.status, 400);
  assert.equal(await codeOf(short), "PASSWORD_TOO_SHORT");
  assert.equal(await count(), 0, "no account for a refusal");

  await clearAuthLimiter();
  const ok = await new Client(baseUrl).post("/api/register", registration(label, { password: "12345678" }));
  assert.equal(ok.status, 201);
  const [created] = await db.select().from(users).where(eq(users.username, `${UNIQUE}-${label}@example.com`));
  assert.equal(created.fullName, "Tina Lee");
  assert.equal(created.displayName, "Tina L.");
});

test("registering an address that already has an account says to sign in", async () => {
  const existing = await makeUser("reg-dupe", true);
  await clearAuthLimiter();
  const response = await new Client(baseUrl).post("/api/register", registration("reg-dupe"));
  assert.equal(response.status, 409);
  const body = (await response.json()) as { code: string; message: string };
  assert.equal(body.code, "EMAIL_ALREADY_REGISTERED");
  assert.equal(body.message, EMAIL_ALREADY_REGISTERED_MESSAGE);
  assert.equal(body.message, "An account with this email already exists. Sign in instead.");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM users WHERE username = $1", [existing.username])).rows[0].n, 1);
});

test("an unverified email can add and edit wishlist items, up to 10 a day; messages stay blocked", async () => {
  const me = await makeUser("wish-unverified", false);
  const other = await makeUser("wish-other", true);
  const client = await signIn(me);

  const first = await client.post("/api/wishlists", { itemName: "A ladder" });
  assert.equal(first.status, 201);
  const wish = (await first.json()) as { id: number };
  assert.equal((await client.patch(`/api/wishlists/${wish.id}`, { description: "Any sturdy one" })).status, 200);
  for (let i = 3; i <= 10; i++) assert.equal((await client.post("/api/wishlists", { itemName: `Thing ${i}` })).status, 201, `change ${i}`);

  const eleventh = await client.post("/api/wishlists", { itemName: "One too many" });
  assert.equal(eleventh.status, 429);
  assert.equal(((await eleventh.json()) as { code: string }).code, "WISHLIST_RATE_LIMITED");
  assert.equal((await client.patch(`/api/wishlists/${wish.id}`, { description: "Too many" })).status, 429);

  const message = await client.post("/api/messages", { receiverId: other.id, content: "Hello" });
  assert.equal(message.status, 403);
  assert.equal(((await message.json()) as { code: string }).code, "EMAIL_NOT_VERIFIED");
});

test("a verified member is not held to the daily wishlist limit, and a signed-out visitor is refused", async () => {
  const me = await makeUser("wish-verified", true);
  const client = await signIn(me);
  for (let i = 1; i <= 12; i++) assert.equal((await client.post("/api/wishlists", { itemName: `Verified thing ${i}` })).status, 201, `item ${i}`);
  const visitor = new Client(baseUrl);
  await visitor.fetchCsrfToken();
  assert.equal((await visitor.post("/api/wishlists", { itemName: "Nobody" })).status, 401);
});

test("Resend verification email works once a minute, and says how long to wait", async () => {
  const label = "reg-resend";
  await clearAuthLimiter();
  const client = new Client(baseUrl);
  assert.equal((await client.post("/api/register", registration(label))).status, 201);
  await client.fetchCsrfToken();

  const tooSoon = await client.post("/api/auth/resend-verification", {});
  assert.equal(tooSoon.status, 429);
  const body = (await tooSoon.json()) as { code: string; retryAfterSeconds: number };
  assert.equal(body.code, "VERIFICATION_RESEND_COOLDOWN");
  assert.ok(body.retryAfterSeconds > 0 && body.retryAfterSeconds <= 60);
  assert.equal(tooSoon.headers.get("retry-after"), String(body.retryAfterSeconds));

  // A minute and a second after the last send.
  const sentAt = new Date(Date.now() - 61_000);
  await db.update(users).set({ emailVerificationExpires: new Date(sentAt.getTime() + VERIFICATION_TOKEN_LIFETIME_MS) }).where(eq(users.username, `${UNIQUE}-${label}@example.com`));
  assert.equal((await client.post("/api/auth/resend-verification", {})).status, 200);
  assert.equal((await client.post("/api/auth/resend-verification", {})).status, 429, "the send just now starts a new minute");
});

test("the emailed link ends on one page for everyone, with Open the app and Continue on web", async () => {
  const user = await makeUser("link", false);
  await db.update(users).set({ emailVerificationToken: `token-${UNIQUE}`, emailVerificationExpires: new Date(Date.now() + 3600_000) }).where(eq(users.id, user.id));

  const page = await new Client(baseUrl).get(`/api/auth/verify-email?token=token-${UNIQUE}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") ?? "", /text\/html/);
  const html = await page.text();
  assert.match(html, /Email verified/);
  assert.match(html, /href="shareswap:\/\/email-verified">Open the app</);
  assert.match(html, /href="\/auth\?verified=true">Continue on web</);
  assert.equal((await db.select().from(users).where(eq(users.id, user.id)))[0].emailVerified, true);

  const bad = await new Client(baseUrl).get("/api/auth/verify-email?token=nope");
  assert.equal(bad.status, 302);
  assert.match(bad.headers.get("location") ?? "", /invalid_token/);
});
