import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db, itemRequests, items, securityClaims } from "@workspace/db";
import { ACTIVE_CLAIM_STATUSES } from "./security-claims-service";

/**
 * The request statuses that mean an item is spoken for or out with someone: a pending ask, an accepted or paid one, a handoff, a loan in
 * progress, a return being confirmed or overdue, or anything stuck in a dispute. While any of them exists the owner cannot delete
 * the item. (Editing is locked by a narrower rule, below: from the moment a request is accepted.)
 */
export const ACTIVE_ITEM_REQUEST_STATUSES = [
  "PENDING", "ACCEPTED", "DEPOSIT_CONFIRMED",
  "AWAITING_HANDOFF_CONFIRM", "HANDOFF_CONFIRMED", "IN_PROGRESS",
  "RETURN_REQUESTED", "RETURN_DUE", "OVERDUE_GRACE", "OVERDUE", "SERIOUSLY_OVERDUE",
  "HANDOFF_DISPUTED", "HANDOFF_FLAGGED", "DISPUTED",
] as const;

/** Statuses from an accepted request until its return (or handoff) is over: the item cannot be edited in any of them. */
export const EDIT_LOCKING_REQUEST_STATUSES: readonly string[] = ACTIVE_ITEM_REQUEST_STATUSES.filter((status) => status !== "PENDING");
/** A request that has only been asked for: it does not lock an edit, but an edit to what it was made against declines it. */
export const PENDING_REQUEST_STATUS = "PENDING";
/** Statuses of a request whose return or handoff is complete. */
const FINISHED_REQUEST_STATUSES = ["RETURNED", "COMPLETED", "COMPLETED_EARLY"];

export const ITEM_LOCKED_ACTIVE_REQUEST_CODE = "ITEM_LOCKED_ACTIVE_REQUEST";
export const ITEM_LOCKED_ACTIVE_REQUEST_MESSAGE = "This item can't be edited while it has an active request.";
export const PENDING_REQUESTS_DECLINE_CODE = "PENDING_REQUESTS_WILL_BE_DECLINED";
export const VALUATION_CHANGED_CODE = "VALUATION_CHANGED";
/** What each requester of a pending request is told when the owner changed what it was made against. */
export const OWNER_EDIT_DECLINE_MESSAGE = "The owner updated this item. Please request again if you're still interested.";
export const pendingDeclineWarning = (count: number) => `Saving these changes will decline ${count} pending request${count === 1 ? "" : "s"}.`;

export interface ItemEditState {
  /** True when the item cannot be edited at all. */
  locked: boolean;
  /** How many requests are only pending (an edit to what they were made against declines them). */
  pendingCount: number;
}

/**
 * The edit state of each of these items, decided by the requests' own types:
 *   - BORROW and RENT: locked from acceptance through every live status until the return is complete (owner- or auto-confirmed) AND every
 *     claim on that request is resolved.
 *   - SWAP and GIFT: locked from acceptance; once the handoff is complete the item is swapped or given away and stays locked for good.
 *   - A pending request does not lock.
 */
export async function itemEditStates(itemIds: number[]): Promise<Map<number, ItemEditState>> {
  const states = new Map<number, ItemEditState>(itemIds.map((id) => [id, { locked: false, pendingCount: 0 }]));
  if (itemIds.length === 0) return states;
  const requests = await db
    .select({ id: itemRequests.id, itemId: itemRequests.itemId, status: itemRequests.status, requestType: itemRequests.requestType })
    .from(itemRequests)
    .where(inArray(itemRequests.itemId, itemIds));
  const finishedLoans = requests.filter((r) => FINISHED_REQUEST_STATUSES.includes(r.status) && (r.requestType === "BORROW" || r.requestType === "RENT"));
  const openClaimRequests = new Set<number>();
  if (finishedLoans.length > 0) {
    const claims = await db
      .select({ requestId: securityClaims.requestId })
      .from(securityClaims)
      .where(and(inArray(securityClaims.requestId, finishedLoans.map((r) => r.id)), inArray(securityClaims.status, [...ACTIVE_CLAIM_STATUSES])));
    for (const claim of claims) openClaimRequests.add(claim.requestId);
  }
  for (const r of requests) {
    const state = r.itemId === null ? undefined : states.get(r.itemId);
    if (!state) continue;
    if (r.status === PENDING_REQUEST_STATUS) state.pendingCount += 1;
    else if (EDIT_LOCKING_REQUEST_STATUSES.includes(r.status)) state.locked = true;
    else if (FINISHED_REQUEST_STATUSES.includes(r.status)) {
      if (r.requestType === "SWAP" || r.requestType === "GIFT") state.locked = true;
      else if (openClaimRequests.has(r.id)) state.locked = true;
    }
  }
  return states;
}

export async function itemEditState(itemId: number): Promise<ItemEditState> {
  return (await itemEditStates([itemId])).get(itemId) ?? { locked: false, pendingCount: 0 };
}

/** The status of one live request (pending included) on the item, or null when there is none: what deleting looks at. */
export async function activeRequestStatus(itemId: number): Promise<string | null> {
  const [row] = await db
    .select({ status: itemRequests.status })
    .from(itemRequests)
    .where(and(eq(itemRequests.itemId, itemId), inArray(itemRequests.status, [...ACTIVE_ITEM_REQUEST_STATUSES])))
    .limit(1);
  return row?.status ?? null;
}

export async function itemHasActiveRequest(itemId: number): Promise<boolean> {
  return (await activeRequestStatus(itemId)) !== null;
}

interface TriggerInput {
  originalValue?: unknown; condition?: unknown; description?: unknown; dollarsPrice?: unknown; securityDeposit?: unknown;
  photosChanged: boolean;
  isLendable: boolean; isRentable: boolean; isSwappable: boolean; isGift: boolean;
}
interface TriggerStored {
  originalValue: string | null; condition: string | null; description: string | null; dollarsPrice: unknown; securityDeposit: unknown;
  isLendable: boolean | null; isRentable: boolean | null; isSwappable: boolean | null; isGift: boolean | null;
}

const present = (value: unknown) => value !== undefined && value !== null && String(value).trim() !== "";
const sameNumber = (a: unknown, b: unknown) => Number(a ?? 0) === Number(b ?? 0);

/**
 * The changes that decline a pending request: price range, rate, deposit, condition, photos, description and listing types. A value the
 * form simply sends back unchanged is not a change, and a field the body leaves out is not either. Name and category are not in the list.
 */
export function pendingRequestTriggers(next: TriggerInput, stored: TriggerStored): string[] {
  const changed: string[] = [];
  if (present(next.originalValue) && String(next.originalValue) !== (stored.originalValue ?? "")) changed.push("originalValue");
  if (present(next.condition) && String(next.condition) !== (stored.condition ?? "")) changed.push("condition");
  if (present(next.description) && String(next.description) !== (stored.description ?? "")) changed.push("description");
  if (next.photosChanged) changed.push("photos");
  for (const flag of ["isLendable", "isRentable", "isSwappable", "isGift"] as const) {
    if (next[flag] !== Boolean(stored[flag])) changed.push(flag);
  }
  if (present(next.dollarsPrice) && !sameNumber(next.dollarsPrice, stored.dollarsPrice)) changed.push("dollarsPrice");
  if (present(next.securityDeposit) && !sameNumber(next.securityDeposit, stored.securityDeposit)) changed.push("securityDeposit");
  return changed;
}


// ── One accepted request per item ────────────────────────────────────────────────────────────────────────────────────────────────
// A request for an item can still be made while another is accepted, and nothing about availability changes at acceptance. But the owner
// cannot ACCEPT another one while one is accepted, from its acceptance through its return and any open claim on it.

export const ITEM_HAS_ACCEPTED_REQUEST_CODE = "ITEM_HAS_ACCEPTED_REQUEST";
export const ITEM_HAS_ACCEPTED_REQUEST_MESSAGE = "You already have an accepted request for this item.";
/** What the other person is told when they are the one accepting (a counter-proposal): they are not "you" in the owner's sentence. */
export const ITEM_HAS_ACCEPTED_REQUEST_OTHER_MESSAGE = "This item already has an accepted request. Please try again once it has ended.";

// A transaction or the pool; loosely typed because transactions opened with a narrower schema do not unify with `typeof db`.
type Executor = typeof db | { select: any; update: any; execute: any };

export class ItemHasAcceptedRequestError extends Error {
  constructor(public readonly blockingRequestId: number) {
    super(ITEM_HAS_ACCEPTED_REQUEST_CODE);
  }
}

/**
 * The id of a request that stops another one on this item being accepted, or null: any other request accepted-through-live (every
 * status that locks editing), or a finished loan (BORROW or RENT, returned) that still has a claim open on it.
 */
export async function requestBlockingAccept(itemId: number, exceptRequestId: number | null, exec: Executor = db): Promise<number | null> {
  const rows = await exec
    .select({ id: itemRequests.id, status: itemRequests.status, requestType: itemRequests.requestType })
    .from(itemRequests)
    .where(and(
      eq(itemRequests.itemId, itemId),
      exceptRequestId === null ? sql`true` : ne(itemRequests.id, exceptRequestId),
      inArray(itemRequests.status, [...EDIT_LOCKING_REQUEST_STATUSES, ...FINISHED_REQUEST_STATUSES]),
    ));
  const live = rows.find((r: { id: number; status: string }) => EDIT_LOCKING_REQUEST_STATUSES.includes(r.status));
  if (live) return live.id;
  const loans = rows.filter((r: { requestType: string }) => r.requestType === "BORROW" || r.requestType === "RENT");
  if (loans.length === 0) return null;
  const [claim] = await exec
    .select({ requestId: securityClaims.requestId })
    .from(securityClaims)
    .where(and(inArray(securityClaims.requestId, loans.map((r: { id: number }) => r.id)), inArray(securityClaims.status, [...ACTIVE_CLAIM_STATUSES])))
    .limit(1);
  return claim?.requestId ?? null;
}

/**
 * Inside the accepting transaction: lock the item's row (two accepts for one item take turns), then check again, so that two owners'
 * taps racing cannot both succeed. Throws ItemHasAcceptedRequestError, which rolls the whole accept back.
 */
export async function assertNoOtherAcceptedRequest(tx: Executor, itemId: number, requestId: number): Promise<void> {
  await tx.execute(sql`SELECT 1 FROM ${items} WHERE ${items.id} = ${itemId} FOR UPDATE`);
  const blocking = await requestBlockingAccept(itemId, requestId, tx);
  if (blocking !== null) throw new ItemHasAcceptedRequestError(blocking);
}

/** Of these items, the ones where accepting another request is refused right now (what the Accept button is disabled by). */
export async function itemIdsBlockingAccept(itemIds: number[]): Promise<Set<number>> {
  const blocked = new Set<number>();
  if (itemIds.length === 0) return blocked;
  const ids = [...new Set(itemIds)];
  const rows = await db
    .select({ id: itemRequests.id, itemId: itemRequests.itemId, status: itemRequests.status, requestType: itemRequests.requestType })
    .from(itemRequests)
    .where(and(inArray(itemRequests.itemId, ids), inArray(itemRequests.status, [...EDIT_LOCKING_REQUEST_STATUSES, ...FINISHED_REQUEST_STATUSES])));
  const loans: typeof rows = [];
  for (const r of rows) {
    if (r.itemId === null) continue;
    if (EDIT_LOCKING_REQUEST_STATUSES.includes(r.status)) blocked.add(r.itemId);
    else if (r.requestType === "BORROW" || r.requestType === "RENT") loans.push(r);
  }
  const remaining = loans.filter((r) => r.itemId !== null && !blocked.has(r.itemId));
  if (remaining.length > 0) {
    const claims = await db
      .select({ requestId: securityClaims.requestId })
      .from(securityClaims)
      .where(and(inArray(securityClaims.requestId, remaining.map((r) => r.id)), inArray(securityClaims.status, [...ACTIVE_CLAIM_STATUSES])));
    const open = new Set(claims.map((c) => c.requestId));
    for (const r of remaining) if (open.has(r.id) && r.itemId !== null) blocked.add(r.itemId);
  }
  return blocked;
}
