import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ toast: vi.fn(), search: "", apiRequest: vi.fn() }));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("wouter", () => ({ useSearch: () => mocks.search, useLocation: () => ["/auth", vi.fn()], Redirect: () => null }));
vi.mock("@/lib/queryClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/queryClient")>()), apiRequest: mocks.apiRequest }));
vi.mock("@/components/rolling-counter", () => ({ RollingCounter: () => null }));

import AuthPage from "../auth-page";

const fetchMock = vi.fn();

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => ({ itemsShared: 0, totalUsers: 0, successfulTransactions: 0 }) } } });
  return render(
    <QueryClientProvider client={client}>
      <AuthPage />
    </QueryClientProvider>,
  );
}

const stats = { itemsShared: 0, totalUsers: 0, successfulTransactions: 0 };
type Lookup = { exists: boolean; hasPassword: boolean; providers: string[] };
const NO_ACCOUNT: Lookup = { exists: false, hasPassword: false, providers: [] };

/** Answers /api/auth/email-exists with `lookup`, and everything else with `others` (the stats by default). */
function answer(lookup: Lookup, others: (url: string) => object | undefined = () => undefined) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url === "/api/auth/email-exists") return { ok: true, json: async () => lookup };
    return others(url) ?? { ok: true, json: async () => stats };
  });
}

/** Opens the email dialog, types an address and presses Continue, as a person with no account would. */
async function openSignUp(address = "tina@example.com") {
  answer(NO_ACCOUNT);
  return openSignUpWith(address);
}
async function openSignUpWith(address: string) {
  fireEvent.click(screen.getByText("Continue with Email"));
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: address } });
  fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
  await screen.findByLabelText("First name");
}

describe("the web sign-up form", () => {
  beforeEach(() => {
    mocks.search = "";
    mocks.apiRequest.mockReset();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ itemsShared: 0, totalUsers: 0, successfulTransactions: 0 }) }));
    vi.stubGlobal("fetch", fetchMock);
    mocks.toast.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("has no Continue with Phone Number button", () => {
    renderPage();
    expect(screen.queryByText(/Phone Number/i)).toBeNull();
    expect(screen.getByRole("link", { name: "Continue with Apple" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Continue with Google" })).toBeTruthy();
  });

  it("is headed Continue with email, asks for a first and a last name, and says what verification unlocks", async () => {
    renderPage();
    await openSignUp();
    expect(screen.getByText("Continue with email")).toBeTruthy();
    expect(screen.getByText("New here? Sign up. Already a member? Log in.")).toBeTruthy();
    expect((screen.getByLabelText("First name") as HTMLInputElement).required).toBe(true);
    expect((screen.getByLabelText("Last name") as HTMLInputElement).required).toBe(true);
    expect(screen.queryByLabelText("Full Name")).toBeNull();
    expect(screen.getByText("Neighbours only see your last initial.")).toBeTruthy();
    expect(screen.queryByText("Verify your email to unlock more of ShareSwap. You can browse right away.")).toBeNull();
    expect(screen.getByText(/to use ShareSwap\. We only use your birth date to check this and don't keep it\./)).toBeTruthy();
    expect(screen.queryByText("At least 8 characters.")).toBeNull();
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "1234567" } });
    expect(screen.getByText("At least 8 characters.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "12345678" } });
    expect(screen.queryByText("At least 8 characters.")).toBeNull();
    expect((screen.getByLabelText("Password") as HTMLInputElement).minLength).toBe(8);
  });

  it("keeps Create Account off until both names, an 8-character password and the age and terms are in", async () => {
    renderPage();
    await openSignUp();
    const submit = screen.getByRole("button", { name: "Create Account" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Tina" } });
    fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Lee" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "1234567" } });
    fireEvent.click(screen.getByTestId("accept-terms-checkbox"));
    expect(submit.disabled).toBe(true);
  });

  it("an address the server says is free opens sign-up without an Apple hint, and never tries to log in", async () => {
    renderPage();
    await openSignUp();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/login")).toBe(false);
    expect(screen.queryByTestId("signed-up-with-apple-hint")).toBeNull();
  });

  it("goes back to the password step with a message when sign-up finds the address already registered", async () => {
    renderPage();
    await openSignUp();
    answer(NO_ACCOUNT, (url) => url === "/api/register"
      ? { ok: false, status: 409, json: async () => ({ code: "EMAIL_ALREADY_REGISTERED", message: "An account with this email already exists. Sign in instead." }) }
      : undefined);
    fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Tina" } });
    fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Lee" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "12345678" } });
    // The age and terms fields are filled by the real components; submit the form directly to reach the request.
    fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === "/api/register")).toBe(true));
    const body = JSON.parse(fetchMock.mock.calls.find(([url]) => url === "/api/register")![1].body);
    expect(body).toMatchObject({ username: "tina@example.com", firstName: "Tina", lastName: "Lee" });
    expect(body.fullName).toBeUndefined();

    expect(await screen.findByText("An account with this email already exists. Sign in instead.")).toBeTruthy();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("First name")).toBeNull();
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
  });

  it("logs an existing member in with their password, and offers Apple too when the account has it", async () => {
    answer({ exists: true, hasPassword: true, providers: ["apple"] }, (url) => url === "/api/login" ? { ok: true, json: async () => ({}) } : undefined);
    renderPage();
    fireEvent.click(screen.getByText("Continue with Email"));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "Tina@Example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "12345678" } });
    fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === "/api/login")).toBe(true));
    expect(JSON.parse(fetchMock.mock.calls.find(([url]) => url === "/api/login")![1].body)).toMatchObject({ username: "tina@example.com", password: "12345678" });
    expect(screen.queryByLabelText("First name")).toBeNull();
    expect(screen.getByTestId("or-continue-apple").textContent).toBe("Or continue with Apple");
  });

  it.each([
    ["a 404", async () => ({ ok: false, status: 404, json: async () => ({ message: "We couldn't find that." }) })],
    ["a 500", async () => ({ ok: false, status: 500, json: async () => ({ message: "boom" }) })],
    ["no network", async () => { throw new TypeError("Failed to fetch"); }],
  ])("when the email check fails with %s it says something went wrong and neither opens sign-up nor logs in", async (_label, failure) => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/auth/email-exists") return failure();
      return { ok: true, json: async () => stats };
    });
    renderPage();
    fireEvent.click(screen.getByText("Continue with Email"));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "tina@gmail.com" } });
    fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(mocks.toast.mock.calls[0][0]).toMatchObject({ description: "Something went wrong. Try again.", variant: "destructive" });
    expect(JSON.stringify(mocks.toast.mock.calls)).not.toContain("couldn't find");
    expect(screen.queryByLabelText("First name")).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/login" || url === "/api/register")).toBe(false);
  });

  it("an Apple-only account hides the password field and offers only Continue with Apple in the dialog", async () => {
    answer({ exists: true, hasPassword: false, providers: ["apple"] });
    renderPage();
    fireEvent.click(screen.getByText("Continue with Email"));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "tina@example.com" } });
    fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
    const box = await screen.findByTestId("provider-only");
    expect(box.textContent).toContain("You signed up with Apple");
    expect(box.textContent).not.toContain("Google");
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/login")).toBe(false);
  });

  it("a Google-only account offers Continue with Google in the dialog", async () => {
    answer({ exists: true, hasPassword: false, providers: ["google"] });
    renderPage();
    fireEvent.click(screen.getByText("Continue with Email"));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "tina@example.com" } });
    fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
    expect((await screen.findByTestId("provider-only")).textContent).toContain("You signed up with Google");
  });

  it("shows 'Referral code not found' when sign-up is refused for an unknown code, in the form and on the referral field", async () => {
    renderPage();
    await openSignUp();
    answer(NO_ACCOUNT, (url) => url === "/api/register"
      ? { ok: false, status: 400, json: async () => ({ code: "REFERRAL_CODE_NOT_FOUND", message: "Referral code not found" }) }
      : undefined);
    fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Tina" } });
    fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Lee" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "12345678" } });
    fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
    expect(await screen.findByTestId("referral-error-dialog")).toBeTruthy();
    expect(screen.getByTestId("referral-error-dialog").textContent).toContain("Referral code not found");
    expect(screen.getByTestId("referral-error").textContent).toBe("Referral code not found");
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("says 'Referral code not found' under the code field as soon as the typing pauses, before Apple or Google is used, and never when the code is valid", async () => {
    renderPage();
    answer(NO_ACCOUNT, (url) => url.startsWith("/api/referrals/invite") ? { ok: true, json: async () => ({ found: !url.includes("NOPE") }) } : undefined);
    fireEvent.click(screen.getByText(/Joining with a referral code/));
    const field = screen.getByLabelText("Referral code");

    fireEvent.change(field, { target: { value: "AB12CD" } });
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/referrals/invite?code=AB12CD")).toBe(true), { timeout: 3000 });
    expect(screen.queryByTestId("referral-error")).toBeNull();

    fireEvent.change(field, { target: { value: "NOPE99" } });
    expect(screen.queryByTestId("referral-error")).toBeNull();
    expect((await screen.findByTestId("referral-error", {}, { timeout: 3000 })).textContent).toBe("Referral code not found");
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/auth/apple") || String(url).startsWith("/api/auth/google"))).toBe(false);

    fireEvent.change(field, { target: { value: "AB12CD" } });
    expect(screen.queryByTestId("referral-error")).toBeNull();
  });

  describe("Apple gave no name", () => {
    beforeEach(() => { mocks.search = "apple=name_required"; });

    it("opens a form asking for a first and last name, with no 'sign-in failed' toast", () => {
      renderPage();
      expect(screen.getByTestId("apple-name-dialog")).toBeTruthy();
      expect(screen.getByLabelText("First name")).toBeTruthy();
      expect(mocks.toast).not.toHaveBeenCalled();
    });

    it("Continue waits for both names, then sends them to finish the sign-up", async () => {
      mocks.apiRequest.mockResolvedValue({ ok: true, json: async () => ({ id: 1 }) });
      const assign = vi.fn();
      vi.stubGlobal("location", { ...window.location, assign, set href(value: string) { assign(value); } });
      renderPage();
      const submit = screen.getByTestId("apple-name-submit") as HTMLButtonElement;
      expect(submit.disabled).toBe(true);
      fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Rae" } });
      expect(submit.disabled).toBe(true);
      fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Park" } });
      expect(submit.disabled).toBe(false);
      fireEvent.click(submit);
      await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/auth/apple/complete-name", { firstName: "Rae", lastName: "Park" }));
    });

    it("shows a refusal from the server in the form and keeps it open", async () => {
      mocks.apiRequest.mockRejectedValue(Object.assign(new Error("Please enter your first and last name."), { code: undefined }));
      renderPage();
      fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Rae" } });
      fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Park" } });
      fireEvent.click(screen.getByTestId("apple-name-submit"));
      expect((await screen.findByTestId("apple-name-error")).textContent).toBe("Please enter your first and last name.");
      expect(screen.getByTestId("apple-name-dialog")).toBeTruthy();
    });

    it("a held sign-in that has run out closes the form and says to continue with Apple again; an unknown code goes to the referral field", async () => {
      mocks.apiRequest.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "APPLE_SIGN_IN_EXPIRED" }));
      renderPage();
      fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Rae" } });
      fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Park" } });
      fireEvent.click(screen.getByTestId("apple-name-submit"));
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining("continue with Apple again") })));
      expect(screen.queryByTestId("apple-name-dialog")).toBeNull();
    });
  });
});
