/** The card a charged deposit goes on, as the confirm sheet shows it: "Visa •••• 0341". */
const BRAND_NAMES: Record<string, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  discover: "Discover",
  diners: "Diners Club",
  jcb: "JCB",
  unionpay: "UnionPay",
};

export function cardLabel(brand: string | null | undefined, last4: string | null | undefined): string | null {
  if (!last4) return null;
  const key = (brand ?? "").trim().toLowerCase();
  const name = BRAND_NAMES[key] ?? (key ? key.charAt(0).toUpperCase() + key.slice(1) : "Card");
  return `${name} •••• ${last4}`;
}

/**
 * "Change" on the card row sends the person to their saved card; the sheet they were on opens again when they come back. The request and which
 * sheet it was are kept in the tab's session storage (the card form can leave the site and return, which reloads the page).
 */
const REOPEN_KEY = "reopen-deposit-sheet";
export type ReopenDepositSheet = { requestId: number; sheet: "borrow" | "rental" };

export function rememberDepositSheet(value: ReopenDepositSheet) {
  try { sessionStorage.setItem(REOPEN_KEY, JSON.stringify(value)); } catch { /* storage unavailable: the person reopens the sheet from the chat */ }
}
export function peekDepositSheet(): ReopenDepositSheet | null {
  try {
    const raw = sessionStorage.getItem(REOPEN_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v.requestId === "number" && (v.sheet === "borrow" || v.sheet === "rental") ? v : null;
  } catch { return null; }
}
export function forgetDepositSheet() {
  try { sessionStorage.removeItem(REOPEN_KEY); } catch { /* nothing to forget */ }
}
