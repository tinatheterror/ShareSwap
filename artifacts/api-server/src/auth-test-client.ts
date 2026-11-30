import assert from "node:assert/strict";
import app from "./app.js";
import { registerRoutes } from "./routes/routes.js";
import { ensureJobSwitchesTable, ensurePostalAreas, ensureScheduledJobRunsTable } from "./startup-migrations.js";

/** Cookie-keeping HTTP client for tests that drive the whole app (app.ts + registerRoutes) over a real socket. */
export class Client {
  private cookies = new Map<string, string>();
  private csrfToken = "";

  constructor(private readonly baseUrl: string) {}

  private async send(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("x-forwarded-proto", "https");
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await fetch(`${this.baseUrl}${path}`, { ...init, headers, redirect: "manual" });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";", 1);
      const i = pair.indexOf("=");
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return response;
  }

  get(path: string) {
    return this.send(path);
  }

  post(path: string, body: unknown = {}) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    return this.send(path, { method: "POST", headers, body: JSON.stringify(body) });
  }

  /** A multipart upload (the body is a FormData; fetch sets the boundary). */
  postForm(path: string, body: FormData) {
    const headers: Record<string, string> = {};
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    return this.send(path, { method: "POST", headers, body });
  }

  delete(path: string) {
    const headers: Record<string, string> = {};
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    return this.send(path, { method: "DELETE", headers });
  }

  /** A multipart PATCH (the edit form with photos). */
  patchForm(path: string, body: FormData) {
    const headers: Record<string, string> = {};
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    return this.send(path, { method: "PATCH", headers, body });
  }

  patch(path: string, body: unknown = {}) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    return this.send(path, { method: "PATCH", headers, body: JSON.stringify(body) });
  }

  /** The session cookies as a Cookie header, for a WebSocket handshake. */
  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async fetchCsrfToken() {
    this.csrfToken = ((await (await this.get("/api/csrf-token")).json()) as { csrfToken: string }).csrfToken;
  }
}

export async function startApp(options: Parameters<typeof registerRoutes>[1] = {}) {
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  await ensurePostalAreas();
  const server = registerRoutes(app, { startBackgroundJobs: false, ...options });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
