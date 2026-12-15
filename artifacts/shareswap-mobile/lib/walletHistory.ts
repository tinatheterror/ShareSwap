/** Wallet history as `GET /api/wallet` returns it (the server writes the labels). */
export interface WalletTransactionRow {
  id: number;
  kind: string;
  /** completed (default), pending handoff, or cancelled (never paid: grey, no sign). */
  state?: "completed" | "pending" | "cancelled";
  /** Pending earnings: the later of handoff and the end of the 3-day hold, or null until the handoff happens. */
  availableAt?: string | null;
  /** Pending earnings: the earliest they can become available (the renter's charge plus 3 days). */
  notBefore?: string | null;
  /** The small line under the amount, e.g. "Added to balance"; null or absent when the label says it all. */
  statusText?: string | null;
  /** Rental earnings, Claim award, Withdrawal, Chargeback, Currency conversion, ... */
  label: string;
  /** Signed dollars, e.g. "-20.00". */
  amount: string;
  currency: string;
  createdAt: string;
}

export interface WalletPage {
  currency: string;
  balance: { available: string; pending: string; debt: string; total: string };
  transactions: WalletTransactionRow[];
  nextCursor: number | null;
}

/** "+$30.00" / "-$20.00", with the currency when it is not the wallet's own (an old USD credit). */
export function formatWalletAmount(row: Pick<WalletTransactionRow, "amount" | "currency">, walletCurrency: string): string {
  const value = Number(row.amount);
  const sign = value < 0 ? "-" : "+";
  const suffix = row.currency.toLowerCase() === walletCurrency.toLowerCase() ? "" : ` ${row.currency.toUpperCase()}`;
  return `${sign}$${Math.abs(value).toFixed(2)}${suffix}`;
}

export type WalletTone = "credit" | "debit" | "pending" | "muted";

/** The amount as shown and its colour: a cancelled row is grey with no sign, a pending one amber. */
export function walletRowDisplay(row: Pick<WalletTransactionRow, "amount" | "currency" | "state">, walletCurrency: string): { amountText: string; tone: WalletTone } {
  if (row.state === "cancelled") return { amountText: formatWalletAmount(row, walletCurrency).slice(1), tone: "muted" };
  if (row.state === "pending") return { amountText: formatWalletAmount(row, walletCurrency), tone: "pending" };
  return { amountText: formatWalletAmount(row, walletCurrency), tone: Number(row.amount) < 0 ? "debit" : "credit" };
}

/** "Dec 18" */
export function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/**
 * The small line under a history row's amount. Pending earnings say when they become available: the later of handoff and
 * 3 days after the renter paid ("Available Dec 18" once the handoff has happened, otherwise at handoff and not before then).
 */
export function walletStatusLine(
  row: Pick<WalletTransactionRow, "state" | "statusText" | "availableAt" | "notBefore">,
  now: Date = new Date(),
): string | null {
  if (row.state === "pending") {
    if (row.availableAt) return `Available ${shortDate(row.availableAt)}`;
    if (row.notBefore && new Date(row.notBefore).getTime() > now.getTime()) return `Available at handoff, not before ${shortDate(row.notBefore)}`;
    return "Available at handoff";
  }
  return row.statusText ?? null;
}

/** The debt line, or null when nothing is owed. */
export function walletDebtNotice(debt: string | number): { title: string; body: string } | null {
  const owed = Number(debt);
  if (!(owed > 0)) return null;
  return {
    title: `You owe $${owed.toFixed(2)} from a payment dispute`,
    body: "Your next earnings pay it off first. Only what is left after that goes to your balance.",
  };
}
