import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";

/**
 * Stripe Connect onboarding only accepts https return/refresh URLs, so the mobile app (which used to send an app
 * deep link, rejected as url_invalid) is given two pages on the API's own domain instead. Nothing in the request
 * decides where they redirect: the return page links to a fixed app address, and the refresh page only ever
 * redirects to the Stripe-hosted link it just created, so neither can be used as an open redirect.
 */
export const CONNECT_RETURN_PATH = "/api/stripe/connect/return";
export const CONNECT_REFRESH_PATH = "/api/stripe/connect/refresh";

export const PROD_APP_SCHEME = "shareswap";
/** Development builds (expo-dev-client) register the app scheme with this prefix. */
export const DEV_APP_SCHEME = "exp+shareswap";
/** The only places the return page can send the app. */
export const APP_RETURN_PATHS = { done: "wallet?connected=true", reconnect: "wallet?reconnect=true" } as const;
export type ConnectAppResult = keyof typeof APP_RETURN_PATHS;

export const REFRESH_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export function appReturnLink(result: ConnectAppResult, dev: boolean): string {
  return `${dev ? DEV_APP_SCHEME : PROD_APP_SCHEME}://${APP_RETURN_PATHS[result]}`;
}

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const sign = (payload: string, secret: string) => createHmac("sha256", secret).update(payload).digest("base64url");

/** Short-lived signed token naming the user, so the refresh page works in a browser that has no session cookie. */
export function signRefreshToken(userId: number, secret: string, now = Date.now()): string {
  const payload = b64(JSON.stringify({ u: userId, e: now + REFRESH_TOKEN_TTL_MS }));
  return `${payload}.${sign(payload, secret)}`;
}

export function verifyRefreshToken(token: unknown, secret: string, now = Date.now()): number | null {
  if (typeof token !== "string" || token.length > 512) return null;
  const [payload, mac, extra] = token.split(".");
  if (!payload || !mac || extra !== undefined) return null;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const { u, e } = JSON.parse(Buffer.from(payload, "base64url").toString());
    return Number.isInteger(u) && typeof e === "number" && e > now ? u : null;
  } catch {
    return null;
  }
}

/** The return and refresh URLs given to Stripe. Mobile always gets the https pages; web keeps its own pages. */
export function connectLinkUrls(opts: { client: unknown; baseUrl: string; userId: number; secret: string; now?: number }) {
  if (opts.client === "mobile") {
    return {
      returnUrl: `${opts.baseUrl}${CONNECT_RETURN_PATH}`,
      refreshUrl: `${opts.baseUrl}${CONNECT_REFRESH_PATH}?t=${signRefreshToken(opts.userId, opts.secret, opts.now)}`,
    };
  }
  return {
    returnUrl: `${opts.baseUrl}/my-balance?connected=true`,
    refreshUrl: `${opts.baseUrl}/my-balance?reconnect=true`,
  };
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function renderReturnPage(appLink: string): string {
  const href = escapeHtml(appLink);
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"><title>Back to ShareSwap</title>` +
    `<meta http-equiv="refresh" content="0;url=${href}"></head>` +
    `<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px">` +
    `<p>Returning to ShareSwap…</p>` +
    `<p><a href="${href}" style="display:inline-block;padding:12px 24px;border-radius:8px;background:#0d9488;color:#fff;text-decoration:none">Back to ShareSwap</a></p>` +
    `</body></html>`
  );
}

/** GET handler for the return page. Takes no input: the app address is fixed. */
export function connectReturnHandler(deps: { isDev?: () => boolean } = {}) {
  return (_req: Request, res: Response): void => {
    const dev = (deps.isDev ?? (() => process.env.NODE_ENV !== "production" && !process.env.REPLIT_DEPLOYMENT))();
    res
      .status(200)
      .set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" })
      .type("html")
      .send(renderReturnPage(appReturnLink("done", dev)));
  };
}

export interface ConnectRefreshDeps {
  secret: () => string;
  baseUrl: (req: Request) => string;
  /** The user's Connect account id, or null when they have none. */
  getAccountId: (userId: number) => Promise<string | null>;
  createLink: (args: { account: string; refresh_url: string; return_url: string }) => Promise<{ url: string }>;
}

/** GET handler for the refresh page: makes a fresh onboarding link and redirects to it. */
export function connectRefreshHandler(deps: ConnectRefreshDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const token = req.query.t;
    const userId = verifyRefreshToken(token, deps.secret());
    if (userId === null) {
      res.status(400).type("text/plain").send("This link has expired. Open ShareSwap and start payout setup again.");
      return;
    }
    try {
      const account = await deps.getAccountId(userId);
      if (!account) {
        res.status(404).type("text/plain").send("No payout account found. Open ShareSwap and start payout setup again.");
        return;
      }
      const baseUrl = deps.baseUrl(req);
      const link = await deps.createLink({
        account,
        return_url: `${baseUrl}${CONNECT_RETURN_PATH}`,
        // Same signed token again, so the next expiry can refresh too.
        refresh_url: `${baseUrl}${CONNECT_REFRESH_PATH}?t=${signRefreshToken(userId, deps.secret())}`,
      });
      // Only ever send the browser to Stripe's own host.
      if (!/^https:\/\/connect\.stripe\.com\//.test(link.url)) throw new Error("Unexpected account link host");
      res.status(302).set({ Location: link.url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).end();
    } catch (error: any) {
      console.error("Error refreshing Stripe Connect onboarding link:", { type: error?.type, code: error?.code, message: error?.message });
      res.status(500).type("text/plain").send("Could not continue payout setup. Open ShareSwap and try again.");
    }
  };
}
