import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Express, Request, Response, NextFunction } from "express";
import type { JWTVerifyGetKey } from "jose";
import {
  APPLE_AUTHORIZE_URL,
  APPLE_TOKEN_KEY_ENV,
  AppleAuthError,
  appleConfigFromEnv,
  exchangeAppleAuthorizationCode,
  verifyAppleIdentityToken,
  verifyAppleNotification,
  sha256Hex,
  type AppleClientDeps,
  type AppleConfig,
  type AppleIdentity,
} from "./apple-auth";
import { APPLE_NOTIFICATIONS_PATH, handleAppleNotification, type AppleNotificationOptions } from "./apple-notifications";
import { appleFullName, resolveAppleUser, storeAppleRefreshToken, type AppleSignInDeps } from "./apple-signin";
import { REFERRAL_NOT_FOUND_CODE, REFERRAL_NOT_FOUND_MESSAGE } from "./referrals";
import { csrfProtection } from "./csrf";

const CALLBACK_PATH = "/api/auth/apple/callback";

/**
 * Apple sends the person's name once, on the first authorization only. If that first sign-in is refused (a referral code that belongs to
 * nobody), the name would be gone on the retry, so it is kept in the session for an hour and used if the retry comes without one.
 */
export const APPLE_NAME_KEEP_MS = 60 * 60 * 1000;
/** A sign-in that is waiting for the person's name can be finished for this long (Apple's tokens and codes do not last much longer). */
export const APPLE_PENDING_MS = 10 * 60 * 1000;
export const APPLE_NAME_REQUIRED_CODE = "APPLE_NAME_REQUIRED";
export const APPLE_NAME_REQUIRED_MESSAGE = "Tell us your name to finish signing up.";
export const APPLE_PENDING_EXPIRED_CODE = "APPLE_SIGN_IN_EXPIRED";

type PendingAppleSignIn = {
  identity: AppleIdentity;
  referralCode: string | null;
  authorizationCode: string | null;
  audience: "native" | "web";
  at: number;
};

/** One person's name in a form: each part trimmed, both required, kept short. */
export function appleNameFromForm(firstName: unknown, lastName: unknown): string | null {
  const clean = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
  const first = clean(firstName);
  const last = clean(lastName);
  if (!first || !last || first.length > 50 || last.length > 50) return null;
  return `${first} ${last}`;
}

/** Everything the routes take from the rest of auth.ts, passed in so this file does not import it back. */
/** The `aud` claim of a JWT without checking anything, only to say in the log which app the token was made for. */
function unverifiedAudience(token: string): string | null {
  try {
    const aud = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()).aud;
    return typeof aud === "string" ? aud : null;
  } catch {
    return null;
  }
}

export type AppleRouteDeps = AppleSignInDeps & {
  authLimiter: (req: Request, res: Response, next: NextFunction) => void;
  login(req: Request, user: unknown): Promise<void>;
  storeNativeToken(userId: number, prefix?: string): Promise<string>;
  reactivationPrefix: string;
  sessionSecret: string;
};

/** Tests replace these; production leaves them alone (Apple's real keys, real fetch, process.env). */
export const appleRuntime: { keys?: JWTVerifyGetKey; fetch?: AppleClientDeps["fetch"]; env: NodeJS.ProcessEnv; alertAdmins?: AppleNotificationOptions["alertAdmins"] } = { env: process.env };

/** Sign in with Apple is on only when the four Apple settings and the token-encryption key are all present. */
export function appleSignInConfig(env: NodeJS.ProcessEnv = appleRuntime.env): AppleConfig | null {
  const config = appleConfigFromEnv(env);
  if (!config || !env[APPLE_TOKEN_KEY_ENV]?.trim()) return null;
  return config;
}

/** The web return URL, from trusted configuration (never the Host header), and it must be the one registered with Apple. */
export function resolveAppleRedirectUri(env: NodeJS.ProcessEnv = appleRuntime.env): string {
  const configured = env.APPLE_REDIRECT_URL?.trim();
  const candidate = configured || (env.CUSTOM_DOMAIN ? `https://${env.CUSTOM_DOMAIN}${CALLBACK_PATH}` : `https://shareswap.app${CALLBACK_PATH}`);
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error("The Apple return URL must be a valid HTTPS URL");
  }
  if (url.protocol !== "https:" || url.pathname !== CALLBACK_PATH || url.search || url.hash || url.username || url.password) {
    throw new Error(`The Apple return URL must be an HTTPS URL ending in ${CALLBACK_PATH}`);
  }
  return url.href;
}

const sign = (secret: string, value: string) => createHmac("sha256", secret).update(`apple-state:${value}`).digest("base64url");

/**
 * Where the system browser may send the Android app back to: the app's own scheme. Expo Go's exp:// links are accepted
 * outside production only. Anything else is ignored (an open redirect would hand the one-time token to another site).
 */
export function allowedAppRedirect(value: unknown, env: NodeJS.ProcessEnv = appleRuntime.env): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === "shareswap:") return value;
  if ((url.protocol === "exp:" || url.protocol === "exps:") && env.NODE_ENV !== "production") return value;
  return null;
}

const withParams = (base: string, params: string) => `${base}${base.includes("?") ? "&" : "?"}${params}`;

/**
 * `state` is `<nonce>.<expiry>.<app redirect, base64url or empty>.<signature>`. The nonce is also kept in the session, which
 * is what ties the callback to this browser; the redirect rides in the state (not the session) so it cannot be swapped.
 */
function makeState(secret: string, nonce: string, redirect: string | null, now = Date.now()) {
  const body = `${nonce}.${now + 10 * 60 * 1000}.${redirect ? Buffer.from(redirect).toString("base64url") : ""}`;
  return `${body}.${sign(secret, body)}`;
}

function readState(secret: string, state: unknown, now = Date.now()): { nonce: string; redirect: string | null } | null {
  if (typeof state !== "string") return null;
  const parts = state.split(".");
  if (parts.length !== 4) return null;
  const [nonce, expiry, encodedRedirect, signature] = parts;
  if (!nonce || !expiry || !signature) return null;
  const expected = Buffer.from(sign(secret, `${nonce}.${expiry}.${encodedRedirect}`));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (!(Number(expiry) > now)) return null;
  return { nonce, redirect: encodedRedirect ? allowedAppRedirect(Buffer.from(encodedRedirect, "base64url").toString()) : null };
}

export const reactivationRedirectFor = (token: string) => `/auth?reactivate=apple&token=${token}`;

export function registerAppleRoutes(app: Express, deps: AppleRouteDeps) {
  const unavailable = (res: Response) => res.status(503).json({ message: "Sign in with Apple is not available right now." });

  async function exchangeAndStore(config: AppleConfig, userId: number, code: unknown, clientId: string, redirectUri?: string) {
    if (typeof code !== "string" || !code) return;
    try {
      const { refreshToken } = await exchangeAppleAuthorizationCode(config, { code, clientId, redirectUri }, { fetch: appleRuntime.fetch });
      await storeAppleRefreshToken(userId, { refreshToken, clientId }, appleRuntime.env);
    } catch (error) {
      // The sign-in stands: the person proved who they are. Without the token deletion cannot revoke the grant, so say so.
      console.error(`[apple] could not keep a refresh token for user ${userId}:`, error instanceof AppleAuthError ? error.message : error);
    }
  }

  const saveSession = (session: any) => new Promise<void>((resolve, reject) => session.save((err: unknown) => (err ? reject(err) : resolve())));

  /** The name Apple sent this time, or else the one kept from a refused sign-in of the same Apple account within the last hour. */
  function nameFor(session: any, sub: string, sent: string | null): string | null {
    if (sent) return sent;
    const kept = session?.appleNameKept;
    if (kept && kept.sub === sub && typeof kept.name === "string" && Date.now() - kept.at < APPLE_NAME_KEEP_MS) return kept.name;
    if (kept) delete session.appleNameKept;
    return null;
  }
  const keepName = (session: any, sub: string, name: string | null) => {
    if (name && session) session.appleNameKept = { sub, name, at: Date.now() };
  };
  const finished = (session: any) => {
    delete session.appleNameKept;
    delete session.applePending;
  };

  const refusal = (reason: "banned" | "blocked") =>
    reason === "banned" ? "This account cannot be used on ShareSwap." : "This account is not available.";

  // Apple's server-to-server notifications (consent revoked, Apple ID deleted, relay email forwarding off/on). Apple posts
  // JSON {"payload": "<signed JWT>"}. There is no session, cookie or CSRF token: the signature is the authentication.
  app.post(APPLE_NOTIFICATIONS_PATH, async (req, res, next) => {
    try {
      const config = appleSignInConfig();
      if (!config) return unavailable(res);
      const payload = req.body?.payload;
      if (typeof payload !== "string" || !payload) return res.status(400).json({ message: "Missing payload" });
      let event;
      try {
        event = await verifyAppleNotification(payload, { audience: [config.servicesId, config.bundleId], keys: appleRuntime.keys });
      } catch (error) {
        // Apple's keys unreachable is ours to retry (5xx); a payload that does not verify is not (4xx).
        if (error instanceof AppleAuthError && error.code === "apple_unavailable") return res.status(503).json({ message: "Try again" });
        return res.status(400).json({ message: "The notification could not be verified" });
      }
      const result = await handleAppleNotification(event, { alertAdmins: appleRuntime.alertAdmins });
      console.log(`[apple] notification ${event.type}: ${result}`);
      return res.status(200).json({ ok: true });
    } catch (error) {
      return next(error);
    }
  });

  // Native iOS: the app sends what expo-apple-authentication returned, plus the raw nonce it hashed for Apple.
  app.post("/api/auth/apple/native", deps.authLimiter, async (req, res, next) => {
    try {
      const config = appleSignInConfig();
      if (!config) return unavailable(res);
      const { identityToken, authorizationCode, nonce, fullName, ref } = req.body ?? {};
      if (typeof identityToken !== "string" || typeof nonce !== "string" || nonce.length < 16) {
        return res.status(400).json({ message: "Apple sign-in details are missing." });
      }
      let identity;
      try {
        identity = await verifyAppleIdentityToken(identityToken, { audience: [config.bundleId], expectedNonce: sha256Hex(nonce), keys: appleRuntime.keys });
      } catch (error) {
        if (error instanceof AppleAuthError && error.code === "apple_unavailable") return res.status(503).json({ message: "Apple could not be reached. Try again." });
        const aud = unverifiedAudience(identityToken);
        console.warn(`[apple] native sign-in refused: ${error instanceof Error ? error.message : error}; token audience ${aud ?? "unreadable"}, accepted ${config.bundleId}`);
        return res.status(401).json({ message: "Apple sign-in could not be verified." });
      }
      const session = req.session as any;
      const sentName = appleFullName(fullName);
      const referralCode = typeof ref === "string" ? ref : null;
      const outcome = await resolveAppleUser(identity, { fullName: nameFor(session, identity.sub, sentName), referralCode, requireName: true }, deps);
      if (outcome.kind === "refused") return res.status(403).json({ message: refusal(outcome.reason) });
      // Only reached when a new account would have been made with a code that belongs to nobody; an existing member's code is ignored.
      if (outcome.kind === "referral_not_found") {
        keepName(session, identity.sub, sentName);
        await saveSession(session);
        return res.status(400).json({ code: REFERRAL_NOT_FOUND_CODE, message: REFERRAL_NOT_FOUND_MESSAGE });
      }
      // A new member Apple gave no name for (a private relay address): hold the verified sign-in and ask, rather than call them "Member".
      if (outcome.kind === "name_required") {
        session.applePending = { identity, referralCode, authorizationCode: typeof authorizationCode === "string" ? authorizationCode : null, audience: "native", at: Date.now() } satisfies PendingAppleSignIn;
        await saveSession(session);
        return res.status(400).json({ code: APPLE_NAME_REQUIRED_CODE, message: APPLE_NAME_REQUIRED_MESSAGE });
      }
      if (outcome.kind === "reactivate") {
        const token = await deps.storeNativeToken(outcome.userId, deps.reactivationPrefix);
        return res.json({ reactivate: true, token });
      }
      await exchangeAndStore(config, outcome.user.id, authorizationCode, config.bundleId);
      await deps.login(req, outcome.user);
      finished(req.session as any);
      return res.json(outcome.user);
    } catch (error) {
      return next(error);
    }
  });

  // Web: send the browser to Apple. The nonce lives in the session and inside the signed state.
  app.get("/api/auth/apple/start", deps.authLimiter, async (req, res, next) => {
    const config = appleSignInConfig();
    if (!config) {
      res.redirect("/auth?apple=unavailable");
      return;
    }
    // A typed referral code is not checked here: someone already signed up must never be stopped by one. It is judged once Apple has said
    // who they are, and only if that makes a new account.
    const nonce = randomBytes(24).toString("base64url");
    const session = req.session as any;
    session.appleAuth = { nonce };
    if (typeof req.query.ref === "string" && req.query.ref) session.pendingReferralCode = req.query.ref;
    const params = new URLSearchParams({
      response_type: "code id_token",
      response_mode: "form_post",
      client_id: config.servicesId,
      redirect_uri: resolveAppleRedirectUri(),
      scope: "name email",
      state: makeState(deps.sessionSecret, nonce, allowedAppRedirect(req.query.platform === "native" ? req.query.redirect_uri : null)),
      nonce,
    });
    session.save((err: unknown) => (err ? next(err) : res.redirect(`${APPLE_AUTHORIZE_URL}?${params}`)));
  });

  // Web: Apple posts the result back here (form_post). Also the return leg of the Android app, which opens this flow in
  // the system browser: then the state carries the app's redirect, and the app gets a one-time token instead of a session.
  app.post(CALLBACK_PATH, deps.authLimiter, async (req, res, next) => {
    try {
      const config = appleSignInConfig();
      const early = readState(deps.sessionSecret, req.body?.state);
      const app_ = early?.redirect ?? null;
      const back = (webPath: string, appParams: string) => res.redirect(app_ ? withParams(app_, appParams) : webPath);
      if (!config) return back("/auth?apple=unavailable", "apple=unavailable");
      if (req.body?.error) return back("/auth", "apple=cancelled"); // the person cancelled
      const session = req.session as any;
      const sessionNonce: string | undefined = session?.appleAuth?.nonce;
      if (!early || !sessionNonce || early.nonce !== sessionNonce || typeof req.body?.id_token !== "string") {
        return back("/auth?apple=failed", "apple=failed");
      }
      delete session.appleAuth; // one try per start
      // express-session can send the redirect before it has written the session, so a quick second request would still see
      // the nonce. Save first, so the single try is really single.
      await new Promise<void>((resolve, reject) => session.save((err: unknown) => (err ? reject(err) : resolve())));
      let identity;
      try {
        identity = await verifyAppleIdentityToken(req.body.id_token, { audience: [config.servicesId], expectedNonce: sessionNonce, keys: appleRuntime.keys });
      } catch {
        return back("/auth?apple=failed", "apple=failed");
      }
      // `user` is a JSON string, present on the first authorization only.
      let fullName: string | null = null;
      if (typeof req.body.user === "string") {
        try {
          fullName = appleFullName(JSON.parse(req.body.user)?.name);
        } catch {
          fullName = null;
        }
      }
      const referralCode = typeof session.pendingReferralCode === "string" ? session.pendingReferralCode : null;
      delete session.pendingReferralCode;
      // Only the website can ask for a missing name: the Android browser flow has no screen of ours to ask on.
      const outcome = await resolveAppleUser(identity, { fullName: nameFor(session, identity.sub, fullName), referralCode, requireName: !app_ }, deps);
      if (outcome.kind === "refused") return back("/auth?apple=refused", "apple=refused");
      if (outcome.kind === "referral_not_found") {
        keepName(session, identity.sub, fullName);
        await saveSession(session);
        return back("/auth?referral=not_found", "referral=not_found");
      }
      if (outcome.kind === "name_required") {
        session.applePending = { identity, referralCode, authorizationCode: typeof req.body.code === "string" ? req.body.code : null, audience: "web", at: Date.now() } satisfies PendingAppleSignIn;
        await saveSession(session);
        return res.redirect("/auth?apple=name_required");
      }
      if (outcome.kind === "reactivate") {
        const token = await deps.storeNativeToken(outcome.userId, deps.reactivationPrefix);
        return back(reactivationRedirectFor(token), `reactivate=1&token=${token}`);
      }
      finished(session);
      await exchangeAndStore(config, outcome.user.id, req.body.code, config.servicesId, resolveAppleRedirectUri());
      if (app_) {
        // The app redeems this at POST /api/auth/exchange-token, as it does for Google, so the session cookie lands in
        // the app's own cookie jar rather than the system browser's.
        return res.redirect(withParams(app_, `token=${await deps.storeNativeToken(outcome.user.id)}`));
      }
      await deps.login(req, outcome.user);
      return res.redirect("/");
    } catch (error) {
      return next(error);
    }
  });

  // The second half of a sign-up that was waiting for a name: the verified Apple identity was kept in this session, the person has now typed a
  // first and last name, and the account is made with it. Nothing here trusts the client about who they are.
  app.post("/api/auth/apple/complete-name", deps.authLimiter, csrfProtection, async (req, res, next) => {
    try {
      const config = appleSignInConfig();
      if (!config) return unavailable(res);
      const session = req.session as any;
      const pending: PendingAppleSignIn | undefined = session?.applePending;
      if (!pending || Date.now() - pending.at > APPLE_PENDING_MS) {
        if (session) delete session.applePending;
        return res.status(410).json({ code: APPLE_PENDING_EXPIRED_CODE, message: "That took too long. Please continue with Apple again." });
      }
      const name = appleNameFromForm(req.body?.firstName, req.body?.lastName);
      if (!name) return res.status(400).json({ message: "Please enter your first and last name." });

      const outcome = await resolveAppleUser(pending.identity, { fullName: name, referralCode: pending.referralCode }, deps);
      if (outcome.kind === "refused") return res.status(403).json({ message: refusal(outcome.reason) });
      if (outcome.kind === "referral_not_found") {
        keepName(session, pending.identity.sub, name);
        delete session.applePending;
        await saveSession(session);
        return res.status(400).json({ code: REFERRAL_NOT_FOUND_CODE, message: REFERRAL_NOT_FOUND_MESSAGE });
      }
      if (outcome.kind === "name_required" || outcome.kind === "reactivate") return res.status(400).json({ message: "Please continue with Apple again." });
      const clientId = pending.audience === "native" ? config.bundleId : config.servicesId;
      await exchangeAndStore(config, outcome.user.id, pending.authorizationCode, clientId, pending.audience === "native" ? undefined : resolveAppleRedirectUri());
      await deps.login(req, outcome.user);
      finished(req.session as any);
      return res.json(outcome.user);
    } catch (error) {
      return next(error);
    }
  });
}
