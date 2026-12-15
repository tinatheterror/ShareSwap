import { and, eq, inArray, sql } from "drizzle-orm";
import { db, itemAvailabilitySubscribers, itemRequests, items, notifications } from "@workspace/db";
import { sendPushToUser } from "./push-notifications";
import { isDueForExpiry } from "./request-expiry-service";

/**
 * "Notify me when available": a person subscribes to an item that is out, and is told once when it is back.
 *
 * - Subscribing is allowed only for an item that is out right now and is not the person's own (availabilitySubscribeCheck).
 * - When the item is freed, every subscriber gets an in-app notification and a push that opens the item, and the subscriptions are
 *   deleted: one notice per subscription. The rows are claimed with a single DELETE ... RETURNING, so two paths freeing the same
 *   item at once (or the sweep and a path) can never notify anyone twice.
 * - Every path that frees an item calls notifyAvailabilitySubscribers after it commits. sendMissedAvailabilityNotices is the
 *   backstop: it finds subscribers whose item is available and not out and tells them, so a path that was missed still delivers.
 */

/** Requests in these statuses hold the item: it is "out" (the same list the item page uses for isCurrentlyOut). */
export const ITEM_OUT_STATUSES = ["ACCEPTED", "IN_PROGRESS", "HANDOFF_CONFIRMED", "DEPOSIT_CONFIRMED", "AWAITING_HANDOFF_CONFIRM", "HANDOFF_DISPUTED", "DISPUTED"] as const;

export const ITEM_AVAILABLE_NOTIFICATION_TYPE = "item_available";
export const ITEM_AVAILABLE_TITLE = "Item Now Available";

const shortName = (name: string) => (name.length > 22 ? `${name.slice(0, 22)}…` : name);

export function itemAvailableCopy(itemName: string) {
  return { type: ITEM_AVAILABLE_NOTIFICATION_TYPE, title: ITEM_AVAILABLE_TITLE, message: `${shortName(itemName)} is now available.` };
}

/** The request that holds the item right now, or null. A request past its handoff cutoff no longer holds it, even before it is marked expired. */
export async function currentlyOutRequest(itemId: number, now: Date = new Date()) {
  const rows = await db
    .select({
      id: itemRequests.id, endDate: itemRequests.endDate, counterEndDate: itemRequests.counterEndDate, startDate: itemRequests.startDate,
      counterStartDate: itemRequests.counterStartDate, status: itemRequests.status, requestType: itemRequests.requestType,
    })
    .from(itemRequests)
    .where(and(eq(itemRequests.itemId, itemId), inArray(itemRequests.status, [...ITEM_OUT_STATUSES])));
  return rows.find((row) => !isDueForExpiry(row, now)) ?? null;
}

export type AvailabilitySubscribeBlock = { status: 404 | 400 | 403; error: string; code: string };

/** Why this person cannot subscribe to this item, or null when they can. */
export async function availabilitySubscribeCheck(itemId: number, userId: number, now: Date = new Date()): Promise<AvailabilitySubscribeBlock | null> {
  if (!Number.isInteger(itemId)) return { status: 404, error: "Item not found", code: "ITEM_NOT_FOUND" };
  const [item] = await db.select({ ownerId: items.ownerId, isDeleted: items.isDeleted }).from(items).where(eq(items.id, itemId)).limit(1);
  if (!item || item.isDeleted) return { status: 404, error: "Item not found", code: "ITEM_NOT_FOUND" };
  if (item.ownerId === userId) return { status: 403, error: "You can't ask to be notified about your own item.", code: "OWN_ITEM" };
  if (!(await currentlyOutRequest(itemId, now))) return { status: 400, error: "This item is available now, so there is nothing to wait for.", code: "ITEM_NOT_OUT" };
  return null;
}

export interface NotifyDeps {
  push?: typeof sendPushToUser;
}

/**
 * Tells everyone waiting for this item that it is available, once, and removes their subscriptions. Safe to call from any path that
 * frees an item, any number of times: the second call finds nobody. Never throws. Returns how many people were told.
 */
export async function notifyAvailabilitySubscribers(itemId: number, itemName: string, deps: NotifyDeps = {}): Promise<number> {
  const push = deps.push ?? sendPushToUser;
  try {
    const copy = itemAvailableCopy(itemName);
    const told = await db.transaction(async (tx) => {
      const claimed = await tx.delete(itemAvailabilitySubscribers).where(eq(itemAvailabilitySubscribers.itemId, itemId)).returning({ userId: itemAvailabilitySubscribers.userId });
      if (claimed.length === 0) return [] as number[];
      await tx.insert(notifications).values(claimed.map((s) => ({ userId: s.userId, type: copy.type, title: copy.title, message: copy.message, itemId })));
      return claimed.map((s) => s.userId);
    });
    // The push goes after the rows are saved and the subscriptions are gone, so a push that fails can never make a second notice.
    await Promise.all(told.map((userId) =>
      Promise.resolve(push(userId, { title: copy.title, body: copy.message, data: { screen: "item", itemId, type: copy.type } }, "requests")).catch(() => undefined),
    ));
    return told.length;
  } catch (error) {
    console.error("[notifyAvailabilitySubscribers] error:", error);
    return 0;
  }
}

/** Same, for a path that makes an item available without knowing whether something else still holds it. */
export async function notifyAvailabilitySubscribersIfFree(itemId: number, itemName: string, deps: NotifyDeps & { now?: Date } = {}): Promise<number> {
  try {
    if (await currentlyOutRequest(itemId, deps.now)) return 0;
  } catch (error) {
    console.error("[notifyAvailabilitySubscribersIfFree] error:", error);
    return 0;
  }
  return notifyAvailabilitySubscribers(itemId, itemName, deps);
}

/**
 * Backstop for a path that frees an item without telling its subscribers: anyone still subscribed to an item that is listed as
 * available and is not held by a request is told now. Returns how many people were told.
 */
export async function sendMissedAvailabilityNotices(now: Date = new Date(), deps: NotifyDeps = {}): Promise<number> {
  const waiting = await db
    .selectDistinct({ itemId: items.id, name: items.name })
    .from(itemAvailabilitySubscribers)
    .innerJoin(items, eq(items.id, itemAvailabilitySubscribers.itemId))
    .where(and(eq(items.isAvailable, true), eq(items.isDeleted, false), sql`${items.moderationStatus} IS DISTINCT FROM 'removed'`));
  let told = 0;
  for (const row of waiting) told += await notifyAvailabilitySubscribersIfFree(row.itemId, row.name, { ...deps, now });
  return told;
}
