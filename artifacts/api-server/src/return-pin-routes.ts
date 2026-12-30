import type { Express, RequestHandler } from "express";
import { eq } from "drizzle-orm";
import { db, itemRequests, items } from "@workspace/db";
import { enterReturnPin, getReturnPin, returnPinState } from "./return-pin";
import type { ReturnRecoveryResult } from "./return-recovery-service";

/**
 * The two Return PIN routes.
 *   GET  /api/requests/:requestId/return-pin          what the return screens need (the owner's answer, and only while the item is out, has the PIN)
 *   POST /api/requests/:requestId/return-pin/verify   the borrower types the PIN: the item is marked returned at that moment
 * Nothing here logs, notifies or answers the borrower with the PIN.
 */
export function addReturnPinRoutes(app: Express, deps: {
  csrfProtection: RequestHandler;
  now: () => Date;
  sendFrame: (userId: number | null, frame: Record<string, unknown>) => void;
  sendPush: (userId: number, payload: { title: string; body: string; data: Record<string, unknown> }) => Promise<unknown>;
  /** Completes a return whose deposit was handled in person (no refund, no wait). */
  completeReturn: (requestId: number) => Promise<ReturnRecoveryResult>;
}) {
  app.get("/api/requests/:requestId/return-pin", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = parseInt(String(req.params.requestId));
      if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid id" });
      const [found] = await db.select({ ownerId: items.ownerId, requesterId: itemRequests.requesterId, status: itemRequests.status, depositMethod: itemRequests.depositMethod, depositPaymentIntentId: itemRequests.depositPaymentIntentId })
        .from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(eq(itemRequests.id, requestId)).limit(1);
      if (!found) return res.status(404).json({ error: "Request not found" });
      const userId = (req.user as { id: number }).id;
      const role = found.ownerId === userId ? "owner" : found.requesterId === userId ? "borrower" : null;
      if (!role) return res.status(403).json({ error: "Unauthorized" });
      res.set("Cache-Control", "private, no-store");
      return res.json(returnPinState({ row: await getReturnPin(requestId), role, status: found.status, depositMethod: found.depositMethod, hasAppDeposit: !!found.depositPaymentIntentId, now: deps.now() }));
    } catch {
      return res.status(500).json({ error: "Failed to load the Return PIN" });
    }
  });

  app.post("/api/requests/:requestId/return-pin/verify", deps.csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const result = await enterReturnPin({ requestId: parseInt(String(req.params.requestId)), userId: (req.user as { id: number }).id, pin: req.body?.pin, now: deps.now() });
      res.set("Cache-Control", "private, no-store");
      if (!result.ok) return res.status(result.status).json(result.body);

      // The owner hears once, with the notification they already get for a return (plus the "report any problem by" sentence).
      deps.sendFrame(result.ownerId, { type: "new_message", message: result.chatMessage });
      void deps.sendPush(result.ownerId, {
        title: result.notification.title, body: result.notification.message,
        data: { screen: "chat", chatUserId: result.borrowerId, requestId: result.requestId, itemId: result.itemId },
      }).catch(() => {});

      if (result.inPerson) {
        // Nothing to refund and nothing to wait for: finish the return now. If that does not finish, the 48-hour timer and return recovery retry it.
        let finished = false;
        try { finished = (await deps.completeReturn(result.requestId)).status === "completed"; } catch (error) { console.error(`[return-pin] could not finish request ${result.requestId} at once:`, (error as Error)?.message ?? "unknown error"); }
        return res.json({ success: true, inPerson: true, returned: true, completed: finished, reportBy: null, message: "Return confirmed." });
      }
      return res.json({
        success: true, inPerson: false, returned: true, completed: false, reportBy: result.refundDueAt!.toISOString(),
        message: "Return recorded. Your deposit is refunded when the owner confirms, or automatically after 48 hours unless a problem is reported.",
      });
    } catch (error) {
      console.error("[return-pin] could not enter the Return PIN:", (error as Error)?.message ?? "unknown error");
      return res.status(500).json({ error: "Could not enter the Return PIN" });
    }
  });
}
