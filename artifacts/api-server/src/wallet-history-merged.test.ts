import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import { db, pool, rentalPayouts, users, walletTransactions } from "@workspace/db";
import { connectRequirementsDue } from "./connect-status.js";
import { getWalletSummary, rowLabel, rowStatusText } from "./wallet-summary.js";

const unique = `wallet-merged-${Date.now()}`;
let userId: number;
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);

async function payout(status: string, net: string, minutesAgo: number, extra: Record<string, unknown> = {}) {
  const [row] = await db.insert(rentalPayouts).values({
    userId, requestId: null, amount: net, rentalAmount: net, platformFee: "0", processingFee: "0", netAmount: net, status, createdAt: at(minutesAgo), ...extra,
  } as any).returning({ id: rentalPayouts.id });
  return row.id;
}
async function ledger(kind: string, amountCents: number, minutesAgo: number, rentalPayoutId: number | null, key: string) {
  await db.insert(walletTransactions).values({ userId, kind, amountCents, currency: "cad", rentalPayoutId, idempotencyKey: `${unique}-${key}`, createdAt: at(minutesAgo) });
}

before(async () => {
  const [user] = await db.insert(users).values({ username: unique, password: "x", emailVerified: true, rentalBalance: "55.00", pendingRentalBalance: "20.00" }).returning({ id: users.id });
  userId = user.id;
  const earned = await payout("released", "50.00", 50);
  await ledger("rental_payout", 5000, 50, earned, "earn");
  const damage = await payout("released", "30.00", 40, { disputeStatus: "captured" });
  await ledger("rental_payout", 3000, 40, damage, "damage");
  const withdrawal = await payout("paid_out", "25.00", 30);
  await ledger("withdrawal", -2500, 30, withdrawal, "wd");
  await payout("cancelled", "15.00", 20); // never paid, no ledger row
  await payout("held", "20.00", 10); // still pending, no ledger row
  await payout("released", "7.00", 60); // from before the ledger existed: no ledger row, still listed
});

after(async () => {
  await db.delete(walletTransactions).where(eq(walletTransactions.userId, userId));
  await db.delete(rentalPayouts).where(eq(rentalPayouts.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
});

test("one history: each event once, with pending and cancelled earnings in date order", async () => {
  const { transactions } = await getWalletSummary(userId);
  assert.deepEqual(transactions.map((t) => [t.label, t.amount, t.state, t.statusText]), [
    ["Rental earnings", "20.00", "pending", "Pending handoff"],
    ["Rental cancelled", "15.00", "cancelled", null],
    ["Withdrawal", "-25.00", "completed", "Paid to bank"],
    ["Damage compensation", "30.00", "completed", "Added to balance"],
    ["Rental earnings", "50.00", "completed", "Added to balance"],
    ["Rental earnings", "7.00", "completed", "Added to balance"],
  ]);
  assert.equal(new Set(transactions.map((t) => t.id)).size, transactions.length);
});

test("pending and cancelled rows land on the page their date belongs to", async () => {
  const first = await getWalletSummary(userId, { limit: 2 });
  assert.deepEqual(first.transactions.map((t) => t.label), ["Rental earnings", "Rental cancelled", "Withdrawal", "Damage compensation"]);
  const second = await getWalletSummary(userId, { limit: 2, cursor: first.nextCursor });
  assert.deepEqual(second.transactions.map((t) => t.label), ["Rental earnings", "Rental earnings"]);
  assert.equal(second.nextCursor, null);
});

test("labels and status text", () => {
  assert.equal(rowLabel("rental_payout", { status: "released", disputeStatus: "captured" }), "Damage compensation");
  assert.equal(rowLabel("rental_payout", { status: "released", disputeStatus: null }), "Rental earnings");
  assert.equal(rowStatusText("rental_payout", null), "Added to balance");
  assert.equal(rowStatusText("withdrawal", { status: "pending_payout", disputeStatus: null }), "Payout processing");
  assert.equal(rowStatusText("chargeback", null), null);
});

test("Stripe requirements: only currently or past due items count", () => {
  assert.equal(connectRequirementsDue({ requirements: { currently_due: ["individual.dob.day"], past_due: [] } }), true);
  assert.equal(connectRequirementsDue({ requirements: { currently_due: [], past_due: ["external_account"] } }), true);
  assert.equal(connectRequirementsDue({ requirements: { currently_due: [], past_due: [], eventually_due: ["x"] } as any }), false);
  assert.equal(connectRequirementsDue({ requirements: null }), false);
  assert.equal(connectRequirementsDue({}), false);
});
