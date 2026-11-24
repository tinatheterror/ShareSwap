/**
 * When the replacement value is worked out for a listing in the background: as soon as borrow or rent is selected and the name,
 * condition, original price range and at least one photo are filled in. (The estimate can take about a minute, so it starts early and
 * is ready by publish; the rest of the form is never blocked.)
 */
export function shouldStartValuation(form: {
  wantsBorrowRent: boolean;
  name: string | null | undefined;
  condition: string | null | undefined;
  originalValue: string | null | undefined;
  hasPhotos: boolean;
}): boolean {
  return form.wantsBorrowRent && !!(form.name ?? "").trim() && !!form.condition && !!form.originalValue && form.hasPhotos;
}

/** What publishing does about the estimate: wait for one still running, reuse one that matches the form, or ask again. */
export type PublishValuationStep = "wait" | "use" | "request";

export function publishValuationStep(state: { inFlight: boolean; hasToken: boolean; tokenMatchesForm: boolean }): PublishValuationStep {
  if (state.inFlight) return "wait";
  if (state.hasToken && state.tokenMatchesForm) return "use";
  return "request";
}
