import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import sharp from "sharp";
import { aiConsents, db, pool, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { TERMS_VERSION } from "./legal-config.js";

// ShareScan (POST /api/smartscan/analyze) takes in-memory multipart uploads: it stores them, sends OpenAI copies without metadata,
// returns the stored photo URLs, and counts the scan only when the analysis worked.

const UNIQUE = `sharescan-${Date.now()}`;
const PASSWORD = "Consent!4242";
const SECRET = "SECRET-GPS-NOTE";
const userIds: number[] = [];
const storedFiles: string[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;
let fakeOpenAi: Server;
let openAiMode: "ok" | "fail" = "ok";
const openAiBodies: any[] = [];
const previousEnv = { url: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL, key: process.env.AI_INTEGRATIONS_OPENAI_API_KEY };

const clearLimiter = () => pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");

before(async () => {
  fakeOpenAi = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      openAiBodies.push(JSON.parse(Buffer.concat(chunks).toString() || "{}"));
      if (openAiMode === "fail") return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "nope" } }));
      const analysis = { name: "Beautiful vintage wooden coffee table with drawers", description: "A coffee table.", category: "Home & Garden", brand: "IKEA", isLuxuryBrand: false, condition: "Good", suggestedValueRange: "$50–$150", confidence: 0.9 };
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ id: "x", object: "chat.completion", created: 1, model: "gpt-5", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(analysis) } }] }),
      );
    });
  });
  await new Promise<void>((resolve) => fakeOpenAi.listen(0, "127.0.0.1", resolve));
  const address = fakeOpenAi.address();
  assert(address && typeof address !== "string");
  process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
  process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "test-key";
  ({ baseUrl, close: closeServer } = await startApp());
  await clearLimiter();
});

after(async () => {
  try {
    for (const file of storedFiles) if (existsSync(file)) unlinkSync(file);
    if (userIds.length) {
      await db.delete(aiConsents).where(inArray(aiConsents.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
    await clearLimiter();
  } finally {
    for (const [name, value] of [["AI_INTEGRATIONS_OPENAI_BASE_URL", previousEnv.url], ["AI_INTEGRATIONS_OPENAI_API_KEY", previousEnv.key]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await closeServer?.();
    await new Promise((resolve) => fakeOpenAi.close(resolve));
    await pool.end();
  }
});

async function consentedClient(label: string) {
  const [user] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-${label}`, password: await hashPassword(PASSWORD), emailVerified: true, termsAcceptedAt: new Date(), termsVersion: TERMS_VERSION })
    .returning();
  userIds.push(user.id);
  await clearLimiter();
  const client = new Client(baseUrl);
  assert.equal((await client.post("/api/login", { username: user.username, password: PASSWORD })).status, 200);
  await client.fetchCsrfToken();
  assert.equal((await client.post("/api/ai-consent", { feature: "ai_listings" })).status, 200);
  return { client, user };
}

const photoWithMetadata = (color: number) =>
  sharp({ create: { width: 48, height: 32, channels: 3, background: { r: color, g: 80, b: 80 } } })
    .jpeg()
    .withExif({ IFD0: { ImageDescription: SECRET } })
    .toBuffer();

async function form(files: { name: string; type: string; data: Buffer }[]) {
  const body = new FormData();
  for (const f of files) body.append("photos", new Blob([new Uint8Array(f.data)], { type: f.type }), f.name);
  return body;
}

const localFile = (url: string) => {
  const file = path.join("./uploads", path.basename(url));
  storedFiles.push(file);
  return file;
};

test("analyzes in-memory uploads: stores clean copies, sends OpenAI clean copies, returns the stored URLs, counts the scan", async () => {
  const { client, user } = await consentedClient("ok");
  const originals = [await photoWithMetadata(200), await photoWithMetadata(30)];
  assert.ok(originals.every((photo) => photo.includes(SECRET)), "fixtures carry metadata");
  openAiMode = "ok";
  openAiBodies.length = 0;

  const response = await client.postForm("/api/smartscan/analyze", await form(originals.map((data, i) => ({ name: `p${i}.jpg`, type: "image/jpeg", data }))));
  assert.equal(response.status, 200);
  const body = (await response.json()) as { success: boolean; analysis: { name: string; category: string; condition: string; conditionRating?: never }; photos: string[]; scansRemaining: number };

  assert.equal(body.success, true);
  assert.equal(body.analysis.name, "beautiful vintage wooden coffee", "adjectives trimmed to 4 words by the existing rule");
  assert.equal(body.analysis.category, "Home & Garden");
  assert.equal(body.analysis.condition, "Good", "the condition is one of the four words");
  assert.equal(body.analysis.conditionRating, undefined, "no number is returned");
  assert.equal(body.photos.length, 2);

  for (const url of body.photos) {
    const stored = readFileSync(localFile(url));
    assert.ok(!stored.includes(SECRET), "the stored photo has no metadata");
    assert.equal((await sharp(stored).metadata()).width, 48, "and is still a valid image");
  }

  assert.equal(openAiBodies.length, 1);
  const images = openAiBodies[0].messages[0].content.filter((part: any) => part.type === "image_url");
  assert.equal(images.length, 2);
  for (const image of images) {
    const bytes = Buffer.from(image.image_url.url.split(",")[1], "base64");
    assert.ok(image.image_url.url.startsWith("data:image/jpeg;base64,"));
    assert.ok(!bytes.includes(SECRET), "OpenAI got the photo without its metadata");
    assert.equal((await sharp(bytes).metadata()).height, 32);
  }

  const [row] = await db.select({ used: users.smartScansUsed }).from(users).where(eq(users.id, user.id));
  assert.equal(row.used, 1);
});

test("if OpenAI fails the member still gets their stored photos back, and the scan is not counted", async () => {
  const { client, user } = await consentedClient("openai-down");
  openAiMode = "fail";
  openAiBodies.length = 0;

  const response = await client.postForm("/api/smartscan/analyze", await form([{ name: "a.jpg", type: "image/jpeg", data: await photoWithMetadata(120) }]));
  openAiMode = "ok";
  assert.equal(response.status, 200);
  const body = (await response.json()) as { success: boolean; analysis: { description: string; confidence: number }; photos: string[] };
  assert.equal(body.analysis.confidence, 0.1);
  assert.match(body.analysis.description, /unavailable/i);
  assert.equal(body.photos.length, 1);
  assert.ok(existsSync(localFile(body.photos[0])), "the photo is stored");

  const [row] = await db.select({ used: users.smartScansUsed }).from(users).where(eq(users.id, user.id));
  assert.equal(row.used ?? 0, 0, "a failed analysis is not charged");
});

test("a file that only claims to be a photo is refused, stores nothing and sends nothing", async () => {
  const { client } = await consentedClient("fake");
  openAiBodies.length = 0;
  const response = await client.postForm("/api/smartscan/analyze", await form([{ name: "a.jpg", type: "image/jpeg", data: Buffer.from("this is not an image") }]));
  assert.equal(response.status, 400);
  assert.equal(openAiBodies.length, 0);
});

test("without consent it is refused, and with no photos it asks for one", async () => {
  const { client } = await consentedClient("nophotos");
  assert.equal((await client.post("/api/smartscan/analyze", {})).status, 400);
  const [other] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-noconsent`, password: await hashPassword(PASSWORD), emailVerified: true, termsAcceptedAt: new Date(), termsVersion: TERMS_VERSION })
    .returning();
  userIds.push(other.id);
  await clearLimiter();
  const anon = new Client(baseUrl);
  assert.equal((await anon.post("/api/login", { username: other.username, password: PASSWORD })).status, 200);
  await anon.fetchCsrfToken();
  const refused = await anon.postForm("/api/smartscan/analyze", await form([{ name: "a.jpg", type: "image/jpeg", data: await photoWithMetadata(10) }]));
  assert.equal(refused.status, 403);
  assert.equal(((await refused.json()) as { code: string }).code, "AI_CONSENT_REQUIRED");
});
