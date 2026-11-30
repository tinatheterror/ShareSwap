import { NOT_IN_CANADA_MESSAGE, WIDER_RADII, approxDistanceLabel, needsLocationSetup, nextWiderRadius, postalInputProblem, postalLookupKey } from "../location";

test("a lookup waits for three characters or a whole postal code", () => {
  expect(postalLookupKey("v6b")).toBe("V6B");
  expect(postalLookupKey(" V6B 1A1 ")).toBe("V6B1A1");
  expect(postalLookupKey("V6B-1A1")).toBe("V6B1A1");
  for (const early of ["", "V", "V6", "V6B1", "V6B1A", "V6B1A1X"]) expect(postalLookupKey(early)).toBeNull();
});

test("Search a wider area steps up through the radii and stops at the widest", () => {
  expect(nextWiderRadius(5)).toBe(10);
  expect(nextWiderRadius(8)).toBe(10);
  expect(nextWiderRadius(25)).toBe(50);
  expect(nextWiderRadius(100)).toBe(200);
  expect(nextWiderRadius(WIDER_RADII[WIDER_RADII.length - 1])).toBeNull();
});

test("distances between postal areas are shown as approximate", () => {
  expect(approxDistanceLabel(3.2)).toBe("~3 km");
  expect(approxDistanceLabel(0.2)).toBe("~1 km");
  expect(approxDistanceLabel(undefined)).toBeNull();
  expect(approxDistanceLabel(Number.NaN)).toBeNull();
});

test("a member needs setup until they have a postal area with a centre point", () => {
  expect(needsLocationSetup(null)).toBe(false);
  expect(needsLocationSetup({ hasCompletedLocationSetup: false })).toBe(true);
  expect(needsLocationSetup({ hasCompletedLocationSetup: true, defaultLatitude: null })).toBe(true);
  expect(needsLocationSetup({ hasCompletedLocationSetup: true })).toBe(true);
  expect(needsLocationSetup({ hasCompletedLocationSetup: true, defaultLatitude: "49.2788" })).toBe(false);
});

test("an input that cannot be a Canadian postal code says Canada only, and a Canadian start with the wrong length asks for three characters", () => {
  expect(postalInputProblem("")).toBeNull();
  expect(postalInputProblem("V6")).toBeNull();
  expect(postalInputProblem("V6B")).toBeNull();
  expect(postalInputProblem("V6B 1A1")).toBeNull();
  expect(postalInputProblem("90210")).toBe(NOT_IN_CANADA_MESSAGE);
  expect(postalInputProblem("SW1A 1AA")).toBe(NOT_IN_CANADA_MESSAGE);
  expect(postalInputProblem("D6B1")).toBe(NOT_IN_CANADA_MESSAGE);
  expect(postalInputProblem("V6B1")).toBe("Enter the first three characters of your postal code, like V6B.");
});
