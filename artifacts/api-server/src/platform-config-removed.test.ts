import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import cookieParser from "cookie-parser";
import express from "express";
import { pool } from "@workspace/db";
import { registerRoutes } from "./routes/routes.js";
import { calculateCommission, platformConfig } from "./platform-config.js";

let baseUrl: string;
let closeServer: () => Promise<void>;

before(async () => {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  const server = registerRoutes(app, { startBackgroundJobs: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

after(async () => {
  await closeServer();
  await pool.end();
});

test("the old commission-config endpoint is gone (it was a leftover; the real fee is in platform-fee.ts)", async () => {
  const response = await fetch(`${baseUrl}/api/platform/commission-config`, { headers: { "x-forwarded-proto": "https" } });
  assert.equal(response.status, 404);
});

test("the config the return route still uses is unchanged, and the unused alternatives are gone", () => {
  assert.equal(platformConfig.rentalCommissionRate, 0.05);
  assert.equal(platformConfig.minimumCommission, 0.5);
  assert.equal(platformConfig.shareCoinsRewards.firstTimeRent, 1);
  assert.equal("commissionStructures" in platformConfig, false);
  assert.equal("commission" in platformConfig.messaging, false);
  assert.equal("commissionBreakdown" in platformConfig.messaging, false);
  // calculateCommission (used by POST /api/rentals/:requestId/return) behaves as before.
  const result = calculateCommission(100, "RENTAL", false);
  assert.equal(result.commissionAmount, 5);
  assert.equal(result.rate, 0.05);
  assert.equal(result.shareCoinsFromReward, 2);
  assert.equal(calculateCommission(5, "RENTAL", false).commissionAmount, 0); // under the $0.50 minimum
});
