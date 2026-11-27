/**
 * The condition of a listed item is a word the owner picks: New / Like New, Good, Fair or Well Loved. No number is asked for, sent by
 * the apps or shown. The items table still has a numeric condition_rating column (the recommendation engine compares items with it),
 * so the server fills it from the word, here, and nowhere else.
 */
export const LISTING_CONDITIONS = ["New / Like New", "Good", "Fair", "Well Loved"] as const;
export type ListingCondition = (typeof LISTING_CONDITIONS)[number];

/** The listing condition a free-text condition means, or null. "Excellent", "new" and the old two-word spellings are New / Like New. */
export function normalizeListingCondition(value: unknown): ListingCondition | null {
  const text = String(value ?? "").trim().toLowerCase();
  if (["new / like new", "new/like new", "new", "like new", "brand new", "mint", "excellent"].includes(text)) return "New / Like New";
  if (["good", "very good", "great"].includes(text)) return "Good";
  if (["fair", "used", "okay", "ok"].includes(text)) return "Fair";
  if (["well loved", "heavily used", "poor", "worn"].includes(text)) return "Well Loved";
  return null;
}

const INTERNAL_RATING: Record<ListingCondition, number> = { "New / Like New": 10, Good: 7, Fair: 5, "Well Loved": 3 };

/** The value of the items.condition_rating column for a condition word (Good when it is not one of the four). */
export function conditionRatingForCondition(value: unknown): number {
  return INTERNAL_RATING[normalizeListingCondition(value) ?? "Good"];
}
