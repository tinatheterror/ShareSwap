import Constants from "expo-constants";
import { friendlyMessage, isNetworkFailure, networkError, parseErrorBody } from "./friendlyError";
import { EMAIL_NOT_VERIFIED_CODE, handleEmailNotVerified } from "./emailNotVerified";

const API_DOMAIN = process.env.EXPO_PUBLIC_DOMAIN?.trim();
if (!API_DOMAIN) {
  // Fail at startup rather than sending every request to https://undefined.
  throw new Error(
    "EXPO_PUBLIC_DOMAIN is not set. Set it in the EAS build profile (eas.json) or the dev environment.",
  );
}
const BASE_URL = `https://${API_DOMAIN}`;

function clientVersionHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const version = Constants.expoConfig?.version;
  const build = Constants.nativeBuildVersion;
  if (version) headers["x-app-version"] = version;
  if (build) headers["x-app-build"] = build;
  return headers;
}

// An epoch prevents requests started under an old cookie from affecting a new
// login, or repopulating private caches after they have been cleared.
let sessionEpoch = 0;
let sessionState: "unknown" | "active" | "expired" = "unknown";
const expirationListeners = new Set<() => void>();

export function setApiSession(active: boolean) {
  sessionEpoch++;
  sessionState = active ? "active" : "unknown";
  csrfToken = null;
  csrfTokenRequest = null;
}

export function onSessionExpired(listener: () => void) {
  expirationListeners.add(listener);
  return () => { expirationListeners.delete(listener); };
}

const termsListeners = new Set<() => void>();
/** Called when the server refuses a write because the current Terms are not accepted yet: the app refetches the user so the acceptance screen opens. */
export function onTermsAcceptanceRequired(listener: () => void) {
  termsListeners.add(listener);
  return () => { termsListeners.delete(listener); };
}

function sessionError() {
  return Object.assign(new Error("Your session has expired. Please sign in again."), { status: 401 });
}

function checkSessionResponse(res: Response, epoch: number, handlesSession: boolean) {
  if (!handlesSession) return;
  if (epoch !== sessionEpoch) throw sessionError();
  if (res.status === 401 && sessionState === "active") {
    sessionState = "expired";
    sessionEpoch++;
    csrfToken = null;
    csrfTokenRequest = null;
    expirationListeners.forEach((listener) => listener());
  }
}

const AUTH_PATHS = new Set([
  "/api/login", "/api/register", "/api/logout", "/api/auth/exchange-token", "/api/auth/google-reactivate", "/api/auth/email-exists",
  // Apple sign-in on iOS posts the credential here, and reactivation after it posts the token: both are how a person signs in again.
  "/api/auth/apple/native", "/api/auth/oauth-reactivate",
  "/api/auth/forgot-password", "/api/auth/reset-password",
  "/api/forgot-password", "/api/reset-password",
]);
function isPublicGet(method: string, path: string) {
  return method === "GET" && (
    /^\/api\/users\/\d+\/public-profile(?:\?|$)/.test(path) ||
    /^\/api\/items(?:\/\d+)?(?:\?|$)/.test(path) ||
    /^\/api\/(?:categories|cities|pricing-bands)(?:\?|$)/.test(path) ||
    // Asked on the sign-up page, where there is no account (and a leftover session may be cleared while the request is out).
    /^\/api\/legal\/age-config(?:\?|$)/.test(path) ||
    /^\/api\/referrals\/invite(?:\?|$)/.test(path)
  );
}
function handlesSessionFor(method: string, path: string, options?: RequestOptions) {
  return !AUTH_PATHS.has(path.split("?")[0]) && !options?.sessionProbe && !isPublicGet(method, path);
}
export interface RequestOptions {
  cache?: RequestCache;
  /** Only authentication's cookie verification may bypass an expired session. */
  sessionProbe?: boolean;
}

/** fetch that turns "Network request failed" and friends into one readable message. */
async function safeFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    throw isNetworkFailure(error) ? networkError() : error;
  }
}

async function throwIfNotOk(res: Response) {
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const parsed = parseErrorBody(text);
    // Never the raw body: a non-JSON or technical answer becomes plain text (and a 5xx a reference id).
    const msg = friendlyMessage(res.status, parsed);
    const err = new Error(msg) as Error & {
      status?: number;
      code?: string;
      required?: number;
      missing?: Record<string, unknown>;
    } & Record<string, unknown>;
    err.status = res.status;
    if (parsed?.code) err.code = parsed.code as string;
    if (parsed?.required !== undefined) err.required = parsed.required as number;
    if (parsed?.missing) err.missing = parsed.missing as Record<string, unknown>;
    // Some payment preparation responses intentionally use a non-2xx status to
    // require an explicit next step. Preserve that structured response so callers
    // can render the server-provided disclosure rather than parsing its message.
    if (parsed) Object.assign(err, parsed);
    // The server's body must not overwrite the friendly text.
    err.message = msg;
    if (err.code === "TERMS_ACCEPTANCE_REQUIRED" || err.code === "AGE_CONFIRMATION_REQUIRED") termsListeners.forEach((listener) => listener());
    // The email is not verified yet: one sheet explains it, so the screen that asked must not also pop its own alert.
    if (err.code === EMAIL_NOT_VERIFIED_CODE) {
      err.handled = true;
      handleEmailNotVerified(msg);
    }
    throw err;
  }
}

let csrfToken: string | null = null;
let csrfTokenRequest: Promise<string> | null = null;

async function fetchCsrfToken(forceRefresh = false, handlesSession = true): Promise<string> {
  if (!forceRefresh && csrfToken) return csrfToken;
  if (csrfTokenRequest) return csrfTokenRequest;

  if (forceRefresh) csrfToken = null;
  const epoch = sessionEpoch;
  const request = (async () => {
    const res = await safeFetch(`${BASE_URL}/api/csrf-token`, {
      credentials: "include",
      cache: "no-store",
    });
    checkSessionResponse(res, epoch, handlesSession);
    if (!res.ok) {
      throw new Error("Unable to verify this request. Please try again.");
    }
    const body = (await res.json().catch(() => null)) as { csrfToken?: string } | null;
    if (!body?.csrfToken) {
      throw new Error("Unable to verify this request. Please try again.");
    }
    if (epoch === sessionEpoch) csrfToken = body.csrfToken;
    return body.csrfToken;
  })();
  csrfTokenRequest = request;

  try {
    return await request;
  } finally {
    if (csrfTokenRequest === request) csrfTokenRequest = null;
  }
}

export async function apiRequest(
  method: string,
  path: string,
  data?: unknown,
  options?: RequestOptions,
): Promise<Response> {
  const handlesSession = handlesSessionFor(method, path, options);
  const epoch = sessionEpoch;
  if (handlesSession && sessionState === "expired") throw sessionError();
  const url = `${BASE_URL}${path}`;
  const isMutating =
    method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  const isFormData = data instanceof FormData;

  // Lets the server tell builds apart. A request without x-app-version is treated as a legacy client.
  const headers: Record<string, string> = clientVersionHeaders();

  if (data && !isFormData) {
    headers["Content-Type"] = "application/json";
  }

  if (isMutating) {
    headers["x-csrf-token"] = await fetchCsrfToken(false, handlesSession);
  }
  if (handlesSession && epoch !== sessionEpoch) throw sessionError();

  const res = await safeFetch(url, {
    method,
    headers,
    cache: options?.cache,
    body: isFormData
      ? (data as FormData)
      : data
        ? JSON.stringify(data)
        : undefined,
    credentials: "include",
  });
  checkSessionResponse(res, epoch, handlesSession);

  if (res.status === 403 && isMutating) {
    const body = await res.clone().text();
    if (
      body.toLowerCase().includes("csrf") ||
      body.toLowerCase().includes("token")
    ) {
      headers["x-csrf-token"] = await fetchCsrfToken(true, handlesSession);
      if (handlesSession && epoch !== sessionEpoch) throw sessionError();
      const retryRes = await safeFetch(url, {
        method,
        headers,
        body: isFormData
          ? (data as FormData)
          : data
            ? JSON.stringify(data)
            : undefined,
        credentials: "include",
      });
      checkSessionResponse(retryRes, epoch, handlesSession);
      await throwIfNotOk(retryRes);
      return retryRes;
    }
  }

  await throwIfNotOk(res);
  return res;
}

export async function apiGet<T>(
  path: string,
  options?: RequestOptions,
): Promise<T> {
  const epoch = sessionEpoch;
  const res = await apiRequest("GET", path, undefined, options);
  const body = await res.json() as T;
  if (handlesSessionFor("GET", path, options) && epoch !== sessionEpoch) throw sessionError();
  return body;
}

export async function apiPost<T>(path: string, data?: unknown): Promise<T> {
  const epoch = sessionEpoch;
  const res = await apiRequest("POST", path, data);
  const body = await res.json() as T;
  if (handlesSessionFor("POST", path) && epoch !== sessionEpoch) throw sessionError();
  return body;
}

export async function apiPatch<T>(path: string, data?: unknown): Promise<T> {
  const epoch = sessionEpoch;
  const res = await apiRequest("PATCH", path, data);
  const body = await res.json() as T;
  if (epoch !== sessionEpoch) throw sessionError();
  return body;
}

export async function apiDelete<T>(path: string): Promise<T> {
  const epoch = sessionEpoch;
  const res = await apiRequest("DELETE", path);
  const body = await res.json() as T;
  if (epoch !== sessionEpoch) throw sessionError();
  return body;
}

/** Ensure photo/avatar paths stored as "/storage/..." become full URLs. */
export function photoUrl(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  return raw.startsWith("/") ? `${BASE_URL}${raw}` : raw;
}

export { BASE_URL };
