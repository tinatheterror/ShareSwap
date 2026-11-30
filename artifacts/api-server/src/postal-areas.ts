import { eq } from "drizzle-orm";
import { db, postalAreas, users } from "@workspace/db";

// Location is a Canadian postal area: the first three characters of a postal code (V6B). We look it up in our own table
// (postal_areas, seeded from GeoNames, CC-BY 4.0), so no outside geocoder or IP lookup is involved. A member's location and a
// listing's location are the centre of that area, which is approximate by design: distances shown to people say "~3 km".

export const NOT_IN_CANADA_MESSAGE = "ShareSwap is only available in Canada for now.";

export const MIN_RADIUS_KM = 1;
export const MAX_RADIUS_KM = 200;
export const DEFAULT_RADIUS_KM = 25;

export type PostalArea = { fsa: string; name: string; province: string; latitude: number; longitude: number };

// Letter, digit, letter. D, F, I, O, Q and U are never used in a postal code; W and Z never start one.
const FSA_PATTERN = /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]$/;
const LOCAL_DELIVERY_UNIT = /^\d[ABCEGHJ-NPRSTV-Z]\d$/;

/** "v6b", "V6B 1A1" and "V6B-1A1" all give "V6B". Anything that is not the first three, or a whole, Canadian postal code gives null. */
export function normalizeFsa(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const cleaned = input.toUpperCase().replace(/[\s-]+/g, "");
  if (cleaned.length !== 3 && cleaned.length !== 6) return null;
  const fsa = cleaned.slice(0, 3);
  if (!FSA_PATTERN.test(fsa)) return null;
  if (cleaned.length === 6 && !LOCAL_DELIVERY_UNIT.test(cleaned.slice(3))) return null;
  return fsa;
}

export async function findPostalArea(fsa: string): Promise<PostalArea | null> {
  const [row] = await db.select().from(postalAreas).where(eq(postalAreas.fsa, fsa)).limit(1);
  return row ? { fsa: row.fsa, name: row.name, province: row.province, latitude: Number(row.latitude), longitude: Number(row.longitude) } : null;
}

/** The area a member typed, or null when it is not a real Canadian one. */
export async function areaFromPostalInput(input: unknown): Promise<PostalArea | null> {
  const fsa = normalizeFsa(input);
  return fsa ? findPostalArea(fsa) : null;
}

/** A whole number of kilometres within the allowed range, or null. */
export function normalizeRadius(input: unknown): number | null {
  if (input === undefined || input === null || input === "") return DEFAULT_RADIUS_KM;
  const value = typeof input === "string" ? Number(input) : input;
  if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_RADIUS_KM || value > MAX_RADIUS_KM) return null;
  return value;
}

export type ItemLocation = { address: string | null; city: string | null; state: string | null; latitude: number | null; longitude: number | null };

/**
 * Where a listing is. The server decides, never the client's coordinates: a postal code the owner typed gives that area's
 * name and centre; with none, the listing sits at the owner's saved area. Returns null when the typed code is not a real
 * Canadian postal area (the caller answers NOT_IN_CANADA_MESSAGE).
 */
export async function resolveItemLocation(postalCode: unknown, ownerId: number): Promise<ItemLocation | null> {
  const typed = typeof postalCode === "string" ? postalCode.trim() : "";
  if (typed) {
    const area = await areaFromPostalInput(typed);
    if (!area) return null;
    return { address: area.fsa, city: area.name, state: area.province, latitude: area.latitude, longitude: area.longitude };
  }
  const [owner] = await db
    .select({ postalCode: users.defaultPostalCode, city: users.defaultCity, latitude: users.defaultLatitude, longitude: users.defaultLongitude })
    .from(users)
    .where(eq(users.id, ownerId))
    .limit(1);
  const area = owner?.postalCode ? await areaFromPostalInput(owner.postalCode) : null;
  return {
    address: area?.fsa ?? null,
    city: area?.name ?? owner?.city ?? null,
    state: area?.province ?? null,
    latitude: owner?.latitude != null ? Number(owner.latitude) : null,
    longitude: owner?.longitude != null ? Number(owner.longitude) : null,
  };
}
