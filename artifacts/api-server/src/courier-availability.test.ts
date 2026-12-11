import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COURIER_AVAILABLE, courierBlocked, COURIER_COMING_SOON_MESSAGE } from "./courier-availability.js";

test("courier delivery is switched off for launch", () => {
  assert.equal(COURIER_AVAILABLE, false);
});

test("a courier request is answered 'coming soon' while it is off, and goes ahead when it is on", () => {
  assert.deepEqual(courierBlocked(), { status: 503, body: { error: COURIER_COMING_SOON_MESSAGE } });
  assert.equal(courierBlocked(true), null);
});

test("every courier route refuses, the status says it is not configured, and delivery arrangements refuse a courier method", () => {
  const src = readFileSync(fileURLToPath(new URL("./routes/routes.ts", import.meta.url)), "utf8");
  for (const route of ["/api/uber/quote", "/api/uber/create-delivery", "/api/uber/handoff-quote", "/api/uber/book-handoff-delivery"]) {
    const start = src.indexOf(`app.post("${route}"`);
    assert.ok(start > 0, route);
    assert.match(src.slice(start, start + 400), /courierBlocked\(\)/, `${route} must answer coming soon`);
  }
  assert.match(src, /configured: COURIER_AVAILABLE && uberDirect\.isConfigured\(\)/);
  const arr = src.indexOf('app.post("/api/delivery-arrangements"');
  assert.match(src.slice(arr, arr + 2000), /deliveryMethod !== "in_person"[\s\S]{0,200}courierBlocked\(\)/);
});
