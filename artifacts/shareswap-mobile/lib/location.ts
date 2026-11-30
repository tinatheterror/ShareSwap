// Location is a Canadian postal area: the first three characters of a postal code (V6B), looked up by the server in its own table.
// Nothing is read from the device or the network address, and the member confirms the area's name before saving.

export const NOT_IN_CANADA_MESSAGE = "ShareSwap is only available in Canada for now.";

export const RADIUS_CHOICES: { value: number; label: string }[] = [
  { value: 5, label: "Near me (5 km)" },
  { value: 25, label: "My city (25 km)" },
  { value: 50, label: "My region (50 km)" },
];

/** The steps "Search a wider area" takes, in kilometres. */
export const WIDER_RADII = [5, 10, 25, 50, 100, 200];

/** The next step up from `radius`, or null when it is already the widest. */
export function nextWiderRadius(radius: number): number | null {
  return WIDER_RADII.find((km) => km > radius) ?? null;
}

/** The first three characters count; a whole postal code is accepted too. Anything else is not worth asking the server about yet. */
export function postalLookupKey(input: string): string | null {
  const cleaned = input.toUpperCase().replace(/[\s-]+/g, "");
  return cleaned.length === 3 || cleaned.length === 6 ? cleaned : null;
}

// Letter, digit, letter. D, F, I, O, Q and U are never used in a postal code; W and Z never start one.
const FSA_PATTERN = /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]$/;

/**
 * What to tell someone whose postal code cannot be looked up yet (null when it can, or when there is nothing to say).
 * Three or more characters that do not start like a Canadian postal code (a ZIP code, a UK postcode) are "Canada only";
 * a Canadian-looking start with the wrong length just needs fixing.
 */
export function postalInputProblem(input: string): string | null {
  const cleaned = input.toUpperCase().replace(/[\s-]+/g, "");
  if (cleaned.length < 3 || postalLookupKey(input) !== null) return null;
  return FSA_PATTERN.test(cleaned.slice(0, 3)) ? "Enter the first three characters of your postal code, like V6B." : NOT_IN_CANADA_MESSAGE;
}

/** Distances run between postal areas, so they are shown as approximate: "~3 km". */
export function approxDistanceLabel(km: number | null | undefined): string | null {
  return typeof km === "number" && Number.isFinite(km) ? `~${Math.max(1, Math.round(km))} km` : null;
}

/** Everyone has to set a postal area once: a new member, and anyone whose saved location has no centre point yet. */
export function needsLocationSetup(user: { hasCompletedLocationSetup?: boolean; defaultLatitude?: string | null } | null | undefined): boolean {
  return !!user && (!user.hasCompletedLocationSetup || user.defaultLatitude == null);
}
