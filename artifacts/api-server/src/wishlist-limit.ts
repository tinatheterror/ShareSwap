import rateLimit from "express-rate-limit";
import type { Request, Response } from "express";
import { PostgresRateLimitStore } from "./auth";
import { getVerificationForUser } from "./verification";

export const WISHLIST_WINDOW_MS = 24 * 60 * 60 * 1000;
export const UNVERIFIED_WISHLIST_CHANGES_PER_DAY = 10;

/**
 * Adding to or editing a wishlist is open to a member whose email is not verified yet, but only so many times a day: a wishlist
 * is text other members can read, so an unverified account must not be able to fill it. A verified member is not limited here.
 * Keyed by user, so put it after the sign-in check. Backed by Postgres, so the count holds across instances and restarts.
 */
export const unverifiedWishlistLimiter = rateLimit({
  windowMs: WISHLIST_WINDOW_MS,
  max: UNVERIFIED_WISHLIST_CHANGES_PER_DAY,
  standardHeaders: true,
  legacyHeaders: false,
  skip: async (req: Request) => {
    if (process.env.E2E_TEST_MODE === "true") return true;
    const id = (req.user as { id: number } | undefined)?.id;
    if (!id) return true;
    return (await getVerificationForUser(id)).emailVerified;
  },
  keyGenerator: (req: Request) => `user:${(req.user as { id: number } | undefined)?.id ?? "anonymous"}`,
  store: new PostgresRateLimitStore(WISHLIST_WINDOW_MS, "wishlist-unverified"),
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      code: "WISHLIST_RATE_LIMITED",
      error: `You can add or change up to ${UNVERIFIED_WISHLIST_CHANGES_PER_DAY} wishlist items a day until your email is verified. Verify your email to remove the limit.`,
    });
  },
});
