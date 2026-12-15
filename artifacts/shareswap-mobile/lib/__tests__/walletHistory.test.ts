import { formatWalletAmount, walletDebtNotice, walletRowDisplay, walletStatusLine } from "../walletHistory";

describe("wallet history", () => {
  it("signs amounts and names a currency only when it is not the wallet's", () => {
    expect(formatWalletAmount({ amount: "-20.00", currency: "cad" }, "cad")).toBe("-$20.00");
    expect(formatWalletAmount({ amount: "30.00", currency: "cad" }, "cad")).toBe("+$30.00");
    expect(formatWalletAmount({ amount: "50.00", currency: "usd" }, "cad")).toBe("+$50.00 USD");
    expect(formatWalletAmount({ amount: "2.5", currency: "CAD" }, "cad")).toBe("+$2.50");
  });

  it("only mentions debt when something is owed", () => {
    expect(walletDebtNotice("0.00")).toBeNull();
    expect(walletDebtNotice(0)).toBeNull();
    expect(walletDebtNotice("65.00")?.title).toBe("You owe $65.00 from a payment dispute");
    expect(walletDebtNotice("65.00")?.body).toMatch(/next earnings pay it off first/);
  });
});

describe("walletRowDisplay", () => {
  it("shows a cancelled row grey with no sign, a pending one amber, and the rest by direction", () => {
    expect(walletRowDisplay({ amount: "15.00", currency: "cad", state: "cancelled" }, "cad")).toEqual({ amountText: "$15.00", tone: "muted" });
    expect(walletRowDisplay({ amount: "20.00", currency: "cad", state: "pending" }, "cad")).toEqual({ amountText: "+$20.00", tone: "pending" });
    expect(walletRowDisplay({ amount: "30.00", currency: "cad", state: "completed" }, "cad")).toEqual({ amountText: "+$30.00", tone: "credit" });
    expect(walletRowDisplay({ amount: "-25.00", currency: "cad" }, "cad")).toEqual({ amountText: "-$25.00", tone: "debit" });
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
