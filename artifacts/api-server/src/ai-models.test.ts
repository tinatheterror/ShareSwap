import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { aiConsents, db, pool, users } from "@workspace/db";
import { eq } from "drizzle-orm";
import { AI_MODEL_REFUSED_LOG, AI_MODELS, isModelRefusal, noteAiFailure, resetAiFailureLogForTests } from "./ai-models.js";
import { AI_CONSENT_VERSION } from "./ai-consent.js";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { askAiAboutItem, openAiValuationModel, valuationConfig } from "./item-valuation.js";

// Every model name lives in ai-models.ts. On 2026-12-31 Replit stopped accepting "gpt-5" and "gpt-4o-mini" and every AI feature failed:
// these tests keep the names in one place, send what the service accepts (checked against a fake service that records the request), and
// make a refused model easy to find in the logs.

const SRC = new URL(".", import.meta.url).pathname;
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

test("no model name is written anywhere in the server except ai-models.ts", () => {
  const offenders = sourceFiles(SRC)
    .filter((path) => !path.endsWith("/ai-models.ts"))
    .filter((path) => /["'`](gpt-[\w.-]+|o[134](-mini)?)["'`]/.test(readFileSync(path, "utf8")))
    .map((path) => path.replace(SRC, ""));
  assert.deepEqual(offenders, []);
});

test("the models are ones the service accepted on 2026-12-31, and none is a retired name", () => {
  assert.deepEqual({ ...AI_MODELS }, { valuation: "gpt-5.4", photos: "gpt-5.4", categoryFromName: "gpt-5.4-mini" });
  for (const model of Object.values(AI_MODELS)) assert.ok(!["gpt-5", "gpt-4o", "gpt-4o-mini"].includes(model));
});

test("a refused model is told apart from a bad photo, a timeout or a busy service", () => {
  assert.equal(isModelRefusal({ status: 400, code: "UNSUPPORTED_MODEL", message: "400 Model 'gpt-5' is not supported." }), true);
  assert.equal(isModelRefusal({ error: { code: "UNSUPPORTED_MODEL", message: "Model 'x' is not supported." } }), true);
  assert.equal(isModelRefusal(new Error("The model `gpt-image-1` has been deprecated")), true);
  assert.equal(isModelRefusal({ status: 404, code: "model_not_found", message: "The model does not exist" }), true);
  assert.equal(isModelRefusal(new Error("Request timed out.")), false);
  assert.equal(isModelRefusal({ status: 429, message: "Rate limit reached" }), false);
  assert.equal(isModelRefusal({ status: 400, message: "Invalid image" }), false);
  assert.equal(isModelRefusal(null), false);
});

test("a refused model is logged under one searchable phrase, once every ten minutes per feature, and other failures are not", () => {
  resetAiFailureLogForTests();
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  try {
    const refusal = { code: "UNSUPPORTED_MODEL", message: "Model 'gpt-5' is not supported." };
    const t = 1_000_000;
    assert.equal(noteAiFailure("valuation", "gpt-5", refusal, t), true);
    assert.equal(noteAiFailure("valuation", "gpt-5", refusal, t + 60_000), true);
    assert.equal(lines.length, 1, "the same feature is logged once in ten minutes");
    assert.equal(noteAiFailure("categoryFromName", "gpt-4o-mini", refusal, t + 61_000), true);
    assert.equal(lines.length, 2, "another feature is logged on its own");
    assert.equal(noteAiFailure("valuation", "gpt-5", refusal, t + 11 * 60_000), true);
    assert.equal(lines.length, 3, "and again after ten minutes");
    assert.equal(noteAiFailure("valuation", "gpt-5.4", new Error("Request timed out."), t + 30 * 60_000), false);
    assert.equal(lines.length, 3, "a timeout is not a refused model");
    assert.ok(lines[0].startsWith(AI_MODEL_REFUSED_LOG) && lines[0].includes("feature=valuation") && lines[0].includes("model=gpt-5"));
  } finally {
    console.error = original;
    resetAiFailureLogForTests();
  }
});

// ── a fake AI service that records what it is asked, and can refuse a model ────────────────────────────────────────────

let fake: Server;
let fakeUrl: string;
let seen: { path: string; body: any }[] = [];
let refuse = false;
const readBody = (req: IncomingMessage) => new Promise<string>((resolve) => { let data = ""; req.on("data", (c) => (data += c)); req.on("end", () => resolve(data)); });
const savedEnv = { base: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL, key: process.env.AI_INTEGRATIONS_OPENAI_API_KEY };

const UNIQUE = `ai-models-${Date.now()}`;
let close: () => Promise<void>;
let user: Client;
let userId: number;

before(async () => {
  fake = createServer(async (req, res) => {
    const body = JSON.parse((await readBody(req)) || "{}");
    seen.push({ path: req.url ?? "", body });
    res.setHeader("content-type", "application/json");
    if (refuse) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: { code: "UNSUPPORTED_MODEL", message: `Model '${body.model}' is not supported.` } }));
      return;
    }
    if ((req.url ?? "").endsWith("/responses")) {
      res.end(JSON.stringify({ id: "r", object: "response", output_text: "{}", output: [] }));
      return;
    }
    res.end(JSON.stringify({ id: "c", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "Tools & Equipment" }, finish_reason: "stop" }] }));
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  const port = (fake.address() as { port: number }).port;
  fakeUrl = `http://127.0.0.1:${port}`;
  process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = fakeUrl;
  process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "fake-key";

  const password = await hashPassword("AiModels!42");
  const [row] = await db.insert(users).values({ username: `${UNIQUE}`, displayName: "Ai Models", password, emailVerified: true, subscriptionTier: "member", shareCoins: "0.00" }).returning({ id: users.id });
  userId = row.id;
  await db.insert(aiConsents).values({ userId, feature: "category_suggestion", version: AI_CONSENT_VERSION }).onConflictDoNothing();
  const app = await startApp();
  close = app.close;
  user = new Client(app.baseUrl);
  await user.fetchCsrfToken();
  assert.equal((await user.post("/api/login", { username: UNIQUE, password: "AiModels!42" })).status, 200);
  await user.fetchCsrfToken();
});

after(async () => {
  process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = savedEnv.base;
  process.env.AI_INTEGRATIONS_OPENAI_API_KEY = savedEnv.key;
  try {
    await db.delete(aiConsents).where(eq(aiConsents.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
  } finally {
    await close();
    await new Promise<void>((resolve) => fake.close(() => resolve()));
    await pool.end();
  }
});
beforeEach(() => { seen = []; refuse = false; resetAiFailureLogForTests(); });
afterEach(() => resetAiFailureLogForTests());

test("item type from a name asks for the small model, with parameters the newer models accept", async () => {
  const response = await user.post("/api/detect-category", { itemName: "Cordless drill" });
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as any).category, "Tools & Equipment");
  assert.equal(seen.length, 1);
  const body = seen[0].body;
  assert.equal(body.model, AI_MODELS.categoryFromName);
  assert.equal(body.max_tokens, undefined, "the newer models refuse max_tokens");
  assert.equal(body.temperature, undefined, "and a temperature");
  assert.ok(body.max_completion_tokens >= 20);
});

test("when the service refuses the model, item type still answers (no category), and the log names the feature and the model", async () => {
  refuse = true;
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  try {
    const response = await user.post("/api/detect-category", { itemName: "Cordless drill" });
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as any).category, null);
  } finally {
    console.error = original;
  }
  const refused = lines.filter((line) => line.startsWith(AI_MODEL_REFUSED_LOG));
  assert.equal(refused.length, 1);
  assert.ok(refused[0].includes("feature=categoryFromName") && refused[0].includes(`model=${AI_MODELS.categoryFromName}`));
});

test("the value estimate asks for the valuation model (the first look and the web-search look), and a refusal is logged", async () => {
  const model = openAiValuationModel();
  const config = valuationConfig({} as NodeJS.ProcessEnv);
  assert.equal(config.model, AI_MODELS.valuation);
  await model({ prompt: "p", photos: [], webSearch: false, model: config.model });
  await model({ prompt: "p", photos: [], webSearch: true, model: config.model });
  assert.deepEqual(seen.map((s) => [s.path.split("/").pop(), s.body.model]), [["completions", AI_MODELS.valuation], ["responses", AI_MODELS.valuation]]);
  assert.equal(valuationConfig({ VALUATION_MODEL: " gpt-5.2 " } as unknown as NodeJS.ProcessEnv).model, "gpt-5.2", "VALUATION_MODEL still overrides");

  refuse = true;
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  try {
    await assert.rejects(askAiAboutItem(
      { name: "drill", brand: null, model: null, edition: null, material: null, condition: "Good", category: "Tools & Equipment", itemType: "Tools & Equipment", description: "", originalValue: "$50–$199", country: "Canada" } as any,
      { config, log: () => undefined },
    ));
  } finally {
    console.error = original;
  }
  assert.equal(lines.filter((line) => line.startsWith(AI_MODEL_REFUSED_LOG) && line.includes("feature=valuation")).length, 1);
});
