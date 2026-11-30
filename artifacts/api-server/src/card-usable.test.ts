import assert from "node:assert/strict";
import { test } from "node:test";
import { cardExpiresAt, cardIsExpired, cardIsUsable } from "./card-usable.js";

const at = (iso: string) => new Date(iso);

test("a card works through the last day of its expiry month and not after", () => {
  const card = { stripePaymentMethodId: "pm_1", expMonth: 6, expYear: 2026 };
  assert.equal(cardIsUsable(card, at("2026-06-30T23:59:59Z")), true);
  assert.equal(cardIsUsable(card, at("2026-07-01T00:00:00Z")), false);
  assert.equal(cardIsExpired(card, at("2026-07-01T00:00:00Z")), true);
  assert.equal(cardIsExpired(card, at("2026-06-15T00:00:00Z")), false);
  assert.equal(cardExpiresAt(12, 2026)?.toISOString(), "2027-01-01T00:00:00.000Z", "December rolls into January of the next year");
});

test("no card is not usable and not expired; a card with no expiry stored counts as usable", () => {
  assert.equal(cardIsUsable({ stripePaymentMethodId: null, expMonth: 1, expYear: 2030 }), false);
  assert.equal(cardIsExpired({ stripePaymentMethodId: null, expMonth: 1, expYear: 2020 }), false);
  assert.equal(cardIsUsable({ stripePaymentMethodId: "pm_1", expMonth: null, expYear: null }), true);
  assert.equal(cardIsUsable({ stripePaymentMethodId: "pm_1", expMonth: 0, expYear: 0 }), true);
  assert.equal(cardIsExpired({ stripePaymentMethodId: "pm_1", expMonth: 13, expYear: 2020 }), false, "nonsense is not treated as expired");
});
