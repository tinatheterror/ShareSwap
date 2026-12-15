import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WalletHistoryView, formatWalletAmount, walletRowDisplay, walletStatusLine, type WalletPage } from "../wallet-history";

afterEach(cleanup);

const page = (over: Partial<WalletPage> = {}): WalletPage => ({
  currency: "cad",
  balance: { available: "42.50", pending: "0.00", debt: "0.00", total: "42.50" },
  nextCursor: null,
  transactions: [
    { id: 6, kind: "chargeback", label: "Chargeback", amount: "-15.00", currency: "cad", createdAt: "2026-11-05T12:00:00.000Z" },
    { id: 5, kind: "currency_conversion", label: "Currency conversion", amount: "2.50", currency: "cad", createdAt: "2026-11-04T12:00:00.000Z" },
    { id: 4, kind: "withdrawal", label: "Withdrawal", amount: "-20.00", currency: "cad", createdAt: "2026-11-03T12:00:00.000Z" },
    { id: 3, kind: "claim_award", label: "Claim award", amount: "30.00", currency: "cad", createdAt: "2026-11-02T12:00:00.000Z" },
    { id: 2, kind: "rental_payout", label: "Rental earnings", amount: "50.00", currency: "usd", createdAt: "2026-11-01T12:00:00.000Z" },
  ],
  ...over,
});

describe("WalletHistoryView", () => {
  it("labels each row as the server says and signs the amounts", () => {
    render(<WalletHistoryView pages={[page()]} hasMore={false} loadingMore={false} onLoadMore={() => {}} />);
    for (const label of ["Rental earnings", "Claim award", "Withdrawal", "Chargeback", "Currency conversion"]) expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByTestId("wallet-row-4").textContent).toContain("-$20.00");
    expect(screen.getByTestId("wallet-row-3").textContent).toContain("+$30.00");
  });

  it("marks an amount that is not in the wallet's currency", () => {
    render(<WalletHistoryView pages={[page()]} hasMore={false} loadingMore={false} onLoadMore={() => {}} />);
    expect(screen.getByTestId("wallet-row-2").textContent).toContain("+$50.00 USD");
    expect(formatWalletAmount({ amount: "-3.00", currency: "cad" }, "cad")).toBe("-$3.00");
  });

  it("shows what is owed only when something is, and offers more only when there is more", () => {
    const { rerender } = render(<WalletHistoryView pages={[page()]} hasMore={false} loadingMore={false} onLoadMore={() => {}} />);
    expect(screen.queryByTestId("wallet-debt")).toBeNull();
    expect(screen.queryByTestId("wallet-history-more")).toBeNull();
    const onLoadMore = vi.fn();
    rerender(<WalletHistoryView pages={[page({ balance: { available: "0.00", pending: "0.00", debt: "65.00", total: "0.00" }, nextCursor: 2 })]} hasMore loadingMore={false} onLoadMore={onLoadMore} />);
    expect(screen.getByTestId("wallet-debt").textContent).toContain("$65.00");
    fireEvent.click(screen.getByTestId("wallet-history-more"));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("says so when there is no history", () => {
    render(<WalletHistoryView pages={[page({ transactions: [] })]} hasMore={false} loadingMore={false} onLoadMore={() => {}} />);
    expect(screen.getByTestId("wallet-history-empty")).toBeTruthy();
  });

  it("is one list called History, with cancelled earnings grey and unsigned and a status line under credits", () => {
    const transactions: WalletPage["transactions"] = [
      { id: -9, kind: "rental_payout_cancelled", state: "cancelled", statusText: null, label: "Rental cancelled", amount: "15.00", currency: "cad", createdAt: "2026-11-06T12:00:00.000Z" },
      { id: 7, kind: "rental_payout", state: "completed", statusText: "Added to balance", label: "Damage compensation", amount: "30.00", currency: "cad", createdAt: "2026-11-05T12:00:00.000Z" },
    ];
    render(<WalletHistoryView pages={[page({ transactions })]} hasMore={false} loadingMore={false} onLoadMore={() => {}} />);
    expect(screen.getByText("History")).toBeTruthy();
    expect(screen.queryByText(/Wallet history|Transaction History/)).toBeNull();
    const cancelled = screen.getByTestId("wallet-row--9");
    expect(cancelled.textContent).toContain("Rental cancelled");
    expect(cancelled.textContent).toContain("$15.00");
    expect(cancelled.textContent).not.toContain("+");
    expect(screen.getByTestId("wallet-row-7").textContent).toContain("Added to balance");
    expect(screen.getByTestId("wallet-row-7").textContent).toContain("Damage compensation");
  });

  it("walletRowDisplay: cancelled is muted without a sign", () => {
    expect(walletRowDisplay({ amount: "15.00", currency: "cad", state: "cancelled" }, "cad")).toEqual({ amountText: "$15.00", tone: "muted" });
    expect(walletRowDisplay({ amount: "-4.00", currency: "cad" }, "cad")).toEqual({ amountText: "-$4.00", tone: "debit" });
  });
});

describe("walletStatusLine", () => {
  it("says Available [date] once the handoff has happened", () => {
    expect(walletStatusLine({ state: "pending", statusText: null, availableAt: "2026-12-18T12:00:00Z", notBefore: "2026-12-17T12:00:00Z" })).toBe("Available Dec 18");
  });
  it("before the handoff, says Available after handoff with no date, whatever the end of the hold", () => {
    expect(walletStatusLine({ state: "pending", statusText: null, availableAt: null, notBefore: "2026-12-17T12:00:00Z" })).toBe("Available after handoff");
    expect(walletStatusLine({ state: "pending", statusText: null, availableAt: null, notBefore: "2026-12-10T12:00:00Z" })).toBe("Available after handoff");
    expect(walletStatusLine({ state: "pending", statusText: null })).toBe("Available after handoff");
  });
  it("uses the server's status text for every other row", () => {
    expect(walletStatusLine({ state: "completed", statusText: "Added to balance" })).toBe("Added to balance");
    expect(walletStatusLine({ state: "cancelled", statusText: null })).toBeNull();
  });
});

describe("WalletHistoryView pending earnings", () => {
  it("shows Pending earnings with their Available date", () => {
    const transactions: WalletPage["transactions"] = [
      { id: -3, kind: "rental_payout_pending", state: "pending", statusText: null, availableAt: "2026-12-18T12:00:00Z", notBefore: "2026-12-17T12:00:00Z", label: "Rental earnings", amount: "95.00", currency: "cad", createdAt: "2026-12-14T12:00:00.000Z" },
    ];
    render(<WalletHistoryView pages={[page({ transactions })]} hasMore={false} loadingMore={false} onLoadMore={() => {}} />);
    expect(screen.getByTestId("wallet-row--3").textContent).toContain("Available Dec 18");
  });

  it("shows Available after handoff, with no date, for pending earnings before the handoff", () => {
    const transactions: WalletPage["transactions"] = [
      { id: -4, kind: "rental_payout_pending", state: "pending", statusText: null, availableAt: null, notBefore: "2026-12-17T12:00:00Z", label: "Rental earnings", amount: "95.00", currency: "cad", createdAt: "2026-12-14T12:00:00.000Z" },
    ];
    render(<WalletHistoryView pages={[page({ transactions })]} hasMore={false} loadingMore={false} onLoadMore={() => {}} />);
    const row = screen.getByTestId("wallet-row--4").textContent ?? "";
    expect(row).toContain("Available after handoff");
    expect(row).not.toMatch(/Available (Dec|at handoff|\w{3} \d)|not before/);
  });
});
