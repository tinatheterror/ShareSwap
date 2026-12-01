import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ toast: vi.fn() }));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("wouter", () => ({ useSearch: () => "", useLocation: () => ["/auth", vi.fn()], Redirect: () => null }));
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

function openSignUp() {
  fireEvent.click(screen.getByText("Continue with Email"));
  fireEvent.click(screen.getByText("New here? Create an account"));
}

describe("the web sign-up form", () => {
  beforeEach(() => {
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

  it("is headed Create your account, asks for a first and a last name, and says what verification unlocks", () => {
    renderPage();
    openSignUp();
    expect(screen.getByText("Create your account")).toBeTruthy();
    expect((screen.getByLabelText("First name") as HTMLInputElement).required).toBe(true);
    expect((screen.getByLabelText("Last name") as HTMLInputElement).required).toBe(true);
    expect(screen.queryByLabelText("Full Name")).toBeNull();
    expect(screen.getByText("Only your last initial is shown to neighbours.")).toBeTruthy();
    expect(screen.getByText("Verify your email to list, message or request items. You can browse right away.")).toBeTruthy();
    expect(screen.getByText("At least 8 characters.")).toBeTruthy();
    expect((screen.getByLabelText("Password") as HTMLInputElement).minLength).toBe(8);
  });

  it("keeps Create Account off until both names, an 8-character password and the age and terms are in", () => {
    renderPage();
    openSignUp();
    const submit = screen.getByRole("button", { name: "Create Account" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Tina" } });
    fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Lee" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "1234567" } });
    fireEvent.click(screen.getByTestId("accept-terms-checkbox"));
    expect(submit.disabled).toBe(true);
  });

  it("says an address that already has an account should sign in, with a Sign in button", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/register") {
        return { ok: false, status: 409, json: async () => ({ code: "EMAIL_ALREADY_REGISTERED", message: "An account with this email already exists. Sign in instead." }) };
      }
      return { ok: true, json: async () => ({ itemsShared: 0, totalUsers: 0, successfulTransactions: 0 }) };
    });
    renderPage();
    openSignUp();
    fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Tina" } });
    fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Lee" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "tina@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "12345678" } });
    // The age and terms fields are filled by the real components; submit the form directly to reach the request.
    fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === "/api/register")).toBe(true));
    const call = fetchMock.mock.calls.find(([url]) => url === "/api/register")!;
    const body = JSON.parse(call[1].body);
    expect(body).toMatchObject({ username: "tina@example.com", firstName: "Tina", lastName: "Lee" });
    expect(body.fullName).toBeUndefined();

    expect(await screen.findByText("An account with this email already exists. Sign in instead.")).toBeTruthy();
    expect(mocks.toast).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByText("Sign in with Email")).toBeTruthy();
  });

  it("shows 'Referral code not found' when sign-up is refused for an unknown code, in the form and on the referral field", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/register") {
        return { ok: false, status: 400, json: async () => ({ code: "REFERRAL_CODE_NOT_FOUND", message: "Referral code not found" }) };
      }
      return { ok: true, json: async () => ({ itemsShared: 0, totalUsers: 0, successfulTransactions: 0 }) };
    });
    renderPage();
    openSignUp();
    fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Tina" } });
    fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Lee" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "tina@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "12345678" } });
    fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
    expect(await screen.findByTestId("referral-error-dialog")).toBeTruthy();
    expect(screen.getByTestId("referral-error-dialog").textContent).toContain("Referral code not found");
    expect(screen.getByTestId("referral-error").textContent).toBe("Referral code not found");
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});
