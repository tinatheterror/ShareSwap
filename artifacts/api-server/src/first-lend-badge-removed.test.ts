import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The "First Lend" badge is gone: it is no longer defined, awarded or labelled. Badges already earned stay on the people who have them.
const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

test("the First Lend badge is not defined or awarded any more, and Generous Lender (5 lends) still is", () => {
  const routes = read("./routes/routes.ts");
  assert.ok(!routes.includes("'first_lend'"), "no definition or award for first_lend");
  assert.ok(!routes.includes("title: 'First Lend'"));
  assert.ok(routes.includes("name: 'five_lends'") && routes.includes("metKeys.push('five_lends')"));
});

test("the badge is not named in the other badge lists either", () => {
  assert.ok(!/first_lend|First Lend/.test(read("./simplified-routes.ts")));
  assert.ok(!/First Lender/.test(read("./init-achievements.ts")));
});
