import { createHash } from "node:crypto";
import fs from "node:fs";
import { photoHashes } from "./photo-hash";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { db, items, notifications, pool } from "@workspace/db";
import { bufferToCleanDataUrl } from "./image-metadata";
import { hasAiConsent } from "./ai-consent";
import { sendPushToUser } from "./push-notifications";
import { getFromStorage } from "./storage";
import {
  askAiAboutItem, cachedAiAnswer, canAutoReestimate, completeValuation, exceedsBorrowRentCap, rememberAiAnswer, sameSavedPhotos, signValuationSnapshot,
  takeAiValuationBudget, valuationCacheScope, valuationConfig, VALUATION_CONSENT_FEATURE, ValuationUnavailableError, verifyValuationSnapshot,
  type AiAnswer, type ValuationConfig, type ValuationInput, type ValuationModel, type ValuationOutcome,
} from "./item-valuation";
import { atLeastRentalDepositMinimum, capDepositAtValue } from "./deposit-bands";

/** This person has used their AI valuations for the hour. */
export class ValuationBudgetError extends Error {
  constructor() {
    super("Too many value estimates just now. Please try again in a little while.");
    this.name = "ValuationBudgetError";
  }
}

/** Where a valuation was asked for: the listing form's value check (no item yet), the pending sweep, or an edit of an existing item. */
export type ValuationLogContext = { itemId?: number | null; via: "preview" | "pending-sweep" | "item-edit" };

/**
 * One line per valuation, so a surprising maximum charge can be traced. Only what is needed to explain the number: no photos, name,
 * description, brand text or person. `cacheHit` says whether the AI was asked at all ("memory" and "saved" mean it was not);
 * `photoHashes` are the photos' fingerprints (a few bytes each, not the pictures) and `scope` which saved answers they were compared with.
 */
export function logValuation(
  outcome: ValuationOutcome,
  input: Pick<ValuationInput, "condition" | "country">,
  cacheHit: "memory" | "saved" | false,
  context: ValuationLogContext = { via: "preview" },
  log: (line: string) => void = console.log,
  cache: { photoHashes?: string[]; scope?: string } = {},
) {
  log(`[valuation] ${JSON.stringify({
    via: context.via,
    itemId: context.itemId ?? null,
    aiRange: outcome.ai?.usedPriceRange ?? null,
    basis: outcome.ai?.basis ?? null,
    factor: outcome.ai?.factor ?? null,
    value: outcome.value,
    currency: outcome.currency,
    confidence: outcome.ai?.confidence ?? null,
    condition: input.condition,
    country: input.country ?? null,
    valuationSource: outcome.valuationSource,
    fallbackReason: outcome.fallbackReason,
    cacheHit,
    photoHashes: cache.photoHashes ?? null,
    scope: cache.scope ? cache.scope.slice(0, 12) : null,
    webSearchUsed: outcome.ai?.webSearchUsed ?? null,
    webSearch: outcome.ai?.webSearch ?? null,
  })}`);
}

/**
 * valueItem with an answer that stays put: the same pictures of the same kind of item in the same condition and country always get the
 * answer the first valuation gave (kept in memory and in the valuation_cache table for 30 days, so it survives a restart), instead of
 * asking the AI again and getting a slightly different number. Photos are compared by what they look like (photo-hash.ts), so a
 * re-compressed, re-picked or slightly trimmed photo is the same one, and the title and description are not compared at all. Only the AI's
 * answer is saved: the catalog check, the confidence line and rounding are applied to it again. `beforeAiCall` runs only when the AI is
 * really about to be asked (the hourly limit lives there). Answers below the confidence line (minConfidence) are never saved.
 */
export async function valueItemCached(
  input: ValuationInput,
  options: { config?: ValuationConfig; model?: ValuationModel; beforeAiCall?: () => void; context?: ValuationLogContext; log?: (line: string) => void } = {},
): Promise<ValuationOutcome> {
  const config = options.config ?? valuationConfig();
  const hashes = await photoHashes(input.photos);
  const scope = valuationCacheScope(input, hashes, config);
  const finish = (answer: AiAnswer, cacheHit: "memory" | "saved" | false) => {
    const outcome = completeValuation(answer, input, { config });
    logValuation(outcome, input, cacheHit, options.context, options.log, { photoHashes: hashes, scope });
    return outcome;
  };
  const readSaved = async (): Promise<AiAnswer | null> => {
    try {
      const { rows } = await pool.query(
        `SELECT answer, image_signatures FROM valuation_cache WHERE scope = $1 AND created_at > now() - interval '30 days' ORDER BY created_at DESC LIMIT 20`,
        [scope],
      );
      const hit = rows.find((row) => sameSavedPhotos(hashes, (row.image_signatures ?? []) as string[]));
      if (!hit?.answer) return null;
      rememberAiAnswer(scope, hashes, hit.answer as AiAnswer);
      return hit.answer as AiAnswer;
    } catch (error) {
      console.warn("[valuation] could not read the saved valuation", error instanceof Error ? error.message : error);
      return null;
    }
  };
  const inMemory = cachedAiAnswer(scope, hashes);
  if (inMemory) return finish(inMemory, "memory");
  const saved = await readSaved();
  if (saved) return finish(saved, "saved");

  const key = createHash("sha256").update([scope, ...[...hashes].sort()].join("|")).digest("hex");
  // Asking again while the first question is still being answered (the app retried, or came back from the background) waits for that
  // answer. The memory is checked again first: the call may have finished while the table was being read. Nothing is awaited between
  // here and remembering the new call, so two requests cannot both start one.
  const justSaved = cachedAiAnswer(scope, hashes);
  if (justSaved) return finish(justSaved, "memory");
  let running = answering.get(key);
  if (!running) {
    running = askOnceAcrossServers(key, scope, hashes, readSaved, async () => {
      options.beforeAiCall?.();
      const answer = await askAiAboutItem(input, { config, model: options.model });
      // Only a confident answer is kept. An unsure one is used for this request (as the fallback) but not saved, so asking again, for
      // example after the owner adds details or better photos, asks the AI again instead of repeating the fallback.
      if (answer.estimate.confidence >= config.minConfidence) await saveAnswer(key, scope, hashes, answer);
      return answer;
    }).finally(() => answering.delete(key));
    answering.set(key, running);
  }
  return finish(await running, false);
}

/** The AI calls this server is waiting on, by item (scope and photos). */
const answering = new Map<string, Promise<AiAnswer>>();

async function saveAnswer(key: string, scope: string, hashes: string[], answer: AiAnswer) {
  rememberAiAnswer(scope, hashes, answer);
  try {
    await pool.query(
      `INSERT INTO valuation_cache (key, scope, image_signatures, answer) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (key) DO UPDATE SET answer = EXCLUDED.answer, created_at = now()`,
      [key, scope, hashes, JSON.stringify(answer)],
    );
  } catch (error) {
    console.warn("[valuation] could not save the valuation", error instanceof Error ? error.message : error);
  }
}

/** How often a claim is renewed, how old an unrenewed one is when its server is taken to have stopped, and how often a waiting one looks. */
const CLAIM_RENEW_MS = 10_000;
const CLAIM_STALE_SECONDS = 30;
export const CLAIM_POLL_MS = 1_000;

/**
 * More than one server can be running. While one asks the AI about an item it holds a "being worked out" row in valuation_cache (under its
 * own scope, so it is never read as an answer), renewed while the call runs. Another server waits for the saved answer instead of asking
 * too. If the row goes away with nothing saved (the call failed, or the answer was unsure) the waiting server asks itself. If the table
 * cannot be used, the AI is simply asked.
 */
async function askOnceAcrossServers(
  key: string,
  scope: string,
  hashes: string[],
  readSaved: () => Promise<AiAnswer | null>,
  ask: () => Promise<AiAnswer>,
): Promise<AiAnswer> {
  const claimKey = `pending:${key}`;
  const claim = async (): Promise<boolean | null> => {
    try {
      const { rowCount } = await pool.query(
        `INSERT INTO valuation_cache (key, scope, image_signatures, answer) VALUES ($1, $2, $3, '{}'::jsonb)
         ON CONFLICT (key) DO UPDATE SET created_at = now() WHERE valuation_cache.created_at < now() - make_interval(secs => $4)
         RETURNING key`,
        [claimKey, `${scope}:pending`, hashes, CLAIM_STALE_SECONDS],
      );
      return (rowCount ?? 0) > 0;
    } catch (error) {
      console.warn("[valuation] could not mark the valuation as running", error instanceof Error ? error.message : error);
      return null;
    }
  };
  let claimed = await claim();
  while (claimed === false) {
    await new Promise((resolve) => setTimeout(resolve, CLAIM_POLL_MS));
    const saved = await readSaved();
    if (saved) return saved;
    claimed = await claim();
  }
  const renew = setInterval(() => {
    void pool.query("UPDATE valuation_cache SET created_at = now() WHERE key = $1", [claimKey]).catch(() => {});
  }, CLAIM_RENEW_MS);
  renew.unref?.();
  try {
    // The other server may have saved its answer just before letting go.
    return (await readSaved()) ?? (await ask());
  } finally {
    clearInterval(renew);
    if (claimed) await pool.query("DELETE FROM valuation_cache WHERE key = $1", [claimKey]).catch(() => {});
  }
}

/**
 * Tests only: forgets the saved valuations (the table), so one test's answer does not reach the next. With VALUATION_CACHE_NAMESPACE set
 * (each valuation test file sets its own) only that namespace's rows go, so files running side by side do not clear each other's.
 */
export async function clearSavedValuationsForTests() {
  const namespace = process.env.VALUATION_CACHE_NAMESPACE;
  if (namespace) await pool.query("DELETE FROM valuation_cache WHERE scope LIKE $1", [`${namespace}:%`]);
  else await pool.query("DELETE FROM valuation_cache");
}

export type ListingValuation = {
  outcome: ValuationOutcome;
  /** The signed snapshot POST /api/items takes back. */
  token: string;
  /** True when the details were unchanged and the earlier snapshot was returned as it was (no AI call). */
  reused: boolean;
  /** True when the item is valued by the fallback and has used all its automatic re-estimates: the fallback stands. */
  reestimateLimitReached: boolean;
};

/**
 * The value for a listing at its review step (borrow and rent only), or again when the owner finishes editing brand, model, details or
 * photos while the value is still the fallback. The caller must already have checked the owner's ai_listings consent.
 *
 *  - The same details as the snapshot in `previousToken`: that snapshot comes back, nothing is asked of the AI.
 *  - Different details, and the previous snapshot is a fallback: this is an automatic re-estimate. After `maxAutoReestimates` of them
 *    the fallback stays as it is (no AI call) and the limit is reported.
 *  - Otherwise a fresh valuation (15-minute cache, and a per-person limit per hour).
 * Throws ValuationUnavailableError when the AI cannot be reached, ValuationBudgetError when the hourly limit is used.
 */
export async function valueForListing(
  userId: number,
  input: ValuationInput,
  options: { previousToken?: unknown; config?: ValuationConfig; model?: ValuationModel } = {},
): Promise<ListingValuation> {
  const config = options.config ?? valuationConfig();
  if (options.previousToken) {
    const same = verifyValuationSnapshot(options.previousToken, userId, input);
    if (same.ok) return { outcome: same.snapshot.outcome, token: options.previousToken as string, reused: true, reestimateLimitReached: false };
  }
  const previous = options.previousToken ? verifyValuationSnapshot(options.previousToken, userId, input, Date.now(), { matchInput: false }) : null;
  const prior = previous?.ok ? previous.snapshot.outcome : null;

  if (prior && prior.valuationSource === "fallback" && !canAutoReestimate(prior, config)) {
    return { outcome: prior, token: signValuationSnapshot(userId, input, prior), reused: false, reestimateLimitReached: true };
  }

  const outcome = await valueItemCached(input, { config, model: options.model, context: { via: "preview" }, beforeAiCall: () => { if (!takeAiValuationBudget(userId)) throw new ValuationBudgetError(); } });
  const reestimates = prior && prior.valuationSource === "fallback" ? prior.reestimates + 1 : 0;
  const result: ValuationOutcome = { ...outcome, reestimates };
  return { outcome: result, token: signValuationSnapshot(userId, input, result), reused: false, reestimateLimitReached: false };
}

// ─── Items that already exist ───────────────────────────────────────────────────────────────────────────────────────────────

type ItemRow = typeof items.$inferSelect;
type StoredValuation = {
  version?: number;
  status?: "pending" | "awaiting_confirmation" | "blocked";
  /** What the owner asked for while the AI could not be reached. */
  wants?: { isLendable: boolean; isRentable: boolean };
  model?: string | null;
  edition?: string | null;
  material?: string | null;
  reestimates?: number;
  fallbackReason?: string | null;
  ai?: unknown;
  attempts?: number;
  valuedAt?: string;
};

export const storedValuation = (item: Pick<ItemRow, "valuation">): StoredValuation => ((item.valuation ?? {}) as StoredValuation);

/** Up to 3 of an item's stored photos as clean data URLs for the AI (stored files are served by this server, so they are read here). */
export async function photosForAi(urls: string[] | null | undefined): Promise<string[]> {
  const out: string[] = [];
  for (const url of (urls ?? []).slice(0, 3)) {
    try {
      if (url.startsWith("data:") || /^https?:\/\//.test(url)) {
        out.push(url);
      } else if (url.startsWith("/storage/")) {
        const buffer = await getFromStorage(decodeURIComponent(url.slice("/storage/".length)));
        const data = buffer ? bufferToCleanDataUrl(buffer) : null;
        if (data) out.push(data);
      } else if (url.startsWith("/uploads/")) {
        const file = path.join(process.cwd(), "uploads", path.basename(url));
        if (fs.existsSync(file)) {
          const data = bufferToCleanDataUrl(fs.readFileSync(file));
          if (data) out.push(data);
        }
      }
    } catch (error) {
      console.warn("[valuation] could not read a stored photo for the AI", error instanceof Error ? error.message : error);
    }
  }
  return out;
}

/** The valuation input for a stored item (the photos are added by the caller, see photosForAi). */
export function inputFromItem(item: ItemRow): ValuationInput {
  const stored = storedValuation(item);
  return {
    name: item.name,
    brand: item.brand,
    model: stored.model ?? null,
    edition: stored.edition ?? null,
    material: stored.material ?? null,
    condition: item.condition || "Good",
    category: item.category,
    itemType: item.itemType,
    description: item.description,
    originalValue: item.originalValue,
    country: item.country,
  };
}

/** The columns that record a value on an item. */
export function valuationColumns(outcome: ValuationOutcome, details: { model?: string | null; edition?: string | null; material?: string | null }, status?: StoredValuation["status"], wants?: StoredValuation["wants"]) {
  const record: StoredValuation = {
    version: 2,
    model: details.model ?? null,
    edition: details.edition ?? null,
    material: details.material ?? null,
    reestimates: outcome.reestimates,
    fallbackReason: outcome.fallbackReason,
    ai: outcome.ai,
    valuedAt: new Date().toISOString(),
    ...(status ? { status } : {}),
    ...(wants ? { wants } : {}),
  };
  return {
    replacementValue: outcome.value,
    estimatedValue: outcome.value.toString(),
    valuationSource: outcome.valuationSource,
    valuationCurrency: outcome.currency,
    valuation: record,
  };
}

/** What an item with a borrow or rent the AI could not value yet looks like: no value, borrow and rent off, the wish remembered. */
export function pendingValuationColumns(wants: { isLendable: boolean; isRentable: boolean }, details: { model?: string | null; edition?: string | null; material?: string | null }) {
  const record: StoredValuation = { version: 2, status: "pending", wants, model: details.model ?? null, edition: details.edition ?? null, material: details.material ?? null, attempts: 0 };
  return { replacementValue: null, estimatedValue: null, valuationSource: null, valuation: record, isLendable: false, isRentable: false };
}

export const BORROW_RENT_VALUED_MESSAGE = "Your item has been valued. Review the maximum charge and turn on borrowing or renting.";

async function notifyOwner(item: ItemRow, title: string, message: string, type: string) {
  if (item.ownerId === null) return;
  try {
    await db.insert(notifications).values({ userId: item.ownerId, type, title, message, itemId: item.id, isRead: false });
    await Promise.resolve(sendPushToUser(item.ownerId, { title, body: message, data: { screen: "item", itemId: item.id } }));
  } catch (error) {
    console.error("[valuation] could not notify the owner", error);
  }
}

export type PendingSweepResult = { checked: number; valued: number; stillWaiting: number; blocked: number };

/**
 * Values the items whose borrow or rent was saved while the AI could not be reached. Each valued item waits for its owner to confirm
 * (confirmPendingValuation): the maximum charge is theirs to see before borrowing or renting goes live. One that cannot be valued is
 * tried again on the next sweep.
 */
export async function runPendingValuationSweep(options: { model?: ValuationModel; config?: ValuationConfig; limit?: number } = {}): Promise<PendingSweepResult> {
  const config = options.config ?? valuationConfig();
  const result: PendingSweepResult = { checked: 0, valued: 0, stillWaiting: 0, blocked: 0 };
  const pending = await db.select().from(items)
    .where(and(eq(items.isDeleted, false), sql`${items.valuation}->>'status' = 'pending'`))
    .limit(options.limit ?? 25);
  for (const item of pending) {
    result.checked += 1;
    if (item.ownerId === null || !(await hasAiConsent(item.ownerId, VALUATION_CONSENT_FEATURE))) {
      result.stillWaiting += 1;
      continue;
    }
    const stored = storedValuation(item);
    try {
      const input = { ...inputFromItem(item), photos: await photosForAi(item.photos) };
      const outcome = await valueItemCached(input, { config, model: options.model, context: { via: "pending-sweep", itemId: item.id } });
      if (exceedsBorrowRentCap(outcome.value, config)) {
        await db.update(items).set({ ...valuationColumns(outcome, stored, "blocked", stored.wants), isLendable: false, isRentable: false, updatedAt: new Date() }).where(eq(items.id, item.id));
        await notifyOwner(item, "Borrowing and renting unavailable", "Items valued over $2,000 can't be borrowed or rented yet. Your item is still listed for swap or gift.", "item_valuation_blocked");
        result.blocked += 1;
        continue;
      }
      await db.update(items).set({ ...valuationColumns(outcome, stored, "awaiting_confirmation", stored.wants), isLendable: false, isRentable: false, updatedAt: new Date() }).where(eq(items.id, item.id));
      await notifyOwner(item, "Your item has been valued", BORROW_RENT_VALUED_MESSAGE, "item_valuation_ready");
      result.valued += 1;
    } catch (error) {
      if (!(error instanceof ValuationUnavailableError)) console.error("[valuation] pending valuation failed", error);
      await db.update(items).set({ valuation: { ...stored, attempts: (stored.attempts ?? 0) + 1 } }).where(eq(items.id, item.id));
      result.stillWaiting += 1;
    }
  }
  return result;
}

export type ConfirmResult =
  | { ok: true; item: ItemRow }
  | { ok: false; status: 403 | 404 | 409; error: string; code?: string };

/** The owner's yes to a value the AI worked out while they were away: borrow and/or rent go live as they asked, with the deposit capped at the value. */
export async function confirmPendingValuation(itemId: number, userId: number): Promise<ConfirmResult> {
  const [item] = await db.select().from(items).where(eq(items.id, itemId));
  if (!item || item.isDeleted) return { ok: false, status: 404, error: "Item not found" };
  if (item.ownerId !== userId) return { ok: false, status: 403, error: "You can only confirm your own items" };
  const stored = storedValuation(item);
  if (stored.status !== "awaiting_confirmation" || !item.replacementValue) {
    return { ok: false, status: 409, error: "This item has no value waiting for your confirmation.", code: "NOTHING_TO_CONFIRM" };
  }
  if (exceedsBorrowRentCap(item.replacementValue)) {
    return { ok: false, status: 409, error: "Items valued over $2,000 can't be borrowed or rented yet.", code: "OVER_BORROW_RENT_CAP" };
  }
  const wants = stored.wants ?? { isLendable: true, isRentable: false };
  const deposit = Number(item.securityDeposit);
  const [updated] = await db.update(items).set({
    isLendable: !!wants.isLendable,
    isRentable: !!wants.isRentable,
    securityDeposit: deposit > 0 ? atLeastRentalDepositMinimum(capDepositAtValue(deposit, item.replacementValue)).toString() : item.securityDeposit,
    valuation: { ...stored, status: undefined, wants: undefined },
    updatedAt: new Date(),
  }).where(eq(items.id, itemId)).returning();
  return { ok: true, item: updated };
}
