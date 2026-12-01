import rateLimit from "express-rate-limit";
import type { Request, Response } from "express";
import { PostgresRateLimitStore } from "./auth";

export const INVITE_LOOKUP_WINDOW_MS = 60_000;
export const INVITE_LOOKUPS_PER_WINDOW = 30;

/**
 * GET /api/referrals/invite is public (the invite page is opened by someone with no account), so it tells a code from a guess only
 * slowly: 30 lookups a minute per address. Backed by Postgres, so the limit holds across instances and restarts.
 */
export const inviteLookupLimiter = rateLimit({
  windowMs: INVITE_LOOKUP_WINDOW_MS,
  max: INVITE_LOOKUPS_PER_WINDOW,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.E2E_TEST_MODE === "true",
  store: new PostgresRateLimitStore(INVITE_LOOKUP_WINDOW_MS, "referral-invite"),
  handler: (_req: Request, res: Response) => {
    res.status(429).json({ code: "INVITE_RATE_LIMITED", error: "Too many tries. Please wait a moment." });
  },
});
