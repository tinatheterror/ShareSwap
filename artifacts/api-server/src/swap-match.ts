import { and, eq, ne } from "drizzle-orm";
import { db, items, notifications } from "@workspace/db";

// A swap listing can say what its owner would like in return ("What would you like to trade for?").
// When someone else lists an item, the owner is told only if THAT text describes the new item's name.
// Category, item type and description are never compared, and a listing with no wanted text never matches.

const FILLER = new Set(["a", "an", "the", "any", "some", "of", "for", "and", "or", "in", "with", "to", "size", "sz", "my", "your"]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w))
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
}

/** Does the new item's name fit the wanted text? Whole words only; short wishes need every word, long ones two thirds. */
export function wantedTextMatchesName(wanted: string | null | undefined, itemName: string | null | undefined): boolean {
  const wantedWords = [...new Set(words(wanted ?? ""))];
  if (wantedWords.length === 0) return false;
  const nameWords = new Set(words(itemName ?? ""));
  const found = wantedWords.filter((w) => nameWords.has(w)).length;
  const needed = wantedWords.length <= 3 ? wantedWords.length : Math.ceil((wantedWords.length * 2) / 3);
  return found >= needed;
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Tell the owners of swap listings that want something like this new item. Returns how many were told. */
export async function notifySwapMatches(newItem: { id: number; name: string; ownerId: number | null; isSwappable?: boolean | null }): Promise<number> {
  if (!newItem.isSwappable || newItem.ownerId == null) return 0;
  const candidates = await db
    .select({ id: items.id, ownerId: items.ownerId, name: items.name, swapDesiredItem: items.swapDesiredItem })
    .from(items)
    .where(and(eq(items.swapNotifyOnMatch, true), eq(items.isSwappable, true), eq(items.isAvailable, true), ne(items.ownerId, newItem.ownerId)));
  let sent = 0;
  for (const c of candidates) {
    const wanted = c.swapDesiredItem?.trim();
    if (!wanted || c.ownerId == null || c.ownerId === newItem.ownerId) continue;
    if (!wantedTextMatchesName(wanted, newItem.name)) continue;
    await db.insert(notifications).values({
      userId: c.ownerId,
      type: "swap_match",
      title: "Possible swap match",
      message: `"${short(newItem.name, 30)}" was just listed nearby. You're looking for "${short(wanted, 40)}" for your "${short(c.name ?? "item", 30)}".`,
      itemId: newItem.id,
      isRead: false,
    });
    sent++;
  }
  return sent;
}
