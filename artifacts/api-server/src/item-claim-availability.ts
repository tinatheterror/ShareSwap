import { and, eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, securityClaims } from "@workspace/db";
import { publiclyVisibleItem } from "./content-visibility";
import { requestBlockingAccept } from "./item-active-requests";
import { notPassedOnItemSql } from "./passed-on-items";
import { ACTIVE_CLAIM_STATUSES } from "./security-claims-service";

// A returned loan with an open claim keeps its item unavailable until the claim is resolved. Three moments matter:
//   - the return completes: the item becomes available again, unless a claim on that request is open (setItemAvailableUnlessClaimOpen);
//   - a claim is opened on a loan that already came back: the item goes unavailable (holdItemForOpenClaim);
//   - the claim is resolved (settled, or rejected): the item becomes available again, unless something else still holds it, it was
//     swapped or given away, deleted, removed by moderators or its owner's account is not active (releaseItemAfterClaimClosed).

// A transaction or the pool; loosely typed because transactions opened with a narrower schema do not unify with `typeof db`.
type Executor = typeof db | { select: any; update: any; execute: any };

const RETURNED_STATUSES = ["RETURNED", "COMPLETED", "COMPLETED_EARLY"];

export async function openClaimOnRequest(exec: Executor, requestId: number): Promise<boolean> {
  const [claim] = await exec
    .select({ id: securityClaims.id })
    .from(securityClaims)
    .where(and(eq(securityClaims.requestId, requestId), inArray(securityClaims.status, [...ACTIVE_CLAIM_STATUSES])))
    .limit(1);
  return !!claim;
}

/** The return is complete: make the item available, but not while a claim on this request is still open. Returns whether it did. */
export async function setItemAvailableUnlessClaimOpen(exec: Executor, itemId: number, requestId: number, extra: { updatedAt?: Date } = {}): Promise<boolean> {
  if (await openClaimOnRequest(exec, requestId)) return false;
  await exec.update(items).set({ isAvailable: true, ...extra }).where(eq(items.id, itemId));
  return true;
}

/** A claim was opened on this request: if the loan has already come back, the item is unavailable until the claim is resolved. */
export async function holdItemForOpenClaim(exec: Executor, requestId: number): Promise<void> {
  const [request] = await exec
    .select({ itemId: itemRequests.itemId, status: itemRequests.status, requestType: itemRequests.requestType })
    .from(itemRequests)
    .where(eq(itemRequests.id, requestId))
    .limit(1);
  if (!request || request.itemId === null) return;
  if (!RETURNED_STATUSES.includes(request.status) || (request.requestType !== "BORROW" && request.requestType !== "RENT")) return;
  await exec.update(items).set({ isAvailable: false, updatedAt: new Date() }).where(eq(items.id, request.itemId));
}

/** A claim on this request is resolved: the item becomes available again when nothing else holds it and it is still a listing. */
export async function releaseItemAfterClaimClosed(exec: Executor, requestId: number): Promise<boolean> {
  const [request] = await exec
    .select({ itemId: itemRequests.itemId, status: itemRequests.status, requestType: itemRequests.requestType })
    .from(itemRequests)
    .where(eq(itemRequests.id, requestId))
    .limit(1);
  if (!request || request.itemId === null) return false;
  // Only a loan that has come back is released here; a loan still out, or in a dispute, is released by its own return.
  if (!RETURNED_STATUSES.includes(request.status) || (request.requestType !== "BORROW" && request.requestType !== "RENT")) return false;
  if (await openClaimOnRequest(exec, requestId)) return false;
  if ((await requestBlockingAccept(request.itemId, requestId, exec)) !== null) return false;
  const [eligible] = await exec
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.id, request.itemId), eq(items.isDeleted, false), publiclyVisibleItem(), notPassedOnItemSql))
    .limit(1);
  if (!eligible) return false;
  await exec.update(items).set({ isAvailable: true, updatedAt: new Date() }).where(eq(items.id, request.itemId));
  return true;
}
