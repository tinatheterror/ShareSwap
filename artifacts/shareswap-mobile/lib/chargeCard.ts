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
