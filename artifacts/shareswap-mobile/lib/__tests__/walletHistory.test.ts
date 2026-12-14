import { formatWalletAmount, walletDebtNotice, walletRowDisplay } from "../walletHistory";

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
