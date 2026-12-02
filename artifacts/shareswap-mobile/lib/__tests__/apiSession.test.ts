import { apiGet, apiPost, onSessionExpired, onTermsAcceptanceRequired, setApiSession } from "../api";
import { resumeDestination } from "../sessionNavigation";

// expo-constants is untranspiled ESM in node_modules, so the node-environment unit project cannot load it.
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { version: "9.9.9" }, nativeBuildVersion: "42" },
}));

function response(status: number, body: unknown = {}): Response {
  return {
    status, ok: status >= 200 && status < 300, statusText: "",
    json: async () => body,
    text: async () => JSON.stringify(body),
    clone: () => response(status, body),
  } as Response;
}

const mockFetch = jest.fn();
let expired: jest.Mock;
let unsubscribe: () => void;
const originalFetch = global.fetch;

beforeEach(() => {
  mockFetch.mockReset();
  global.fetch = mockFetch;
  setApiSession(false);
  expired = jest.fn();
  unsubscribe = onSessionExpired(expired);
});
afterEach(() => { unsubscribe(); global.fetch = originalFetch; });

test("a first signed-out visit is not treated as expiration", async () => {
  mockFetch.mockResolvedValue(response(401));
  await expect(apiGet("/api/user")).rejects.toMatchObject({ status: 401 });
  expect(expired).not.toHaveBeenCalled();
});

test("chat expiration emits once and blocks subsequent protected polling and actions", async () => {
  setApiSession(true);
  mockFetch.mockResolvedValue(response(401));
  await Promise.allSettled([apiGet("/api/messages/2"), apiGet("/api/requests")]);
  expect(expired).toHaveBeenCalledTimes(1);
  const networkCalls = mockFetch.mock.calls.length;
  for (let i = 0; i < 4; i++) {
    await expect(apiGet("/api/messages/2")).rejects.toMatchObject({ status: 401 });
    await expect(apiGet("/api/requests")).rejects.toMatchObject({ status: 401 });
  }
  await expect(apiPost("/api/messages/2", { content: "hello" })).rejects.toMatchObject({ status: 401 });
  expect(mockFetch).toHaveBeenCalledTimes(networkCalls);
});

test("bad credentials are not a session expiration", async () => {
  setApiSession(true);
  mockFetch.mockResolvedValueOnce(response(200, { csrfToken: "test-only" }))
    .mockResolvedValueOnce(response(401, { error: "Invalid credentials" }));
  await expect(apiPost("/api/login", {})).rejects.toThrow("Invalid credentials");
  expect(expired).not.toHaveBeenCalled();
});

test("sign-in and its verification still work after expiration, then polling resumes", async () => {
  setApiSession(true);
  mockFetch.mockResolvedValueOnce(response(401));
  await expect(apiGet("/api/messages/2")).rejects.toMatchObject({ status: 401 });
  mockFetch.mockResolvedValueOnce(response(200, { csrfToken: "test-only" }))
    .mockResolvedValueOnce(response(200, { id: 1 }))
    .mockResolvedValueOnce(response(200, { id: 1 }));
  await apiPost("/api/login", {});
  await expect(apiGet("/api/user", { sessionProbe: true })).resolves.toEqual({ id: 1 });
  setApiSession(true);
  mockFetch.mockResolvedValueOnce(response(200, []));
  await expect(apiGet("/api/messages/2")).resolves.toEqual([]);
  expect(expired).toHaveBeenCalledTimes(1);
});

test("Apple sign-in and reactivation are sign-in calls: they still go out after the session expired", async () => {
  setApiSession(true);
  mockFetch.mockResolvedValueOnce(response(401));
  await expect(apiGet("/api/messages/2")).rejects.toMatchObject({ status: 401 });
  mockFetch.mockResolvedValueOnce(response(200, { csrfToken: "test-only" }))
    .mockResolvedValueOnce(response(200, { id: 1 }))
    .mockResolvedValueOnce(response(200, { id: 1 }));
  await expect(apiPost("/api/auth/apple/native", {})).resolves.toEqual({ id: 1 });
  await expect(apiPost("/api/auth/oauth-reactivate", {})).resolves.toEqual({ id: 1 });
});

test("a late 401 from the previous session cannot expire a new sign-in", async () => {
  setApiSession(true);
  let resolve!: (value: Response) => void;
  mockFetch.mockReturnValueOnce(new Promise<Response>((r) => { resolve = r; }));
  const pending = apiGet("/api/messages/2");
  setApiSession(true);
  resolve(response(401));
  await expect(pending).rejects.toMatchObject({ status: 401 });
  expect(expired).not.toHaveBeenCalled();
});

test("late JSON bodies cannot restore private query data after expiration", async () => {
  setApiSession(true);
  let resolve!: (value: unknown) => void;
  const delayed = response(200);
  delayed.json = () => new Promise((r) => { resolve = r; });
  mockFetch.mockResolvedValueOnce(delayed);
  const pending = apiGet("/api/requests");
  // Allow fetch and apiRequest to finish so JSON reading has started.
  for (let i = 0; i < 5; i++) await Promise.resolve();
  mockFetch.mockResolvedValueOnce(response(401));
  await expect(apiGet("/api/messages/2")).rejects.toMatchObject({ status: 401 });
  resolve([{ private: true }]);
  await expect(pending).rejects.toMatchObject({ status: 401 });
});

test("a 401 after CSRF refresh follows the same expiration path", async () => {
  setApiSession(true);
  mockFetch.mockResolvedValueOnce(response(200, { csrfToken: "test-only" }))
    .mockResolvedValueOnce(response(403, { error: "CSRF token invalid" }))
    .mockResolvedValueOnce(response(200, { csrfToken: "test-refresh" }))
    .mockResolvedValueOnce(response(401));
  await expect(apiPost("/api/messages/2", {})).rejects.toMatchObject({ status: 401 });
  expect(expired).toHaveBeenCalledTimes(1);
});

test("public browsing is still available after expiration", async () => {
  setApiSession(true);
  mockFetch.mockResolvedValueOnce(response(401));
  await expect(apiGet("/api/messages/2")).rejects.toMatchObject({ status: 401 });
  mockFetch.mockResolvedValueOnce(response(200, []));
  await expect(apiGet("/api/items")).resolves.toEqual([]);
});

test("only the same user can resume a safe local screen; actions are not replayed", () => {
  expect(resumeDestination("/chat/2?requestId=42", "1", 1)).toBe("/chat/2?requestId=42");
  expect(resumeDestination("/chat/2?requestId=42", "1", 3)).toBe("/(tabs)");
  for (const url of ["https://example.com", "//example.com", "/login", "/chat/2?confirmReturn=1", "/api/requests/42/return"]) {
    expect(resumeDestination(url, "1", 1)).toBe("/(tabs)");
  }
});
test("every request carries the app version and build, so the server can tell legacy clients apart", async () => {
  mockFetch.mockResolvedValue(response(200));
  await apiGet("/api/user");
  const headers = mockFetch.mock.calls[0][1].headers;
  expect(headers["x-app-version"]).toBe("9.9.9");
  expect(headers["x-app-build"]).toBe("42");
});

test("a write refused for unaccepted Terms tells the app to reload the user, so the acceptance screen opens", async () => {
  setApiSession(true);
  const needed = jest.fn();
  const stop = onTermsAcceptanceRequired(needed);
  mockFetch.mockImplementation(async (url: string) =>
    String(url).endsWith("/api/csrf-token")
      ? response(200, { csrfToken: "t" })
      : response(403, { code: "TERMS_ACCEPTANCE_REQUIRED", message: "Please accept the updated Terms of Service and Community Guidelines to continue." }),
  );
  await expect(apiPost("/api/messages", { content: "hi" })).rejects.toMatchObject({ status: 403, code: "TERMS_ACCEPTANCE_REQUIRED" });
  expect(needed).toHaveBeenCalledTimes(1);
  expect(mockFetch.mock.calls.filter(([url]) => String(url).endsWith("/api/messages"))).toHaveLength(1); // not mistaken for a CSRF failure and retried
  stop();
});

test("the sign-up page's public lookups are not thrown away when a leftover session is cleared while they are out", async () => {
  setApiSession(true);
  for (const path of ["/api/legal/age-config", "/api/referrals/invite?code=AB12CD"]) {
    mockFetch.mockImplementationOnce(async () => {
      setApiSession(false); // the app drops the old session while this request is in flight
      return response(200, { ok: path });
    });
    await expect(apiGet(path)).resolves.toEqual({ ok: path });
  }
  // A private request in the same position is still refused, so a cleared session cannot refill private data.
  setApiSession(true);
  mockFetch.mockImplementationOnce(async () => {
    setApiSession(false);
    return response(200, []);
  });
  await expect(apiGet("/api/requests")).rejects.toMatchObject({ status: 401 });
});
