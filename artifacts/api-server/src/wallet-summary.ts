import { and, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { db, itemRequests, rentalPayouts, users, walletChargebacks, walletTransactions } from "@workspace/db";
import { earningsAvailableAt, earningsNotBefore } from "./rental-earnings-hold";
import { PLATFORM_CURRENCY } from "@workspace/db";
import type { WalletKind } from "./wallet-ledger";

/** What `GET /api/wallet` returns: the balance, what is pending, what is owed, and a page of the wallet history. */
export const WALLET_KIND_LABELS: Record<WalletKind, string> = {
  rental_payout: "Rental earnings",
  claim_award: "Claim award",
  withdrawal: "Withdrawal",
  withdrawal_reversal: "Withdrawal returned",
  chargeback: "Chargeback",
  chargeback_fee: "Chargeback fee",
  chargeback_reversal: "Chargeback returned",
  debt_payment: "Chargeback repayment",
  currency_conversion: "Currency conversion",
  rental_payout_freeze: "Earnings on hold",
  rental_payout_unfreeze: "Earnings released",
  adjustment: "Adjustment",
};

export const labelForKind = (kind: string) => WALLET_KIND_LABELS[kind as WalletKind] ?? "Wallet activity";

const cents = (value: string | number | null | undefined) => Math.round(Number(value ?? 0) * 100);
const dollars = (amountCents: number) => (amountCents / 100).toFixed(2);

export const WALLET_PAGE_DEFAULT = 20;
export const WALLET_PAGE_MAX = 100;

export function parsePageLimit(raw: unknown): number {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, WALLET_PAGE_MAX) : WALLET_PAGE_DEFAULT;
}

export function parseCursor(raw: unknown): number | null {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** How a row reads in the list: done, waiting on a handoff, or cancelled (never paid, shown grey with no sign). */
export type WalletRowState = "completed" | "pending" | "cancelled";

export interface PayoutFacts { status: string | null; disputeStatus: string | null }

/** The label for a history row. Damage compensation is a rental payout that came from a captured deposit. */
export function rowLabel(kind: string, payout: PayoutFacts | null): string {
  if (kind === "rental_payout" && payout?.disputeStatus === "captured") return "Damage compensation";
  return labelForKind(kind);
}

/** The small status line under the amount, or null when the label says it all. */
export function rowStatusText(kind: string, payout: PayoutFacts | null): string | null {
  if (kind === "rental_payout") return "Added to balance";
  if (kind === "withdrawal") {
    switch (payout?.status) {
      case "paid_out": return "Paid to bank";
      case "pending_payout": return "Payout processing";
      case "manual_review": return "Payout under review";
      default: return null;
    }
  }
  return null;
}

export interface WalletTransactionView {
  /** Ledger rows use the ledger id; the pending and cancelled earnings that have no ledger row use the negated payout id. */
  id: number;
  kind: string;
  state: WalletRowState;
  /** Pending earnings: when they become available (the later of handoff and the end of the hold), or null until the handoff happens. */
  availableAt?: string | null;
  /** Pending earnings: the earliest they can become available (the renter's charge plus the hold). */
  notBefore?: string | null;
  /** The small line under the amount ("Added to balance", "Paid to bank"), or null. */
  statusText: string | null;
  label: string;
  /** Signed, in dollars, e.g. "-20.00". */
  amount: string;
  currency: string;
  requestId: number | null;
  createdAt: string;
}

export interface WalletSummary {
  currency: string;
  balance: { available: string; pending: string; debt: string; total: string };
  transactions: WalletTransactionView[];
  /** Pass as `cursor` to get the next page; null when this was the last. */
  nextCursor: number | null;
}

export async function getWalletSummary(userId: number, options: { limit?: number; cursor?: number | null } = {}): Promise<WalletSummary> {
  const limit = options.limit ?? WALLET_PAGE_DEFAULT;
  const [user] = await db.select({ available: users.rentalBalance, pending: users.pendingRentalBalance }).from(users).where(eq(users.id, userId)).limit(1);
  const debts = await db.select().from(walletChargebacks).where(and(eq(walletChargebacks.userId, userId), inArray(walletChargebacks.status, ["open", "lost"])));
  const debtCents = debts.reduce((total, d) => total + Math.max(0, d.principalCents + d.feeCents - d.collectedCents), 0);
  const rows = await db.select({ tx: walletTransactions, payoutStatus: rentalPayouts.status, disputeStatus: rentalPayouts.disputeStatus })
    .from(walletTransactions)
    .leftJoin(rentalPayouts, eq(rentalPayouts.id, walletTransactions.rentalPayoutId))
    .where(options.cursor ? and(eq(walletTransactions.userId, userId), lt(walletTransactions.id, options.cursor)) : eq(walletTransactions.userId, userId))
    .orderBy(desc(walletTransactions.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  const nextCursor = rows.length > limit ? page[page.length - 1].tx.id : null;
  const availableCents = cents(user?.available);
  const pendingCents = cents(user?.pending);

  // Earnings that are still held (pending) or were cancelled never reach the ledger, and neither do payouts from before the
  // ledger existed (until the backfill runs), so those come from the payout rows. A payout with a ledger row is never listed twice.
  // They belong to the page whose date range they fall in: from this page's oldest row (open-ended on the last page)
  // up to the previous page's oldest row (open-ended on the first page).
  const lower = nextCursor !== null && page.length > 0 ? page[page.length - 1].tx.createdAt : null;
  let upper: Date | null = null;
  if (options.cursor) {
    const [boundary] = await db.select({ createdAt: walletTransactions.createdAt }).from(walletTransactions)
      .where(and(eq(walletTransactions.userId, userId), eq(walletTransactions.id, options.cursor))).limit(1);
    upper = boundary?.createdAt ?? null;
  }
  const unrecordedRows = await db.select({ p: rentalPayouts, handoffConfirmedAt: itemRequests.handoffConfirmedAt }).from(rentalPayouts)
    .leftJoin(itemRequests, eq(itemRequests.id, rentalPayouts.requestId)).where(and(
    eq(rentalPayouts.userId, userId),
    or(
      inArray(rentalPayouts.status, ["held", "cancelled"]),
      and(
        inArray(rentalPayouts.status, ["released", "paid_out", "pending_payout", "manual_review"]),
        sql`not exists (select 1 from wallet_transactions w where w.rental_payout_id = ${rentalPayouts.id})`,
      ),
    ),
    ...(lower ? [gte(rentalPayouts.createdAt, lower)] : []),
    ...(upper ? [lt(rentalPayouts.createdAt, upper)] : []),
  ));

  const ledgerRows: Array<WalletTransactionView & { sortAt: number }> = page.map(({ tx: row, payoutStatus, disputeStatus }) => {
    const facts = row.rentalPayoutId ? { status: payoutStatus, disputeStatus } : null;
    return {
      id: row.id, kind: row.kind, state: "completed", statusText: rowStatusText(row.kind, facts), label: rowLabel(row.kind, facts),
      amount: dollars(row.amountCents), currency: row.currency, requestId: row.requestId, createdAt: row.createdAt.toISOString(),
      sortAt: row.createdAt.getTime(),
    };
  });
  const extraRows: Array<WalletTransactionView & { sortAt: number }> = unrecordedRows.flatMap(({ p, handoffConfirmedAt }): Array<WalletTransactionView & { sortAt: number }> => {
    if (!p.createdAt) return [];
    const base = { currency: PLATFORM_CURRENCY.toLowerCase(), requestId: p.requestId, createdAt: p.createdAt.toISOString(), sortAt: p.createdAt.getTime() };
    if (p.status === "cancelled") {
      return [{ ...base, id: -p.id, kind: "rental_payout_cancelled", state: "cancelled" as const, statusText: null, label: "Rental cancelled", amount: dollars(cents(p.netAmount)) }];
    }
    if (p.status === "held") {
      return [{ ...base, id: -p.id, kind: "rental_payout_pending", state: "pending" as const, statusText: null, availableAt: earningsAvailableAt(p.createdAt, handoffConfirmedAt)?.toISOString() ?? null, notBefore: earningsNotBefore(p.createdAt).toISOString(), label: "Rental earnings", amount: dollars(cents(p.netAmount)) }];
    }
    const facts = { status: p.status, disputeStatus: p.disputeStatus };
    const kind = p.status === "released" ? "rental_payout" : "withdrawal"; // everything else listed here is a bank withdrawal
    const sign = kind === "withdrawal" ? -1 : 1;
    return [{ ...base, id: -p.id, kind, state: "completed" as const, statusText: rowStatusText(kind, facts), label: rowLabel(kind, facts), amount: dollars(sign * cents(p.netAmount)) }];
  });
  // Ledger rows keep their id order (the cursor is an id); each extra row goes in front of the first ledger row that is older.
  const merged = [...ledgerRows];
  for (const extra of extraRows.sort((a, b) => b.sortAt - a.sortAt)) {
    const at = merged.findIndex((row) => row.id > 0 && row.sortAt < extra.sortAt);
    merged.splice(at === -1 ? merged.length : at, 0, extra);
  }
  return {
    currency: PLATFORM_CURRENCY,
    balance: { available: dollars(availableCents), pending: dollars(pendingCents), debt: dollars(debtCents), total: dollars(availableCents + pendingCents) },
    transactions: merged.map(({ sortAt: _sortAt, ...row }) => row),
    nextCursor,
  };
}
