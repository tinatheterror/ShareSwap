import { and, asc, eq, sql } from "drizzle-orm";
import type { Express, Request, RequestHandler } from "express";
import { db, itemRequests, items, transactionConditionPhotos, users } from "@workspace/db";
import { privateTokenOf, savePrivateUpload } from "./private-files";
import { publicName } from "./public-identity";

/**
 * Pickup condition photos for a borrow or rental: the optional "before" record, up to 5 per person, taken at pickup and kept as evidence
 * for a later claim (the owner's claim for damage or a missing part, and the borrower's answer to it). Nothing here opens a dispute or
 * pauses a request. Private: readable by the uploader and the request's two people (private-files.ts).
 */
export const CONDITION_PHOTOS_MAX = 5;
const UPLOADS_PER_HOUR = 40;

export interface ConditionPhotoRouteDeps {
  csrfProtection: RequestHandler;
  upload: { single(field: string): RequestHandler };
}

type RequestType = "borrow" | "rent" | "swap" | null;
const typeOf = (requestType: string | null | undefined): RequestType => {
  const t = (requestType ?? "").toUpperCase();
  return t === "BORROW" ? "borrow" : t === "RENT" ? "rent" : t === "SWAP" ? "swap" : null;
};

/** Photos can be added from acceptance until the item is back: at pickup of a borrow or rental. */
export const conditionOpen = (type: RequestType, status: string) => !!type && type !== "swap" && ["ACCEPTED", "DEPOSIT_CONFIRMED", "IN_PROGRESS"].includes(status);

async function loadContext(requestId: number, userId: number) {
  const [row] = await db.select().from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(eq(itemRequests.id, requestId)).limit(1);
  if (!row) return null;
  const role = row.items.ownerId === userId ? "owner" : row.item_requests.requesterId === userId ? "requester" : null;
  return { request: row.item_requests, item: row.items, type: typeOf(row.item_requests.requestType), role };
}

export interface ConditionPhotoView {
  id: number;
  /** A private-file URL (/api/private-files/<token>): the file is served only to its uploader, the request's two people and admins. */
  url: string;
  mine: boolean;
  /** Who added it. */
  by: "owner" | "requester";
  /** Whose name to show next to the photo: the uploader's display name or username. */
  byName: string | null;
  /** Every condition photo is taken at pickup. */
  stage: "pickup";
  at: Date | null;
}

/**
 * The stored condition photos of a request, oldest first, for a claim screen. `viewerId` marks which are the viewer's own (null for an
 * admin, who owns none). The caller has already decided that the viewer may see them: the request's owner or requester, or an admin.
 */
export async function conditionPhotosFor(requestId: number, viewerId: number | null): Promise<ConditionPhotoView[]> {
  const [request] = await db.select({ ownerId: items.ownerId }).from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(eq(itemRequests.id, requestId)).limit(1);
  if (!request) return [];
  const rows = await db
    .select({ photo: transactionConditionPhotos, displayName: users.displayName, username: users.username })
    .from(transactionConditionPhotos)
    .leftJoin(users, eq(users.id, transactionConditionPhotos.userId))
    .where(eq(transactionConditionPhotos.transactionId, requestId))
    .orderBy(asc(transactionConditionPhotos.createdAt));
  return rows.map(({ photo, displayName, username }) => ({
    id: photo.id,
    url: photo.url,
    mine: viewerId !== null && photo.userId === viewerId,
    by: photo.userId === request.ownerId ? "owner" : "requester",
    byName: publicName({ displayName, username }),
    stage: "pickup",
    at: photo.createdAt,
  }));
}

export function addConditionPhotoRoutes(app: Express, deps: ConditionPhotoRouteDeps) {
  const { csrfProtection, upload } = deps;
  const userOf = (req: Request) => (req.user as { id: number }).id;
  const idOf = (req: Request) => parseInt(String(req.params.requestId), 10);

  async function recentUploads(userId: number, purpose: string) {
    const r = await db.execute(sql`SELECT count(*)::int AS n FROM evidence_uploads WHERE user_id = ${userId} AND purpose = ${purpose} AND created_at > now() - interval '1 hour'`);
    return Number((r.rows[0] as { n?: number } | undefined)?.n ?? 0);
  }

  
  app.get("/api/requests/:requestId/condition-photos", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = idOf(req);
      if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid request" });
      const ctx = await loadContext(requestId, userOf(req));
      if (!ctx) return res.status(404).json({ error: "Request not found" });
      if (!ctx.role) return res.status(403).json({ error: "Unauthorized" });
      const photos = await conditionPhotosFor(requestId, userOf(req));
      return res.json({ canAdd: conditionOpen(ctx.type, ctx.request.status), max: CONDITION_PHOTOS_MAX, requestType: ctx.request.requestType, photos });
    } catch (error) {
      console.error("Error loading condition photos:", error);
      return res.status(500).json({ error: "Failed to load the photos" });
    }
  });

  app.post("/api/requests/:requestId/condition-photos", csrfProtection, upload.single("photo"), async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = idOf(req);
      if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid request" });
      if (!req.file) return res.status(400).json({ error: "No photo provided" });
      const userId = userOf(req);
      const ctx = await loadContext(requestId, userId);
      if (!ctx) return res.status(404).json({ error: "Request not found" });
      if (!ctx.role) return res.status(403).json({ error: "Unauthorized" });
      if (!conditionOpen(ctx.type, ctx.request.status)) return res.status(409).json({ error: "Condition photos can be added at pickup of a borrow or rental.", code: "NOT_AVAILABLE" });
      if (await recentUploads(userId, "condition_photo") >= UPLOADS_PER_HOUR) return res.status(429).json({ error: "Too many photos. Try again later." });
      const url = await savePrivateUpload(userId, req.file, "condition_photo");
      // The cap is checked under the request-row lock so two uploads at once cannot pass 5.
      const saved = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${requestId} FOR UPDATE`);
        const mine = await tx.select({ id: transactionConditionPhotos.id }).from(transactionConditionPhotos)
          .where(and(eq(transactionConditionPhotos.transactionId, requestId), eq(transactionConditionPhotos.userId, userId)));
        if (mine.length >= CONDITION_PHOTOS_MAX) return null;
        const [row] = await tx.insert(transactionConditionPhotos).values({ transactionId: requestId, userId, url }).returning();
        return row;
      });
      if (!saved) return res.status(409).json({ error: `You can add up to ${CONDITION_PHOTOS_MAX} photos.`, code: "TOO_MANY_PHOTOS" });
      return res.json({ id: saved.id, url: saved.url, mine: true, at: saved.createdAt });
    } catch (error) {
      console.error("Condition photo upload error:", error);
      return res.status(500).json({ error: "Failed to upload photo" });
    }
  });

  app.delete("/api/requests/:requestId/condition-photos/:photoId", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = idOf(req);
      const photoId = parseInt(String(req.params.photoId), 10);
      if (!Number.isInteger(requestId) || !Number.isInteger(photoId)) return res.status(400).json({ error: "Invalid request" });
      const ctx = await loadContext(requestId, userOf(req));
      if (!ctx) return res.status(404).json({ error: "Request not found" });
      if (!ctx.role) return res.status(403).json({ error: "Unauthorized" });
      if (!conditionOpen(ctx.type, ctx.request.status)) return res.status(409).json({ error: "These photos can no longer be changed.", code: "NOT_AVAILABLE" });
      const removed = await db.delete(transactionConditionPhotos)
        .where(and(eq(transactionConditionPhotos.id, photoId), eq(transactionConditionPhotos.transactionId, requestId), eq(transactionConditionPhotos.userId, userOf(req))))
        .returning({ id: transactionConditionPhotos.id });
      if (!removed.length) return res.status(404).json({ error: "Photo not found" });
      return res.json({ success: true });
    } catch (error) {
      console.error("Condition photo delete error:", error);
      return res.status(500).json({ error: "Failed to remove the photo" });
    }
  });
}
