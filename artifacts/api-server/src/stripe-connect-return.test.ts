import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import {
  appReturnLink,
  connectLinkUrls,
  connectRefreshHandler,
  connectReturnHandler,
  signRefreshToken,
  verifyRefreshToken,
  REFRESH_TOKEN_TTL_MS,
  type ConnectRefreshDeps,
} from "./stripe-connect-return.js";

const BASE = "https://api.shareswap.app";
const SECRET = "test-secret";

function fakeRes() {
  const r: any = { statusCode: 200, headers: {} as Record<string, string>, body: "" };
  r.status = (c: number) => ((r.statusCode = c), r);
  r.set = (h: Record<string, string>) => (Object.assign(r.headers, h), r);
  r.type = () => r;
  r.send = (b: string) => ((r.body = b), r);
  r.end = () => r;
  return r as Response & { statusCode: number; headers: Record<string, string>; body: string };
}

test("mobile gets https return and refresh pages on the API domain, never an app link", () => {
  const { returnUrl, refreshUrl } = connectLinkUrls({ client: "mobile", baseUrl: BASE, userId: 7, secret: SECRET });
  assert.equal(returnUrl, `${BASE}/api/stripe/connect/return`);
  assert.ok(refreshUrl.startsWith(`${BASE}/api/stripe/connect/refresh?t=`));
  for (const u of [returnUrl, refreshUrl]) assert.equal(new URL(u).protocol, "https:");
  assert.equal(verifyRefreshToken(new URL(refreshUrl).searchParams.get("t"), SECRET), 7);
});

test("web keeps its own https pages", () => {
  for (const client of [undefined, "web", "other"]) {
    assert.deepEqual(connectLinkUrls({ client, baseUrl: BASE, userId: 7, secret: SECRET }), {
      returnUrl: `${BASE}/my-balance?connected=true`,
      refreshUrl: `${BASE}/my-balance?reconnect=true`,
    });
  }
});

test("refresh tokens reject tampering, a wrong secret, expiry and malformed input", () => {
  const now = 1_000_000;
  const t = signRefreshToken(5, SECRET, now);
  assert.equal(verifyRefreshToken(t, SECRET, now + 1000), 5);
  assert.equal(verifyRefreshToken(t, "other", now + 1000), null);
  assert.equal(verifyRefreshToken(t, SECRET, now + REFRESH_TOKEN_TTL_MS + 1), null);
  const [payload, mac] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ u: 6, e: now + 99999999 })).toString("base64url");
  assert.equal(verifyRefreshToken(`${forged}.${mac}`, SECRET, now), null);
  for (const bad of [undefined, 5, "", "abc", `${payload}.`, `${t}.x`, "x".repeat(600), ["a"]]) {
    assert.equal(verifyRefreshToken(bad, SECRET, now), null);
  }
});

test("return page links to the fixed wallet address, ignoring any query", () => {
  const res = fakeRes();
  const req = { query: { app: "https://evil.com", next: "javascript:alert(1)" } } as unknown as Request;
  connectReturnHandler({ isDev: () => false })(req, res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /href="shareswap:\/\/wallet\?connected=true"/);
  assert.match(res.body, /Back to ShareSwap/);
  assert.ok(!res.body.includes("evil.com"));
  assert.equal(res.headers.Location, undefined);
});

test("dev builds return to the dev scheme", () => {
  assert.equal(appReturnLink("done", true), "exp+shareswap://wallet?connected=true");
  assert.equal(appReturnLink("done", false), "shareswap://wallet?connected=true");
  const res = fakeRes();
  connectReturnHandler({ isDev: () => true })({ query: {} } as unknown as Request, res);
  assert.match(res.body, /href="exp\+shareswap:\/\/wallet\?connected=true"/);
});

function refreshDeps(over: Partial<ConnectRefreshDeps> = {}) {
  const calls: any[] = [];
  const deps: ConnectRefreshDeps = {
    secret: () => SECRET,
    baseUrl: () => BASE,
    getAccountId: async (id) => (id === 7 ? "acct_123" : null),
    createLink: async (a) => (calls.push(a), { url: "https://connect.stripe.com/setup/e/abc" }),
    ...over,
  };
  return { deps, calls };
}

test("refresh makes a fresh link and redirects to Stripe, with https urls and a new token", async () => {
  const { deps, calls } = refreshDeps();
  const res = fakeRes();
  await connectRefreshHandler(deps)({ query: { t: signRefreshToken(7, SECRET) } } as unknown as Request, res);
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers.Location, "https://connect.stripe.com/setup/e/abc");
  assert.equal(calls[0].account, "acct_123");
  assert.equal(calls[0].return_url, `${BASE}/api/stripe/connect/return`);
  assert.equal(verifyRefreshToken(new URL(calls[0].refresh_url).searchParams.get("t"), SECRET), 7);
});

test("refresh refuses a bad token, a user with no account, and a non-Stripe link", async () => {
  const { deps, calls } = refreshDeps();
  const bad = fakeRes();
  await connectRefreshHandler(deps)({ query: { t: "nope" } } as unknown as Request, bad);
  assert.equal(bad.statusCode, 400);
  const none = fakeRes();
  await connectRefreshHandler(deps)({ query: { t: signRefreshToken(8, SECRET) } } as unknown as Request, none);
  assert.equal(none.statusCode, 404);
  assert.equal(calls.length, 0);
  const off = refreshDeps({ createLink: async () => ({ url: "https://evil.com/x" }) });
  const res = fakeRes();
  await connectRefreshHandler(off.deps)({ query: { t: signRefreshToken(7, SECRET) } } as unknown as Request, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.headers.Location, undefined);
});
