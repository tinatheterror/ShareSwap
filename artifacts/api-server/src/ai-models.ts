/**
 * Every OpenAI model the server asks for, in one place. Replit's built-in AI changes the models it accepts from time to time (on
 * 2026-12-31 it stopped accepting "gpt-5" and "gpt-4o-mini", and every AI feature failed). When that happens, change the names here.
 *
 * Check a name against the service before relying on it: send one tiny chat request with that model, from the dev workspace.
 * The names tested and accepted on 2026-12-31: gpt-5.4, gpt-5.4-mini, gpt-5.2, gpt-5.1 (and others on Replit's list).
 */
export const AI_MODELS = {
  /** The item's value (and the web-search second look): photos in, a JSON answer out. Can be overridden with VALUATION_MODEL. */
  valuation: "gpt-5.4",
  /** Reading photos: ShareScan, the listing text from photos, and screenshot import. */
  photos: "gpt-5.4",
  /** The one-word category from an item name. Small and quick; it runs as the name is typed. */
  categoryFromName: "gpt-5.4-mini",
} as const;

export type AiFeature = keyof typeof AI_MODELS;

/** The log line that says an AI model was refused. Search the deployment logs for this exact phrase. */
export const AI_MODEL_REFUSED_LOG = "[ai] MODEL REFUSED";

/**
 * True when the service refused the model itself (a retired or unsupported name), as opposed to a bad photo, a timeout or a busy service.
 * Replit answers 400 with code UNSUPPORTED_MODEL ("Model 'x' is not supported."); OpenAI answers 404 model_not_found.
 */
export function isModelRefusal(error: unknown): boolean {
  const e = error as { status?: number; code?: string; message?: string; error?: { code?: string; message?: string } } | null;
  if (!e) return false;
  const code = String(e.code ?? e.error?.code ?? "");
  const text = String(e.message ?? e.error?.message ?? "");
  return code === "UNSUPPORTED_MODEL" || code === "model_not_found" || /UNSUPPORTED_MODEL|is not supported|model_not_found|has been deprecated/i.test(text);
}

/**
 * Logs a refused model loudly, once per feature every ten minutes per process, so a retired name is easy to find in the deployment logs.
 * Returns true when it was a model refusal.
 */
const lastLogged = new Map<string, number>();
export function noteAiFailure(feature: AiFeature | string, model: string, error: unknown, now: number = Date.now()): boolean {
  if (!isModelRefusal(error)) return false;
  const last = lastLogged.get(feature) ?? 0;
  if (now - last >= 10 * 60_000) {
    lastLogged.set(feature, now);
    console.error(`${AI_MODEL_REFUSED_LOG}: feature=${feature} model=${model} (change it in src/ai-models.ts)`, error instanceof Error ? error.message : error);
  }
  return true;
}

export function resetAiFailureLogForTests() {
  lastLogged.clear();
}
