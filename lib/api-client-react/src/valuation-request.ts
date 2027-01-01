/**
 * How both apps ask the server for an item's replacement value (borrow and rent). One request runs at a time for the details on the form;
 * a failed one is tried once more by itself; one that was waiting when the app went to the background is asked again when it reopens; and
 * an answer that has been superseded is thrown away. The server makes sure that asking again never starts a second AI call while the
 * first is still running (api-server/src/valuation-service.ts). No React here: each app keeps its own state.
 */

export const STILL_WORKING_MESSAGE = "Still working out the value…";
export const VALUE_FAILED_MESSAGE = "We couldn't get the value. Try again.";
/** Only when the phone or browser says it has no connection. */
export const VALUE_OFFLINE_MESSAGE = "We couldn't get the value. Check your connection and try again.";
export const TRY_AGAIN_LABEL = "Try again";

/** True when asking again could help: no answer arrived, or the server failed. A refusal (4xx, or the hourly limit) would only repeat. */
export function isRetryableValuationError(error: unknown): boolean {
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  if (code === "VALUATION_RATE_LIMITED") return false;
  return status === undefined || status >= 500 || status === 408;
}

export type ValuationResult<T> =
  | { status: "ok"; value: T }
  /** `retryable`: both tries failed and the owner is offered "Try again". Otherwise the server said no, and says why in `error`. */
  | { status: "failed"; error: unknown; retryable: boolean; offline: boolean }
  /** Something newer replaced this request: ignore it. */
  | { status: "superseded" };

export function createValuationRequests<T>(isOffline: () => boolean | Promise<boolean>) {
  type Entry = { key: string; promise: Promise<ValuationResult<T>>; supersede: () => void };
  let current: Entry | null = null;
  let leftWhileWaiting = false;

  const supersede = () => {
    current?.supersede();
    current = null;
  };

  return {
    /** Asks for the value of the details in `key`. While a request for the same key is running, that one is returned: nothing new is sent. */
    run(key: string, send: () => Promise<T>): Promise<ValuationResult<T>> {
      if (current?.key === key) return current.promise;
      supersede();
      let superseded = false;
      let release: () => void = () => {};
      // A superseded request may never answer (a connection the phone dropped), so whoever waits on it is let go at once.
      const gone = new Promise<ValuationResult<T>>((resolve) => { release = () => resolve({ status: "superseded" }); });
      const attempt = async (): Promise<ValuationResult<T>> => {
        for (let tries = 1; !superseded; tries += 1) {
          try {
            return { status: "ok", value: await send() };
          } catch (error) {
            if (!isRetryableValuationError(error)) return { status: "failed", error, retryable: false, offline: false };
            if (tries >= 2) return { status: "failed", error, retryable: true, offline: await isOffline() };
          }
        }
        return { status: "superseded" };
      };
      const entry: Entry = { key, supersede: () => { superseded = true; release(); }, promise: gone };
      current = entry;
      entry.promise = Promise.race([attempt(), gone]).then((result) => {
        if (superseded) return { status: "superseded" } as const;
        if (current === entry) current = null;
        if (result.status === "ok") leftWhileWaiting = false;
        return result;
      });
      return entry.promise;
    },
    /** The details no longer need a value, or the screen is gone. */
    cancel() {
      supersede();
      leftWhileWaiting = false;
    },
    /** The app went to the background, the screen was locked, or the browser tab was hidden. */
    appHidden() {
      if (current) leftWhileWaiting = true;
    },
    /** Back again. True when a value was being waited for and has not arrived: the caller asks again (the old request is dropped). */
    appShown(): boolean {
      if (!leftWhileWaiting) return false;
      leftWhileWaiting = false;
      supersede();
      return true;
    },
  };
}
