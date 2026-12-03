import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { eq, inArray, like } from "drizzle-orm";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { appleLinks, bannedAppleHashes, db, pool, users } from "@workspace/db";
import { hashBannedAppleSub } from "./account-deletion/banned-apple.js";
import { finalizeDueDeletions } from "./account-deletion/service.js";
import { appleRuntime } from "./apple-routes.js";
import { decryptAppleToken, sha256Hex } from "./apple-auth.js";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";

const UNIQUE = `apple-${Date.now()}`;
const SERVICES_ID = "app.shareswap.web.test";
const BUNDLE_ID = "com.shareswap.mobile";
const ENC_KEY = Buffer.alloc(32, 9).toString("base64");
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const subs: string[] = [];
const extraUserIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;
let signingKey: CryptoKey;
const exchangeCalls: URLSearchParams[] = [];
const previousKey = process.env.BANNED_EMAIL_HASH_KEY;

const clearLimiter = () => pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
const newSub = (label: string) => {
  const sub = `${UNIQUE}.${label}`;
  subs.push(sub);
  return sub;
};

before(async () => {
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
  appleRuntime.keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] });
  appleRuntime.env = {
    ...process.env,
    APPLE_TEAM_ID: "TEAM123456",
    APPLE_KEY_ID: "KEY1234567",
    APPLE_PRIVATE_KEY: ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    APPLE_SERVICES_ID: SERVICES_ID,
    APPLE_TOKEN_ENCRYPTION_KEY: ENC_KEY,
    CUSTOM_DOMAIN: "shareswap.test",
  };
  appleRuntime.fetch = async (_url, init) => {
    exchangeCalls.push(new URLSearchParams(init.body));
    return { ok: true, status: 200, json: async () => ({ refresh_token: "refresh-from-apple" }), text: async () => "" };
  };
  ({ baseUrl, close: closeServer } = await startApp());
  await clearLimiter();
});

after(async () => {
  try {
    const rows = await db.select({ id: users.id }).from(users).where(like(users.appleId, `${UNIQUE}.%`));
    const ids = [...rows.map((r) => r.id), ...extraUserIds];
    if (ids.length) {
      await pool.query("DELETE FROM native_oauth_tokens WHERE user_id = ANY($1)", [ids]).catch(() => undefined); // the table exists once a reactivation token was issued
      await pool.query("DELETE FROM referrals WHERE referrer_id = ANY($1) OR referred_user_id = ANY($1)", [ids]);
      await db.delete(appleLinks).where(inArray(appleLinks.userId, ids));
      await db.delete(users).where(inArray(users.id, ids));
    }
    process.env.BANNED_EMAIL_HASH_KEY = "cleanup-key";
    for (const sub of subs) await db.delete(bannedAppleHashes).where(eq(bannedAppleHashes.subHash, hashBannedAppleSub(sub)));
    await clearLimiter();
  } finally {
    if (previousKey === undefined) delete process.env.BANNED_EMAIL_HASH_KEY;
    else process.env.BANNED_EMAIL_HASH_KEY = previousKey;
    appleRuntime.keys = undefined;
    appleRuntime.fetch = undefined;
    appleRuntime.env = process.env;
    await closeServer?.();
    await pool.end();
  }
});

// The login limiter counts refused sign-ins per IP (5 per 15 minutes), and several tests refuse on purpose.
beforeEach(clearLimiter);

async function token(claims: Record<string, unknown>, over: { aud?: string; key?: CryptoKey } = {}) {
  return new SignJWT(claims as any)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer("https://appleid.apple.com")
    .setAudience(over.aud ?? BUNDLE_ID)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(over.key ?? signingKey);
}

const RAW_NONCE = "a-long-random-raw-nonce-123456";
// A new member Apple sends no name for (a private relay address) is asked for one, so tests that only need *an account* send a name by default.
// Pass `fullName: undefined` to send none.
const DEFAULT_NAME = { givenName: "Test", familyName: "Person" };
async function nativeBody(sub: string, claims: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return { identityToken: await token({ sub, nonce: sha256Hex(RAW_NONCE), ...claims }), nonce: RAW_NONCE, authorizationCode: "code-1", fullName: DEFAULT_NAME, ...extra };
}

async function userRow(sub: string) {
  const [row] = await db.select().from(users).where(eq(users.appleId, sub)).limit(1);
  return row;
}

test("a first native sign-in makes an account, uses the name Apple sent, keeps the encrypted refresh token and signs the person in", async () => {
  const sub = newSub("first");
  const client = new Client(baseUrl);
  const res = await client.post("/api/auth/apple/native", await nativeBody(sub, { email: `${UNIQUE}.first@example.com`, email_verified: "true" }, { fullName: { givenName: "Maria", familyName: "Lopez" } }));
  assert.equal(res.status, 200);
  const created = await userRow(sub);
  assert.equal(created.authProvider, "apple");
  assert.equal(created.displayName, "Maria L.");
  assert.equal(created.emailVerified, true);
  assert.equal(created.username, `${UNIQUE}.first`);
  const [link] = await db.select().from(appleLinks).where(eq(appleLinks.userId, created.id));
  assert.ok(link.refreshTokenEnc && !link.refreshTokenEnc.includes("refresh-from-apple"));
  assert.deepEqual(decryptAppleToken(link.refreshTokenEnc!, appleRuntime.env), { refreshToken: "refresh-from-apple", clientId: BUNDLE_ID });
  assert.equal(exchangeCalls.at(-1)?.get("client_id"), BUNDLE_ID);
  const me = await client.get("/api/user");
  assert.equal(me.status, 200);
  assert.equal(((await me.json()) as { id: number }).id, created.id);
});

test("signing in again finds the same account even though Apple sends no name or email the second time", async () => {
  const sub = newSub("again");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, { email: `${UNIQUE}.again@example.com`, email_verified: true }, { fullName: { givenName: "Ana", familyName: "Ruiz" } }));
  const first = await userRow(sub);
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub));
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { id: number }).id, first.id);
  assert.equal((await userRow(sub)).displayName, "Ana R.");
});

test("a private-relay address becomes the email but never the username or display name", async () => {
  const sub = newSub("relay");
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, { email: "q7f3k2x9@privaterelay.appleid.com", email_verified: "true", is_private_email: "true" }));
  assert.equal(res.status, 200);
  const row = await userRow(sub);
  assert.equal(row.email, "q7f3k2x9@privaterelay.appleid.com");
  assert.match(row.username, /^apple_[0-9a-f]{10}$/);
  assert.equal(row.displayName, "Test P.");
  assert.ok(!row.username.includes(sub));
});

async function appleAccount(label: string, email: string | null) {
  const sub = newSub(label);
  const [row] = await db.insert(users).values({ username: `${UNIQUE}-${label}`, password: await hashPassword("Pw!123456"), email, emailVerified: false, appleId: sub }).returning();
  extraUserIds.push(row.id);
  return sub;
}

test("signing in again marks the stored email verified when Apple's verified email is the same address (any case)", async () => {
  const sub = await appleAccount("ev-same", `${UNIQUE}.Same@Example.com`);
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, { email: `${UNIQUE}.same@example.com`, email_verified: "true" }));
  assert.equal(res.status, 200);
  const row = await userRow(sub);
  assert.equal(row.emailVerified, true);
  assert.equal(row.email, `${UNIQUE}.Same@Example.com`, "the stored address is kept as it was");
});

test("signing in again never marks a different stored email verified, even if Apple's email is verified", async () => {
  const stored = `${UNIQUE}.stored@example.com`;
  const sub = await appleAccount("ev-diff", stored);
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, { email: "q7f3k2x9@privaterelay.appleid.com", email_verified: "true", is_private_email: "true" }));
  assert.equal(res.status, 200);
  const row = await userRow(sub);
  assert.equal(row.emailVerified, false);
  assert.equal(row.email, stored);
});

test("an account with no stored email takes Apple's email and is marked verified when Apple verified it, but not when it did not", async () => {
  const verifiedSub = await appleAccount("ev-empty", null);
  assert.equal((await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(verifiedSub, { email: `${UNIQUE}.empty@example.com`, email_verified: "true" }))).status, 200);
  const verified = await userRow(verifiedSub);
  assert.deepEqual([verified.email, verified.emailVerified], [`${UNIQUE}.empty@example.com`, true]);

  const unverifiedSub = await appleAccount("ev-empty2", null);
  assert.equal((await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(unverifiedSub, { email: `${UNIQUE}.empty2@example.com`, email_verified: "false" }))).status, 200);
  const unverified = await userRow(unverifiedSub);
  assert.deepEqual([unverified.email, unverified.emailVerified], [`${UNIQUE}.empty2@example.com`, false]);
});

test("an existing account with the same verified email is linked, not duplicated", async () => {
  const email = `${UNIQUE}.link@example.com`;
  const [existing] = await db.insert(users).values({ username: `${UNIQUE}-link`, password: await hashPassword("Pw!123456"), email, emailVerified: true }).returning();
  extraUserIds.push(existing.id);
  const sub = newSub("link");
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, { email: email.toUpperCase(), email_verified: "true" }));
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { id: number }).id, existing.id);
  assert.equal((await userRow(sub)).id, existing.id);
});

test("an unverified email on either side never links", async () => {
  const email = `${UNIQUE}.nolink@example.com`;
  const [unverified] = await db.insert(users).values({ username: `${UNIQUE}-nolink`, password: await hashPassword("Pw!123456"), email, emailVerified: false }).returning();
  extraUserIds.push(unverified.id);
  const a = newSub("nolink-a");
  const resA = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(a, { email, email_verified: "true" }));
  assert.equal(resA.status, 200);
  assert.notEqual(((await resA.json()) as { id: number }).id, unverified.id);

  const verifiedEmail = `${UNIQUE}.nolink2@example.com`;
  const [verified] = await db.insert(users).values({ username: `${UNIQUE}-nolink2`, password: await hashPassword("Pw!123456"), email: verifiedEmail, emailVerified: true }).returning();
  extraUserIds.push(verified.id);
  const b = newSub("nolink-b");
  const resB = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(b, { email: verifiedEmail, email_verified: "false" }));
  assert.notEqual(((await resB.json()) as { id: number }).id, verified.id);
  assert.equal((await db.select().from(users).where(eq(users.id, verified.id)))[0].appleId, null);
});

test("an account that already has a different Apple ID is not taken over by a second one", async () => {
  const email = `${UNIQUE}.two@example.com`;
  const first = newSub("two-a");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(first, { email, email_verified: true }));
  const second = newSub("two-b");
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(second, { email, email_verified: true }));
  assert.equal(res.status, 200);
  assert.notEqual((await userRow(second)).id, (await userRow(first)).id);
});

test("a bad nonce, a wrong audience, a forged signature and a missing token are all refused", async () => {
  const sub = newSub("bad");
  const other = await generateKeyPair("RS256");
  const attempts = [
    { ...(await nativeBody(sub)), nonce: "a-different-raw-nonce-123456" },
    { ...(await nativeBody(sub)), identityToken: await token({ sub, nonce: sha256Hex(RAW_NONCE) }, { aud: SERVICES_ID }) },
    { ...(await nativeBody(sub)), identityToken: await token({ sub, nonce: sha256Hex(RAW_NONCE) }, { key: other.privateKey }) },
    { nonce: RAW_NONCE },
  ];
  for (const body of attempts) {
    const res = await new Client(baseUrl).post("/api/auth/apple/native", body);
    assert.ok([400, 401].includes(res.status), `status ${res.status}`);
  }
  assert.equal(await userRow(sub), undefined);
});

test("a banned account and a banned Apple ID are refused", async () => {
  const sub = newSub("banned");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub));
  await db.update(users).set({ accountStatus: "banned", bannedAt: new Date() }).where(eq(users.appleId, sub));
  assert.equal((await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub))).status, 403);

  // After the banned account is deleted the Apple ID is gone from users, and only the keyed hash is left.
  process.env.BANNED_EMAIL_HASH_KEY = "test-hash-key";
  const gone = newSub("banned-gone");
  await db.insert(bannedAppleHashes).values({ subHash: hashBannedAppleSub(gone) });
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(gone));
  assert.equal(res.status, 403);
  assert.equal(await userRow(gone), undefined);
});

test("a deactivated account is offered reactivation with a token that cannot sign in, and the token brings it back", async () => {
  const sub = newSub("deact");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub));
  await db.update(users).set({ accountStatus: "deactivated", deactivatedAt: new Date() }).where(eq(users.appleId, sub));
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub));
  const body = (await res.json()) as { reactivate?: boolean; token?: string };
  assert.equal(res.status, 200);
  assert.equal(body.reactivate, true);
  assert.ok(body.token?.startsWith("reactivate-"));
  assert.equal((await new Client(baseUrl).post("/api/auth/exchange-token", { token: body.token })).status, 401);
  const client = new Client(baseUrl);
  const back = await client.post("/api/auth/oauth-reactivate", { token: body.token });
  assert.equal(back.status, 200);
  assert.equal((await userRow(sub)).accountStatus, "active");
  assert.equal((await client.get("/api/user")).status, 200);
});

test("Sign in with Apple answers 503 until it is configured", async () => {
  const saved = appleRuntime.env;
  appleRuntime.env = { ...saved, APPLE_TEAM_ID: "" };
  try {
    assert.equal((await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(newSub("off")))).status, 503);
    const start = await new Client(baseUrl).get("/api/auth/apple/start");
    assert.equal(start.headers.get("location"), "/auth?apple=unavailable");
  } finally {
    appleRuntime.env = saved;
  }
});

// --- web redirect flow ---------------------------------------------------------------------------------------------

async function startWeb(client: Client) {
  const res = await client.get("/api/auth/apple/start?ref=");
  assert.equal(res.status, 302);
  const url = new URL(res.headers.get("location")!);
  return url;
}

function formPost(client: Client, fields: Record<string, string>) {
  // The Client helper sends JSON; the Apple callback is form-encoded, so send it with the same cookies.
  return (client as any).send("/api/auth/apple/callback", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  }) as Promise<Response>;
}

test("the web start sends the browser to Apple with the Services ID, the registered return URL and a nonce", async () => {
  const url = await startWeb(new Client(baseUrl));
  assert.equal(url.origin + url.pathname, "https://appleid.apple.com/auth/authorize");
  assert.equal(url.searchParams.get("client_id"), SERVICES_ID);
  assert.equal(url.searchParams.get("redirect_uri"), "https://shareswap.test/api/auth/apple/callback");
  assert.equal(url.searchParams.get("response_mode"), "form_post");
  assert.equal(url.searchParams.get("response_type"), "code id_token");
  assert.ok(url.searchParams.get("nonce") && url.searchParams.get("state"));
});

test("the web callback signs the person in, reads the name from the first-time user field and keeps the refresh token for the Services ID", async () => {
  const client = new Client(baseUrl);
  const url = await startWeb(client);
  const sub = newSub("web");
  const idToken = await token({ sub, nonce: url.searchParams.get("nonce"), email: `${UNIQUE}.web@example.com`, email_verified: "true" }, { aud: SERVICES_ID });
  const res = await formPost(client, { state: url.searchParams.get("state")!, id_token: idToken, code: "web-code", user: JSON.stringify({ name: { firstName: "Wen", lastName: "Chen" } }) });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/");
  const row = await userRow(sub);
  assert.equal(row.displayName, "Wen C.");
  assert.equal((await client.get("/api/user")).status, 200);
  assert.equal(exchangeCalls.at(-1)?.get("client_id"), SERVICES_ID);
  assert.equal(exchangeCalls.at(-1)?.get("redirect_uri"), "https://shareswap.test/api/auth/apple/callback");
  const [link] = await db.select().from(appleLinks).where(eq(appleLinks.userId, row.id));
  assert.equal(decryptAppleToken(link.refreshTokenEnc!, appleRuntime.env).clientId, SERVICES_ID);
});

test("the web callback refuses a state from another browser, a tampered or reused state, and a token for the wrong nonce", async () => {
  const sub = newSub("web-bad");
  // The state came from one browser, the callback arrives from another with no session.
  const victim = new Client(baseUrl);
  const url = await startWeb(victim);
  const good = await token({ sub, nonce: url.searchParams.get("nonce") }, { aud: SERVICES_ID });
  const stranger = new Client(baseUrl);
  assert.equal((await formPost(stranger, { state: url.searchParams.get("state")!, id_token: good })).headers.get("location"), "/auth?apple=failed");
  // A tampered state.
  assert.equal((await formPost(victim, { state: `${url.searchParams.get("state")}x`, id_token: good })).headers.get("location"), "/auth?apple=failed");
  // A token minted for a different nonce.
  const wrong = await token({ sub, nonce: "not-the-nonce" }, { aud: SERVICES_ID });
  assert.equal((await formPost(victim, { state: url.searchParams.get("state")!, id_token: wrong })).headers.get("location"), "/auth?apple=failed");
  // One try per start: the failed attempt above used it up.
  assert.equal((await formPost(victim, { state: url.searchParams.get("state")!, id_token: good })).headers.get("location"), "/auth?apple=failed");
  assert.equal(await userRow(sub), undefined);
});

test("a person who cancels at Apple lands back on the sign-in page; a deactivated account is sent to reactivate with apple as the provider", async () => {
  const client = new Client(baseUrl);
  await startWeb(client);
  assert.equal((await formPost(client, { error: "user_cancelled_authorize" })).headers.get("location"), "/auth");

  const sub = newSub("web-deact");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub));
  await db.update(users).set({ accountStatus: "deactivated", deactivatedAt: new Date() }).where(eq(users.appleId, sub));
  const c2 = new Client(baseUrl);
  const url = await startWeb(c2);
  const res = await formPost(c2, { state: url.searchParams.get("state")!, id_token: await token({ sub, nonce: url.searchParams.get("nonce") }, { aud: SERVICES_ID }) });
  assert.match(res.headers.get("location")!, /^\/auth\?reactivate=apple&token=reactivate-/);
});

// --- server-to-server notifications --------------------------------------------------------------------------------

async function notify(type: string, sub: string, over: { aud?: string; key?: CryptoKey; client?: Client; raw?: unknown } = {}) {
  const payload = await token({ events: JSON.stringify({ type, sub, event_time: Date.now() }) }, { aud: over.aud ?? SERVICES_ID, key: over.key });
  return (over.client ?? new Client(baseUrl)).post("/api/auth/apple/notifications", over.raw ?? { payload });
}

test("a notification needs no session or CSRF token, but must carry Apple's signature for this app", async () => {
  const other = await generateKeyPair("RS256");
  const sub = newSub("n-sig");
  for (const bad of [await notify("consent-revoked", sub, { key: other.privateKey }), await notify("consent-revoked", sub, { aud: "someone.else" }), await notify("consent-revoked", sub, { raw: {} }), await notify("consent-revoked", sub, { raw: { payload: "x.y.z" } })]) {
    assert.equal(bad.status, 400);
  }
  assert.equal((await notify("consent-revoked", sub)).status, 200); // an unknown Apple ID is accepted and ignored
});

test("consent-revoked signs the person out everywhere and drops the dead refresh token", async () => {
  const sub = newSub("n-revoked");
  const device1 = new Client(baseUrl);
  const device2 = new Client(baseUrl);
  await device1.post("/api/auth/apple/native", await nativeBody(sub));
  await device2.post("/api/auth/apple/native", await nativeBody(sub));
  assert.equal((await device1.get("/api/user")).status, 200);
  const row = await userRow(sub);
  assert.ok((await db.select().from(appleLinks).where(eq(appleLinks.userId, row.id)))[0].refreshTokenEnc);

  assert.equal((await notify("consent-revoked", sub)).status, 200);
  assert.equal((await device1.get("/api/user")).status, 401);
  assert.equal((await device2.get("/api/user")).status, 401);
  assert.equal((await db.select().from(appleLinks).where(eq(appleLinks.userId, row.id)))[0].refreshTokenEnc, null);
  assert.equal((await userRow(sub)).accountStatus, "active", "revoking consent does not delete the account");
  // Signing in with Apple again still works (the person can grant ShareSwap access again).
  assert.equal((await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub))).status, 200);
});

test("account-delete starts the ordinary deletion request, and a repeat does nothing more", async () => {
  const sub = newSub("n-delete");
  const client = new Client(baseUrl);
  await client.post("/api/auth/apple/native", await nativeBody(sub));
  assert.equal((await notify("account-delete", sub)).status, 200);
  const after = await userRow(sub);
  assert.equal(after.accountStatus, "pending_deletion");
  assert.ok(after.deletionRequestedAt);
  const first = after.deletionRequestedAt!.getTime();
  assert.equal((await notify("account-delete", sub)).status, 200);
  assert.equal((await userRow(sub)).deletionRequestedAt!.getTime(), first);
});

type Alert = { userId: number; cause: string; blockers: { code: string; amount?: string }[] };

async function withAlerts<T>(fn: (alerts: Alert[]) => Promise<T>, fail = false) {
  const alerts: Alert[] = [];
  appleRuntime.alertAdmins = async (a) => {
    alerts.push(a as Alert);
    if (fail) throw new Error("mail down");
  };
  try {
    return await fn(alerts);
  } finally {
    appleRuntime.alertAdmins = undefined;
  }
}

test("account-delete for an account something still blocks is recorded as pending anyway, admins are told what blocks it, and nothing is erased", async () => {
  const sub = newSub("n-delete-blocked");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub));
  await db.update(users).set({ rentalBalance: "25.00" }).where(eq(users.appleId, sub));
  const row = await userRow(sub);
  await withAlerts(async (alerts) => {
    assert.equal((await notify("account-delete", sub)).status, 200);
    const after = await userRow(sub);
    assert.equal(after.accountStatus, "pending_deletion");
    assert.ok(after.deletionRequestedAt);
    assert.equal(after.appleId, sub, "nothing is erased by the request");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].userId, row.id);
    assert.deepEqual(alerts[0].blockers.map((b) => [b.code, b.amount]), [["wallet_available", "25.00"]]);
    // A repeat delivery from Apple records and alerts nothing more.
    assert.equal((await notify("account-delete", sub)).status, 200);
    assert.equal(alerts.length, 1);
  });
});

test("the finalize job leaves a blocked Apple deletion alone, then completes it once the blockers clear", async () => {
  const sub = newSub("n-delete-job");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub));
  await db.update(users).set({ rentalBalance: "25.00" }).where(eq(users.appleId, sub));
  await withAlerts(async () => void (await notify("account-delete", sub)));
  const id = (await userRow(sub)).id;
  const later = () => new Date(Date.now() + 15 * 24 * 3_600_000);
  const noMail = { now: later, stripeCleanup: async () => undefined, sendDeletedEmail: async () => undefined, removeUpload: async () => undefined, only: [id] };

  const blocked = await finalizeDueDeletions(noMail);
  assert.deepEqual([blocked.due, blocked.blocked, blocked.deleted], [1, 1, 0]);
  assert.equal((await userRow(sub)).accountStatus, "pending_deletion");

  await db.update(users).set({ rentalBalance: "0.00" }).where(eq(users.id, id));
  const done = await finalizeDueDeletions(noMail);
  assert.deepEqual([done.blocked, done.deleted], [0, 1]);
  const gone = await db.select().from(users).where(eq(users.id, id));
  assert.equal(gone[0].accountStatus, "deleted");
  assert.equal(gone[0].appleId, null);
});

test("an Apple deletion nothing blocks sends no admin alert; a failing alert does not fail the notification", async () => {
  const clean = newSub("n-delete-clean");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(clean));
  await withAlerts(async (alerts) => {
    assert.equal((await notify("account-delete", clean)).status, 200);
    assert.equal((await userRow(clean)).accountStatus, "pending_deletion");
    assert.equal(alerts.length, 0);
  });

  const blocked = newSub("n-delete-alert-fails");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(blocked));
  await db.update(users).set({ rentalBalance: "30.00" }).where(eq(users.appleId, blocked));
  await withAlerts(async (alerts) => {
    assert.equal((await notify("account-delete", blocked)).status, 200);
    assert.equal(alerts.length, 1);
    assert.equal((await userRow(blocked)).accountStatus, "pending_deletion", "the request stands even though the alert could not be sent");
  }, true);
});

test("a deactivated account is recorded for deletion too; a banned one is left to the ban process", async () => {
  const sub = newSub("n-delete-deact");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub));
  await db.update(users).set({ accountStatus: "deactivated" }).where(eq(users.appleId, sub));
  assert.equal((await notify("account-delete", sub)).status, 200);
  assert.equal((await userRow(sub)).accountStatus, "pending_deletion");

  const banned = newSub("n-delete-banned");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(banned));
  await db.update(users).set({ accountStatus: "banned", bannedAt: new Date() }).where(eq(users.appleId, banned));
  assert.equal((await notify("account-delete", banned)).status, 200);
  assert.equal((await userRow(banned)).accountStatus, "banned");
});

test("email-disabled and email-enabled record whether Apple forwards to the relay address", async () => {
  const sub = newSub("n-email");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, { email: "r1@privaterelay.appleid.com", is_private_email: "true", email_verified: "true" }));
  const id = (await userRow(sub)).id;
  const forwarding = async () => (await db.select().from(appleLinks).where(eq(appleLinks.userId, id)))[0].emailForwardingEnabled;
  assert.equal(await forwarding(), true);
  await notify("email-disabled", sub);
  assert.equal(await forwarding(), false);
  await notify("email-enabled", sub);
  assert.equal(await forwarding(), true);
});

test("notifications answer 503 while Sign in with Apple is not configured", async () => {
  const saved = appleRuntime.env;
  appleRuntime.env = { ...saved, APPLE_KEY_ID: "" };
  try {
    assert.equal((await notify("consent-revoked", newSub("n-off"))).status, 503);
  } finally {
    appleRuntime.env = saved;
  }
});

// --- Android: the web redirect flow in the system browser, back into the app -----------------------------------------

const APP = "shareswap://";

async function startApp_(client: Client, redirect = APP) {
  const res = await client.get(`/api/auth/apple/start?platform=native&redirect_uri=${encodeURIComponent(redirect)}`);
  assert.equal(res.status, 302);
  return new URL(res.headers.get("location")!);
}

test("the app's redirect is allowed only for the app's own scheme", async () => {
  const { allowedAppRedirect } = await import("./apple-routes.js");
  const prod = { NODE_ENV: "production" } as NodeJS.ProcessEnv;
  assert.equal(allowedAppRedirect("shareswap://", prod), "shareswap://");
  assert.equal(allowedAppRedirect("shareswap://login?x=1", prod), "shareswap://login?x=1");
  for (const bad of ["https://evil.example/", "http://shareswap.app/", "javascript:alert(1)", "shareswap://user:pw@host/", "exp://192.168.0.2:8081", "", "not a url", undefined, 5]) {
    assert.equal(allowedAppRedirect(bad as any, prod), null, String(bad));
  }
  assert.equal(allowedAppRedirect("exp://192.168.0.2:8081", {} as NodeJS.ProcessEnv), "exp://192.168.0.2:8081", "Expo Go links work outside production");
});

test("Android: a successful sign-in returns to the app with a one-time token the app redeems for a session", async () => {
  const browser = new Client(baseUrl);
  const url = await startApp_(browser);
  const sub = newSub("android");
  const idToken = await token({ sub, nonce: url.searchParams.get("nonce"), email: `${UNIQUE}.android@example.com`, email_verified: "true" }, { aud: SERVICES_ID });
  const res = await formPost(browser, { state: url.searchParams.get("state")!, id_token: idToken, code: "android-code", user: JSON.stringify({ name: { firstName: "Dee", lastName: "Park" } }) });
  assert.equal(res.status, 302);
  const location = res.headers.get("location")!;
  assert.match(location, /^shareswap:\/\/\?token=[0-9a-f]{64}$/);
  assert.equal((await userRow(sub)).displayName, "Dee P.");
  assert.equal((await browser.get("/api/user")).status, 401, "the system browser itself is not signed in");
  assert.equal(exchangeCalls.at(-1)?.get("client_id"), SERVICES_ID);

  const app = new Client(baseUrl);
  const redeemed = await app.post("/api/auth/exchange-token", { token: new URL(location).searchParams.get("token") });
  assert.equal(redeemed.status, 200);
  assert.equal(((await redeemed.json()) as { id: number }).id, (await userRow(sub)).id);
  assert.equal((await app.get("/api/user")).status, 200);
  assert.equal((await new Client(baseUrl).post("/api/auth/exchange-token", { token: new URL(location).searchParams.get("token") })).status, 401, "a token works once");
});

test("Android: refusals, failures and cancelling come back to the app as ?apple=..., never to a web page", async () => {
  const sub = newSub("android-bad");
  const c1 = new Client(baseUrl);
  const u1 = await startApp_(c1);
  const r1 = await formPost(c1, { state: u1.searchParams.get("state")!, id_token: await token({ sub, nonce: "wrong" }, { aud: SERVICES_ID }) });
  assert.equal(r1.headers.get("location"), "shareswap://?apple=failed");

  const c2 = new Client(baseUrl);
  await startApp_(c2);
  assert.equal((await formPost(c2, { error: "user_cancelled_authorize", state: (await startApp_(c2)).searchParams.get("state")! })).headers.get("location"), "shareswap://?apple=cancelled");

  const banned = newSub("android-banned");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(banned));
  await db.update(users).set({ accountStatus: "banned", bannedAt: new Date() }).where(eq(users.appleId, banned));
  const c3 = new Client(baseUrl);
  const u3 = await startApp_(c3);
  const r3 = await formPost(c3, { state: u3.searchParams.get("state")!, id_token: await token({ sub: banned, nonce: u3.searchParams.get("nonce") }, { aud: SERVICES_ID }) });
  assert.equal(r3.headers.get("location"), "shareswap://?apple=refused");
});

test("Android: a deactivated account comes back with a reactivation token, and a foreign redirect is ignored", async () => {
  const sub = newSub("android-deact");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub));
  await db.update(users).set({ accountStatus: "deactivated", deactivatedAt: new Date() }).where(eq(users.appleId, sub));
  const c = new Client(baseUrl);
  const u = await startApp_(c);
  const res = await formPost(c, { state: u.searchParams.get("state")!, id_token: await token({ sub, nonce: u.searchParams.get("nonce") }, { aud: SERVICES_ID }) });
  assert.match(res.headers.get("location")!, /^shareswap:\/\/\?reactivate=1&token=reactivate-[0-9a-f]{64}$/);

  // A redirect to another site is dropped at the start, so the flow behaves as the plain web one and the token never leaves.
  const evil = new Client(baseUrl);
  const ue = await startApp_(evil, "https://evil.example/steal");
  const ok = await token({ sub: newSub("android-evil"), nonce: ue.searchParams.get("nonce") }, { aud: SERVICES_ID });
  const out = await formPost(evil, { state: ue.searchParams.get("state")!, id_token: ok, user: JSON.stringify({ name: { firstName: "Eve", lastName: "Il" } }) });
  assert.equal(out.headers.get("location"), "/");
});

// A typed referral code: never a reason to stop someone who already has an account. It is judged only when Apple's sign-in would make a new one.

test("an existing member signing in with Apple while an unknown referral code is typed is signed in, silently", async () => {
  const sub = newSub("ref-existing");
  const made = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, { email: `${UNIQUE}.ref-existing@example.com`, email_verified: true }));
  assert.equal(made.status, 200);
  const first = await userRow(sub);

  const again = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, {}, { ref: "NOSUCHCODE" }));
  assert.equal(again.status, 200);
  const body = (await again.json()) as { id: number; code?: string; message?: string };
  assert.equal(body.id, first.id);
  assert.equal(body.code, undefined);
  assert.equal((await userRow(sub)).referredBy, null, "a code typed by an existing member is not recorded either");
});

test("an existing account linked by its verified email is not stopped by an unknown referral code", async () => {
  const address = `${UNIQUE}.ref-link@example.com`;
  const [existing] = await db.insert(users).values({ username: `${UNIQUE}-ref-link`, email: address, emailVerified: true, password: null }).returning({ id: users.id });
  extraUserIds.push(existing.id);
  const sub = newSub("ref-link");
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, { email: address, email_verified: true }, { ref: "NOSUCHCODE" }));
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { id: number }).id, existing.id);
});

test("a NEW Apple account with a code that belongs to nobody is refused with 'Referral code not found', and nothing is created", async () => {
  const sub = newSub("ref-new-bad");
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, { email: `${UNIQUE}.ref-new-bad@example.com`, email_verified: true }, { ref: "NOSUCHCODE" }));
  assert.equal(res.status, 400);
  const body = (await res.json()) as { code: string; message: string };
  assert.deepEqual([body.code, body.message], ["REFERRAL_CODE_NOT_FOUND", "Referral code not found"]);
  assert.equal(await userRow(sub), undefined);
});

test("a NEW Apple account with a real code (either case) joins with it", async () => {
  const [referrer] = await db.insert(users).values({ username: `${UNIQUE}-ref-owner`, referralCode: `R${String(Date.now()).slice(-5)}`, password: null }).returning({ id: users.id, referralCode: users.referralCode });
  extraUserIds.push(referrer.id);
  const sub = newSub("ref-new-good");
  const res = await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, { email: `${UNIQUE}.ref-new-good@example.com`, email_verified: true }, { ref: referrer.referralCode!.toLowerCase() }));
  assert.equal(res.status, 200);
  assert.equal((await userRow(sub)).referredBy, referrer.id);
});

test("the web start never refuses on a code: it goes on to Apple, and the code is judged on the way back", async () => {
  const start = await new Client(baseUrl).get("/api/auth/apple/start?ref=NOSUCHCODE");
  assert.equal(start.status, 302);
  assert.match(start.headers.get("location") ?? "", /^https:\/\/appleid\.apple\.com\//);
});

// ---- The name: kept for an hour when a sign-in is refused, and asked for when Apple gave none ----

const RELAY = (label: string) => ({ email: `${label}-q7f3k2x9@privaterelay.appleid.com`, email_verified: "true", is_private_email: "true" });
const NAME = { givenName: "Rae", familyName: "Park" };
const post = async (client: Client, path: string, body: unknown) => {
  const res = await client.post(path, body);
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
};

test("a new member Apple sent no name for (private relay address) is asked for one, and nothing is created yet", async () => {
  const sub = newSub("noname");
  const client = new Client(baseUrl);
  const res = await post(client, "/api/auth/apple/native", await nativeBody(sub, RELAY("noname"), { fullName: undefined }));
  assert.equal(res.status, 400);
  assert.deepEqual([res.body.code, res.body.message], ["APPLE_NAME_REQUIRED", "Tell us your name to finish signing up."]);
  assert.equal(await userRow(sub), undefined);
  assert.equal((await client.get("/api/user")).status, 401);
});

test("typing the name finishes the sign-up: the account has that name, not 'Member', and the person is signed in", async () => {
  const sub = newSub("typed");
  const client = new Client(baseUrl);
  await post(client, "/api/auth/apple/native", await nativeBody(sub, RELAY("typed"), { fullName: undefined }));
  await client.fetchCsrfToken();
  const done = await post(client, "/api/auth/apple/complete-name", { firstName: "  Rae ", lastName: "Park" });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const row = await userRow(sub);
  assert.equal(row.displayName, "Rae P.");
  assert.equal(row.email, `typed-q7f3k2x9@privaterelay.appleid.com`);
  assert.equal(done.body.id, row.id);
  assert.equal((await client.get("/api/user")).status, 200);
  // The held sign-in is used up. (Signing in made a new session, so ask for a fresh form token.)
  await client.fetchCsrfToken();
  const again = await post(client, "/api/auth/apple/complete-name", { firstName: "Rae", lastName: "Park" });
  assert.equal(again.status, 410);
  assert.equal(again.body.code, "APPLE_SIGN_IN_EXPIRED");
});

test("the name form needs both a first and a last name", async () => {
  const sub = newSub("badform");
  const client = new Client(baseUrl);
  await post(client, "/api/auth/apple/native", await nativeBody(sub, RELAY("badform"), { fullName: undefined }));
  await client.fetchCsrfToken();
  for (const body of [{ firstName: "Rae" }, { firstName: "", lastName: "Park" }, { firstName: "Rae", lastName: "   " }, { firstName: "x".repeat(51), lastName: "Park" }]) {
    await clearLimiter(); // refused tries count against the sign-in limit
    assert.equal((await post(client, "/api/auth/apple/complete-name", body)).status, 400, JSON.stringify(body));
  }
  assert.equal(await userRow(sub), undefined, "still nothing created");
  await clearLimiter();
  assert.equal((await post(client, "/api/auth/apple/complete-name", { firstName: "Rae", lastName: "Park" })).status, 200, "and the held sign-in is still there");
});

test("with no held sign-in, or one older than ten minutes, there is nothing to finish", async (t) => {
  const none = new Client(baseUrl);
  await none.fetchCsrfToken();
  assert.equal((await post(none, "/api/auth/apple/complete-name", { firstName: "Rae", lastName: "Park" })).status, 410);

  const sub = newSub("stale");
  const client = new Client(baseUrl);
  await post(client, "/api/auth/apple/native", await nativeBody(sub, RELAY("stale"), { fullName: undefined }));
  await client.fetchCsrfToken();
  const real = Date.now();
  t.mock.method(Date, "now", () => real + 11 * 60 * 1000);
  assert.equal((await post(client, "/api/auth/apple/complete-name", { firstName: "Rae", lastName: "Park" })).status, 410);
  assert.equal(await userRow(sub), undefined);
});

test("a real email address with no name is not asked for one: the name comes from the address", async () => {
  const sub = newSub("realmail");
  const res = await post(new Client(baseUrl), "/api/auth/apple/native", await nativeBody(sub, { email: `${UNIQUE}.maria.lopez@example.com`, email_verified: true }, { fullName: undefined }));
  assert.equal(res.status, 200);
  assert.notEqual((await userRow(sub)).displayName, "Member");
});

test("an existing member Apple sends no name for is signed in as before, never asked", async () => {
  const sub = newSub("existing-noname");
  await new Client(baseUrl).post("/api/auth/apple/native", await nativeBody(sub, RELAY("existing-noname")));
  const res = await post(new Client(baseUrl), "/api/auth/apple/native", await nativeBody(sub, RELAY("existing-noname"), { fullName: undefined }));
  assert.equal(res.status, 200);
});

test("a first sign-in refused over its referral code keeps the name Apple sent for an hour: the retry without one gets it", async () => {
  const sub = newSub("keep");
  const client = new Client(baseUrl);
  const refused = await post(client, "/api/auth/apple/native", await nativeBody(sub, RELAY("keep"), { fullName: NAME, ref: "NOSUCHCODE" }));
  assert.equal(refused.body.code, "REFERRAL_CODE_NOT_FOUND");
  assert.equal(await userRow(sub), undefined);

  // Apple sends no name the second time, and this time no code is typed.
  const retry = await post(client, "/api/auth/apple/native", await nativeBody(sub, RELAY("keep"), { fullName: undefined }));
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal((await userRow(sub)).displayName, "Rae P.");
});

test("the kept name is not used after an hour, for another Apple account, or by someone else's session", async (t) => {
  const sub = newSub("keep-expiry");
  const client = new Client(baseUrl);
  await post(client, "/api/auth/apple/native", await nativeBody(sub, RELAY("keep-expiry"), { fullName: NAME, ref: "NOSUCHCODE" }));

  // Another Apple account on the same phone: not that name.
  const other = await post(client, "/api/auth/apple/native", await nativeBody(newSub("keep-other"), RELAY("keep-other"), { fullName: undefined }));
  assert.equal(other.body.code, "APPLE_NAME_REQUIRED");

  // Someone else's session: no name.
  const stranger = await post(new Client(baseUrl), "/api/auth/apple/native", await nativeBody(sub, RELAY("keep-expiry"), { fullName: undefined }));
  assert.equal(stranger.body.code, "APPLE_NAME_REQUIRED");

  // An hour later: asked.
  const real = Date.now();
  t.mock.method(Date, "now", () => real + 61 * 60 * 1000);
  const late = await post(client, "/api/auth/apple/native", await nativeBody(sub, RELAY("keep-expiry"), { fullName: undefined }));
  assert.equal(late.body.code, "APPLE_NAME_REQUIRED");
});

test("a code that belongs to nobody is refused before a name is asked for", async () => {
  const sub = newSub("typed-bad-ref");
  const client = new Client(baseUrl);
  const asked = await post(client, "/api/auth/apple/native", await nativeBody(sub, RELAY("typed-bad-ref"), { fullName: undefined, ref: "NOSUCHCODE" }));
  assert.equal(asked.body.code, "REFERRAL_CODE_NOT_FOUND", "an unknown code is refused before a name is asked for");
});

test("the web callback with no name sends the browser to a page that asks for it, and the form there finishes the sign-up", async () => {
  const client = new Client(baseUrl);
  const url = await startWeb(client);
  const sub = newSub("web-noname");
  const idToken = await token({ sub, nonce: url.searchParams.get("nonce"), ...RELAY("web-noname") }, { aud: SERVICES_ID });
  const callback = await formPost(client, { state: url.searchParams.get("state")!, id_token: idToken, code: "web-code" });
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get("location"), "/auth?apple=name_required");
  assert.equal(await userRow(sub), undefined);

  await client.fetchCsrfToken();
  const done = await post(client, "/api/auth/apple/complete-name", { firstName: "Rae", lastName: "Park" });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal((await userRow(sub)).displayName, "Rae P.");
  assert.equal(exchangeCalls.at(-1)?.get("client_id"), SERVICES_ID, "the refresh token is kept for the Services ID the browser flow used");
});
