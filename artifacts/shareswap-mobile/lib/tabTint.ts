/**
 * The colour of the selected tab (icon and label). The brand mint (#0DCEA1) is too light to read as text on a light bar (2:1), so on a
 * light bar the selected tab uses a darker shade of the same green (5.4:1 on white, 4.9:1 on the app's grey); on a dark bar the brand
 * mint itself reads well (8:1 and up).
 */
export const BRAND_MINT = "#0DCEA1";
export const TAB_SELECTED_LIGHT = "#08785E";

export const tabSelectedColor = (scheme: "light" | "dark" | null | undefined): string => (scheme === "dark" ? BRAND_MINT : TAB_SELECTED_LIGHT);
