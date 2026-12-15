// How the apps cancel a request, shared by web and mobile (import from "@workspace/api-client-react/cancel-flow").
//
//   - Every cancel is a plain confirmation first ("Cancel this booking?"), drawn with the same modal on web and mobile instead of
//     window.confirm / Alert.alert (which cannot label buttons, and do nothing at all for multi-button alerts on react-native-web).
//     For a BORROW or RENT the modal says what is refunded. There is no penalty for the borrower or renter; an OWNER who cancels after the
//     deposit was paid is told, in the modal, that it lowers their trust score by 5 (nothing to acknowledge).
//   - "Keep booking" closes the modal and nothing happens. "Cancel" sends the cancel; the server's reply says exactly what was refunded.

export const KEEP_BOOKING = "Keep booking";

export type CancelRole = "requester" | "owner";
export type CancelPlatform = "web" | "mobile";

export interface CancelTarget {
  requestType: string;
  status: string;
  role: CancelRole;
  /** Either person has confirmed the handoff. A swap or gift can no longer be cancelled from then on. */
  handoffConfirmed?: boolean;
  /** The deposit was authorized or paid in the app (see depositPlaced). Only an owner's cancel of it costs trust points. */
  depositPlaced?: boolean;
}

/** The trust points an owner loses for cancelling a borrow or rental after its deposit was paid (the server applies it). */
export const OWNER_CANCEL_PENALTY_POINTS = 5;
export const OWNER_CANCEL_PENALTY_HINT = `Cancelling after the deposit is paid lowers your trust score by ${OWNER_CANCEL_PENALTY_POINTS}.`;

/** A deposit authorized or paid in the app, from the request's own fields (an in-person deposit is never "placed"). */
export function depositPlaced(request: { depositMethod?: string | null; depositStatus?: string | null }): boolean {
  return request.depositMethod !== "in_person" && (request.depositStatus === "authorized" || request.depositStatus === "held");
}

/** BORROW and RENT cancels are decided by the server (what is refunded depends on who cancels). */
export function isServerDecidedCancel(requestType: string): boolean {
  return requestType === "BORROW" || requestType === "RENT";
}

/**
 * What a Cancel button does for this person on this request:
 *   "confirm" ask first with the cancel dialog, then send the cancel
 *   "direct"  send the cancel right away (withdrawing a pending swap or gift request)
 *   "none"    no Cancel button
 * The PENDING button also depends on the negotiation state, which the screens check themselves.
 */
export function cancelAction(target: CancelTarget): "direct" | "confirm" | "none" {
  const { requestType, status, role } = target;
  // A swap or gift is cancelled by either person while it is accepted, and not once either has confirmed the handoff.
  if ((requestType === "SWAP" || requestType === "GIFT") && target.handoffConfirmed === true && status !== "PENDING") return "none";
  if (isServerDecidedCancel(requestType)) {
    if (role === "requester") return ["PENDING", "ACCEPTED", "DEPOSIT_CONFIRMED"].includes(status) ? "confirm" : "none";
    // Owners cancel an accepted request (a pending one is declined instead).
    return ["ACCEPTED", "DEPOSIT_CONFIRMED"].includes(status) ? "confirm" : "none";
  }
  if (requestType === "GIFT" && role === "owner") return status === "ACCEPTED" ? "confirm" : "none";
  // An owner can walk away from an accepted swap, so a partner who goes quiet cannot hold both items.
  if (requestType === "SWAP" && role === "owner") return ["ACCEPTED", "DEPOSIT_CONFIRMED"].includes(status) ? "confirm" : "none";
  if (role === "requester") {
    if (status === "PENDING") return "direct";
    return ["ACCEPTED", "DEPOSIT_CONFIRMED"].includes(status) ? "confirm" : "none";
  }
  return "none";
}

export interface CancelDialogSpec {
  title: string;
  message: string;
  /** A smaller second line under the message. */
  hint?: string;
  confirmLabel: string;
  keepLabel: string;
  /** Which button is the visually primary / default one. */
  primary: "keep" | "confirm";
}

/**
 * The confirmation shown before every cancel. SWAP and GIFT keep the wording each app already had. A BORROW or RENT whose in-app deposit has not been
 * paid asks only "Cancel this booking?" (Keep booking / Cancel), with no body text, for the owner and the requester alike. Once it has been paid, it
 * says what is refunded: the requester gets everything back except the processing fee (when one was charged with the deposit or rental), and the
 * owner cancelling refunds the borrower in full.
 * Null when there is nothing to confirm (no Cancel button, or a pending swap or gift withdrawn directly).
 */
export function cancelDialog(target: CancelTarget, platform: CancelPlatform): CancelDialogSpec | null {
  if (cancelAction(target) !== "confirm") return null;
  const { requestType, status, role } = target;
  // "Cancel" is the emphasised button.
  const keepBooking = { keepLabel: KEEP_BOOKING, confirmLabel: "Cancel", primary: "confirm" as const };

  if (isServerDecidedCancel(requestType)) {
    const owner = role === "owner";
    // No in-app deposit paid (a pending request, an accepted one not yet paid for, or an in-person deposit): there is nothing to say about refunds,
    // so the same short question is asked of the owner and of the borrower or renter, with no body text.
    const deposit = target.depositPlaced ?? status === "DEPOSIT_CONFIRMED";
    if (!deposit) return { title: "Cancel this booking?", message: "", ...keepBooking };
    const message = owner
      ? "The borrower will get a full refund."
      : "Any deposit hold is released and everything you paid is refunded, except the processing fee if one was charged.";
    // Only an owner, and only once the deposit was paid, loses trust points: the line appears exactly then.
    const penaltyHint = owner && target.depositPlaced === true ? { hint: OWNER_CANCEL_PENALTY_HINT } : {};
    return { title: owner ? "Cancel this request?" : "Cancel this booking?", message, ...penaltyHint, ...keepBooking };
  }

  if (requestType === "GIFT" && role === "owner") {
    return platform === "mobile"
      ? { title: "Cancel this gift?", message: "The requester will be notified.", keepLabel: "Keep it", confirmLabel: "Cancel", primary: "confirm" }
      : { title: "Cancel this booking?", message: "", ...keepBooking };
  }
  if (requestType === "SWAP" && role === "owner") {
    return {
      title: "Cancel this swap?",
      message: "",
      ...keepBooking,
      keepLabel: "Keep swap",
    };
  }
  if (status === "DEPOSIT_CONFIRMED") {
    return {
      title: "Cancel this booking?",
      message: platform === "mobile"
        ? "Your temporary hold will be released. You will not be charged."
        : "Your deposit hold will be released automatically — you will not be charged.",
      ...keepBooking,
    };
  }
  return {
    title: platform === "mobile" ? "Cancel request?" : "Cancel this booking?",
    message: "The owner has already accepted your request.",
    ...keepBooking,
  };
}

// ── Talking to the server ─────────────────────────────────────────────────────

export interface CancelBody {
  reason?: string;
}

export type CancelAttempt =
  | { kind: "done"; alreadyCancelled: boolean; message: string }
  | { kind: "failed"; message: string; retryable: boolean; code?: string };

const GENERIC_FAILURE = "Could not cancel the request. Please try again.";

export function interpretCancelSuccess(body: any): CancelAttempt {
  return {
    kind: "done",
    alreadyCancelled: body?.alreadyCancelled === true,
    message: typeof body?.message === "string" && body.message ? body.message : "Request cancelled.",
  };
}

/** The apps' API helpers throw an Error carrying the response body's fields (code, error ...). */
export function interpretCancelError(error: any): CancelAttempt {
  return {
    kind: "failed",
    message: typeof error?.message === "string" && error.message ? error.message : GENERIC_FAILURE,
    retryable: error?.retryable === true,
    code: typeof error?.code === "string" ? error.code : undefined,
  };
}

/** Sends one cancel. */
export async function submitCancel(
  send: (body: CancelBody) => Promise<unknown>,
  options: { reason?: string } = {},
): Promise<CancelAttempt> {
  const body: CancelBody = {};
  if (options.reason) body.reason = options.reason;
  try {
    return interpretCancelSuccess(await send(body));
  } catch (error) {
    return interpretCancelError(error);
  }
}

/** What the server says when a swap or a gift is cancelled; nothing is held, charged or refunded, so that is all the banner shows. */
const EXCHANGE_CANCELLED_MESSAGES = ["Swap cancelled.", "Gift cancelled."] as const;

/**
 * A toast for a finished cancel: "Request cancelled" and then what was released or refunded. A cancelled swap or
 * gift shows only "Swap cancelled." or "Gift cancelled.".
 */
export function cancelToast(done: { alreadyCancelled: boolean; message: string }): { title: string; description?: string } {
  if (done.alreadyCancelled) return { title: "Already cancelled" };
  const exchange = EXCHANGE_CANCELLED_MESSAGES.find((sentence) => done.message.startsWith(sentence));
  if (exchange) return { title: exchange };
  const lead = "Request cancelled.";
  if (done.message.startsWith(lead)) {
    const rest = done.message.slice(lead.length).trim();
    return { title: "Request cancelled", description: rest || undefined };
  }
  return { title: "Request cancelled", description: done.message };
}

/**
 * The banner for the person who just cancelled. An owner who cancels a borrow or rental sees none: the chat line
 * ("Rental fee and deposit refunded.") says what happened, and the refund banner is the renter's or borrower's.
 * A swap or gift cancel, and "Already cancelled", still show their short banner.
 */
export function cancelNoticeFor(role: CancelRole, done: { alreadyCancelled: boolean; message: string }): { title: string; description?: string } | null {
  const toast = cancelToast(done);
  if (role === "owner" && toast.title === "Request cancelled") return null;
  return toast;
}

/** How long a cancellation stays worth announcing to the renter or borrower who was not looking at the chat when it happened. */
export const REFUND_BANNER_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface ChatMessageForBanner {
  id: number;
  senderId?: number | null;
  createdAt: string;
  metadata?: Record<string, unknown> | null;
}

/**
 * The refund banner for the renter or borrower, when the owner cancelled a paid request: the server stores the sentence (with the
 * amounts that really went back) on the cancellation event. Shown only to the requester, never to the person who cancelled (they
 * already got it as the cancel's own answer), once per event (`shown` holds the ids already announced), and only while it is recent.
 */
export function refundBannerFromChat(
  messages: readonly ChatMessageForBanner[] | undefined,
  viewer: { id: number | undefined; isRequester: boolean },
  shown: ReadonlySet<number>,
  now: number = Date.now(),
): { messageId: number; title: string; description?: string } | null {
  if (!messages || viewer.id === undefined || !viewer.isRequester) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.metadata?.eventType !== "request_cancelled") continue;
    const banner = m.metadata.refundBanner;
    if (typeof banner !== "string" || !banner || m.senderId === viewer.id || shown.has(m.id)) return null;
    const at = Date.parse(m.createdAt);
    if (Number.isFinite(at) && now - at > REFUND_BANNER_MAX_AGE_MS) return null;
    return { messageId: m.id, ...cancelToast({ alreadyCancelled: false, message: banner }) };
  }
  return null;
}

// ── The flow, as a hook both apps use ─────────────────────────────────────────

export interface CancelContext {
  requestId: number;
  role: CancelRole;
  otherPartyName?: string | null;
  reason?: string;
}

export interface UseCancelRequestOptions {
  /** POSTs /api/requests/:id/cancel with the body and returns the parsed JSON (or throws the API error). */
  send: (requestId: number, body: CancelBody) => Promise<unknown>;
  onDone: (done: Extract<CancelAttempt, { kind: "done" }>, context: CancelContext) => void;
  onError: (message: string, failure: Extract<CancelAttempt, { kind: "failed" }>) => void;
}

/**
 * The React hooks this file needs, passed in rather than imported: this package does not depend on
 * React itself (each app does), and web and mobile must run the very same flow code.
 */
export interface ReactHooks {
  useState: (initial: any) => [any, (value: any) => void];
  useRef: (initial: any) => { current: any };
  useCallback: (fn: any, deps: readonly unknown[]) => any;
}

export interface CancelRequestApi {
  /** Send the cancel (the app has already asked the person to confirm). */
  cancel: (context: CancelContext) => Promise<void>;
  pending: boolean;
  pendingId: number | null;
}

/** Each app does `export const useCancelRequest = createUseCancelRequest(React)` once. */
export function createUseCancelRequest(react: ReactHooks) {
  return function useCancelRequest(options: UseCancelRequestOptions): CancelRequestApi {
    const [pendingId, setPendingId] = react.useState(null) as [number | null, (value: number | null) => void];
    const inFlight = react.useRef(false);
    const latest = react.useRef(options);
    latest.current = options;

    const attempt = react.useCallback(async (context: CancelContext) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setPendingId(context.requestId);
      try {
        const result = await submitCancel((body) => latest.current.send(context.requestId, body), { reason: context.reason });
        if (result.kind === "done") latest.current.onDone(result, context);
        else latest.current.onError(result.message, result);
      } finally {
        inFlight.current = false;
        setPendingId(null);
      }
    }, []) as (context: CancelContext) => Promise<void>;

    return {
      cancel: (context) => attempt(context),
      pending: pendingId !== null,
      pendingId,
    };
  };
}
