import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

// Execute the registered nearby route with an in-memory query adapter. No test
// accounts or changes to the development database are needed for this filter.
const source = readFileSync(new URL("./routes/routes.ts", import.meta.url), "utf8");
const start = source.indexOf('  app.get("/api/items/nearby",');
const end = source.indexOf('  app.get("/api/items",', start);
assert.ok(start >= 0 && end > start);
const route = transformSync(source.slice(start, end), { loader: "ts" }).code;

const fixtures = [
  { id: 1, name: "ice plant", isGift: false, isLendable: true, isRentable: false, isSwappable: false },
  { id: 2, name: "Gift vase", isGift: true, isLendable: false, isRentable: false, isSwappable: false },
  { id: 3, name: "Multi-option gift", isGift: true, isLendable: true, isRentable: true, isSwappable: true },
].map((item) => ({ ...item, isAvailable: true, isDeleted: false, latitude: 49.28, longitude: -123.12, owner: { accountStatus: "active" } }));

type Row = typeof fixtures[number];
type Predicate = (row: Row) => boolean;

async function nearby(type?: string) {
  let handler: (req: unknown, res: unknown) => Promise<void>;
  runInNewContext(route, {
    app: { get: (_path: string, callback: typeof handler) => { handler = callback; } },
    items: new Proxy({}, { get: (_target, field) => field }),
    eq: (field: keyof Row, value: unknown): Predicate => (row) => row[field] === value,
    and: (...filters: Predicate[]): Predicate => (row) => filters.every((filter) => filter(row)),
    or: (...filters: Predicate[]): Predicate => (row) => filters.some((filter) => filter(row)),
    sql: (): Predicate => () => true,
    publiclyVisibleItem: (): Predicate => () => true,
    calculateBoundingBox: () => ({ minLat: 49, maxLat: 50, minLon: -124, maxLon: -123, crossesAntimeridian: false }),
    calculateDistance: () => 1,
    db: { query: { items: { findMany: async ({ where }: { where: Predicate }) => fixtures.filter(where) } } },
    console,
  });
  let result: Row[] | undefined;
  await handler!({
    isAuthenticated: () => true,
    user: { id: 10 },
    query: { latitude: "49.28", longitude: "-123.12", radius: "25", ...(type ? { type } : {}) },
  }, {
    json: (rows: Row[]) => { result = rows; },
    status: (status: number) => { throw new Error(`Unexpected HTTP ${status}`); },
  });
  assert.ok(result);
  return Array.from(result, (item) => item.id);
}

test("nearby gifts exclude non-gifts, including borrow-only ice plant", async () => {
  assert.deepEqual(await nearby("gift"), [2, 3]);
});

test("normal nearby browsing retains non-gift listings", async () => {
  assert.deepEqual(await nearby(), [1, 2, 3]);
});

test("existing borrow, rent and swap filters still work", async () => {
  assert.deepEqual(await nearby("borrow"), [1, 3]);
  assert.deepEqual(await nearby("rent"), [3]);
  assert.deepEqual(await nearby("swap"), [3]);
});
