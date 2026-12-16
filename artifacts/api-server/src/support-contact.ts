import rateLimit from "express-rate-limit";
import type { Express, Request, Response } from "express";
import { PostgresRateLimitStore } from "./auth";
import { sendSupportMessageEmail } from "./mail";
import { moderationEmail } from "./moderation-config";

export const SUPPORT_MESSAGES_PER_HOUR = 5;
const WINDOW_MS = 60 * 60 * 1000;
export const SUPPORT_MESSAGE_MAX = 5000;

/** Public (the Support page is opened with no account), so it is limited per address: 5 messages an hour. */
export const supportContactLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: SUPPORT_MESSAGES_PER_HOUR,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.E2E_TEST_MODE === "true",
  store: new PostgresRateLimitStore(WINDOW_MS, "support-contact"),
  handler: (_req: Request, res: Response) => {
    res.status(429).json({ error: "Too many messages. Please try again later, or email support@shareswap.app." });
  },
});

/** Where support messages go: the admin inbox if configured, otherwise the support address itself. */
export function supportInbox(env: NodeJS.ProcessEnv = process.env): string {
  return moderationEmail(env) ?? (env.EMAIL_FROM?.trim() || "support@shareswap.app");
}

export function validateSupportMessage(body: unknown): { ok: true; value: { name: string; email: string; message: string } } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  const email = typeof b.email === "string" ? b.email.trim() : "";
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (!name || name.length > 100) return { ok: false, error: "Please enter your name." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return { ok: false, error: "Please enter a valid email address." };
  if (message.length < 5) return { ok: false, error: "Please write a message." };
  if (message.length > SUPPORT_MESSAGE_MAX) return { ok: false, error: `Please keep your message under ${SUPPORT_MESSAGE_MAX} characters.` };
  return { ok: true, value: { name, email, message } };
}

export function registerSupportContactRoutes(app: Express) {
  app.post("/api/support/contact", supportContactLimiter, async (req, res) => {
    // A hidden field real people never fill in: bots do. Answer as if it worked, send nothing.
    if (typeof req.body?.website === "string" && req.body.website.trim() !== "") { res.json({ ok: true }); return; }
    const parsed = validateSupportMessage(req.body);
    if (!parsed.ok) { res.status(400).json({ error: parsed.error }); return; }
    const sent = await sendSupportMessageEmail(supportInbox(), parsed.value);
    if (!sent) { res.status(502).json({ error: "We couldn't send your message. Please email support@shareswap.app instead." }); return; }
    res.json({ ok: true });
  });
}
