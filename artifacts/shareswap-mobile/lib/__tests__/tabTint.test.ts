import { BRAND_MINT, TAB_SELECTED_LIGHT, tabSelectedColor } from "../tabTint";

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("the selected tab's colour", () => {
  test("is our green, never the system blue", () => {
    expect(tabSelectedColor("light")).toBe(TAB_SELECTED_LIGHT);
    expect(tabSelectedColor("dark")).toBe(BRAND_MINT);
    expect(tabSelectedColor(null)).toBe(TAB_SELECTED_LIGHT);
    expect(BRAND_MINT).toBe("#0DCEA1");
  });
  test("is easy to read: at least 4.5:1 on a light bar, and on a dark bar", () => {
    expect(contrast(TAB_SELECTED_LIGHT, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(TAB_SELECTED_LIGHT, "#F3F4F6")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(BRAND_MINT, "#1C1C1E")).toBeGreaterThanOrEqual(4.5);
    // the plain brand mint is not readable on a light bar, which is why the light shade is darker
    expect(contrast(BRAND_MINT, "#FFFFFF")).toBeLessThan(3);
  });
});
