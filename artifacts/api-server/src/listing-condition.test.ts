import assert from "node:assert/strict";
import { test } from "node:test";
import { conditionRatingForCondition, LISTING_CONDITIONS, normalizeListingCondition } from "./listing-condition.js";

test("a listing has four conditions, all words", () => {
  assert.deepEqual([...LISTING_CONDITIONS], ["New / Like New", "Good", "Fair", "Well Loved"]);
});

test("free-text conditions mean one of the four words; anything else means none", () => {
  for (const text of ["New / Like New", "new/like new", "New", "like new", "Brand New", "mint", "Excellent"]) assert.equal(normalizeListingCondition(text), "New / Like New", text);
  for (const text of ["Good", "very good"]) assert.equal(normalizeListingCondition(text), "Good", text);
  for (const text of ["Fair", "used", "okay"]) assert.equal(normalizeListingCondition(text), "Fair", text);
  for (const text of ["Well Loved", "poor", "worn", "heavily used"]) assert.equal(normalizeListingCondition(text), "Well Loved", text);
  for (const text of ["", null, undefined, "7/10", "9", "spotless"]) assert.equal(normalizeListingCondition(text), null, String(text));
});

test("the stored condition_rating column is filled from the word (a number is never asked for) and is Good when there is no word", () => {
  assert.deepEqual(LISTING_CONDITIONS.map(conditionRatingForCondition), [10, 7, 5, 3]);
  assert.equal(conditionRatingForCondition(undefined), 7);
  assert.equal(conditionRatingForCondition("nonsense"), 7);
  assert.equal(conditionRatingForCondition("fair"), 5);
});
