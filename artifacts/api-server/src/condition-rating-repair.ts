import { pool } from "@workspace/db";
import { conditionRatingForCondition, normalizeListingCondition } from "./listing-condition";

/**
 * Admin condition verification is retired: the owner's condition word is the only source of truth, and the stored number
 * (items.condition_rating) always follows it. An admin's approval used to overwrite that number with their own, so a "Good" item
 * could hold a 10. This puts the number back in line with the word for every item an admin had verified. Items with no recognisable
 * word are left as they are. It only changes rows where the two disagree, so it is safe to run on every start.
 */
export async function rederiveVerifiedConditionRatings(): Promise<number> {
  const { rows } = await pool.query<{ id: number; condition: string | null; condition_rating: number }>(
    `SELECT i.id, i.condition, i.condition_rating FROM items i
      WHERE i.is_condition_verified = true
         OR EXISTS (SELECT 1 FROM item_condition_verifications v WHERE v.item_id = i.id AND v.status = 'approved')`,
  );
  let changed = 0;
  for (const row of rows) {
    if (normalizeListingCondition(row.condition) === null) continue;
    const rating = conditionRatingForCondition(row.condition);
    if (rating === row.condition_rating) continue;
    await pool.query("UPDATE items SET condition_rating = $1 WHERE id = $2", [rating, row.id]);
    changed += 1;
  }
  if (changed > 0) console.log(`[condition] re-derived the stored condition number from the condition word for ${changed} previously verified item(s)`);
  return changed;
}
