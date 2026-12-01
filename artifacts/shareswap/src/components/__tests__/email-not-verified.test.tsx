import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";

// The request layer fetches a CSRF token as it loads, so the fake fetch and the cookie must exist before anything is imported.
const fetchMock = vi.hoisted(() => {
  document.cookie = "x-csrf-token=abc";
  const mock = vi.fn();
  globalThis.fetch = mock as unknown as typeof fetch;
  return mock;
});

import { apiRequest, queryClient } from "@/lib/queryClient";
import { EMAIL_NOT_VERIFIED_TEXT, handleEmailNotVerified, resetEmailNotVerifiedForTests, wasJustHandled } from "@/lib/email-not-verified";
import { toast } from "@/hooks/use-toast";
import { EmailNotVerifiedSheet } from "../email-not-verified-sheet";

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const isCsrf = (url: unknown) => String(url).includes("csrf-token");

function renderSheet() {
  return render(
    <QueryClientProvider client={queryClient}>
      <EmailNotVerifiedSheet />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetEmailNotVerifiedForTests();
  fetchMock.mockReset();
});

afterEach(() => cleanup());

describe("a refusal because the email is not verified", () => {
  it("is marked handled, so the page's own toast for the same words is not shown a second time", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      isCsrf(url) ? reply(200) : reply(403, { code: "EMAIL_NOT_VERIFIED", error: "Please verify your email address to access this feature" }),
    );
    const caught = await apiRequest("POST", "/api/messages", { content: "hi" }).catch((e) => e);
    expect(caught).toMatchObject({ code: "EMAIL_NOT_VERIFIED", status: 403, handled: true });
    expect(wasJustHandled(caught.message)).toBe(true);
    expect(wasJustHandled("Something else went wrong")).toBe(false);

    const shown = toast({ title: "Could not send", description: caught.message, variant: "destructive" });
    expect(shown.id).toBe("");
    const other = toast({ title: "Could not send", description: "Something else went wrong", variant: "destructive" });
    expect(other.id).not.toBe("");
  });

  it("stops being treated as handled after a few seconds", () => {
    handleEmailNotVerified("Please verify", 1_000);
    expect(wasJustHandled("Please verify", 2_000)).toBe(true);
    expect(wasJustHandled("Please verify", 7_000)).toBe(false);
  });

  it("opens the sheet with the friendly words and a Resend verification email button", async () => {
    renderSheet();
    expect(screen.queryByTestId("email-not-verified-sheet")).toBeNull();
    act(() => handleEmailNotVerified("Please verify your email address to access this feature"));
    expect(await screen.findByTestId("email-not-verified-sheet")).toBeTruthy();
    expect(screen.getByText(EMAIL_NOT_VERIFIED_TEXT)).toBeTruthy();
    expect(EMAIL_NOT_VERIFIED_TEXT).toBe("Verify your email to do this. Check your inbox for the link.");
    expect(screen.getByRole("button", { name: "Resend verification email" })).toBeTruthy();
  });

  it("resends once, then counts down 60 seconds before it can be pressed again", async () => {
    fetchMock.mockImplementation(async (url: string) => (isCsrf(url) ? reply(200) : reply(200, { message: "Verification email sent" })));
    renderSheet();
    act(() => handleEmailNotVerified("Please verify"));
    fireEvent.click(await screen.findByRole("button", { name: "Resend verification email" }));
    const waiting = await screen.findByRole("button", { name: "Resend in 60s" });
    expect((waiting as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/auth/resend-verification")).toHaveLength(1);
  });

  it("shows the server's wait when it says the last email was only just sent", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      isCsrf(url) ? reply(200) : reply(429, { code: "VERIFICATION_RESEND_COOLDOWN", message: "We just sent you an email.", retryAfterSeconds: 42 }),
    );
    renderSheet();
    act(() => handleEmailNotVerified("Please verify"));
    fireEvent.click(await screen.findByRole("button", { name: "Resend verification email" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Resend in 42s" })).toBeTruthy());
  });
});
