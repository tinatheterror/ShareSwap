import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The two halves of full verification point at each other: an approved ID without a card asks for the card, and the card page asks for a missing ID.

const mocks = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("wouter", () => ({ useLocation: () => ["/x", mocks.navigate], Link: ({ children, ...p }: any) => <a {...p}>{children}</a> }));
vi.mock("@/components/shared/navbar", () => ({ Navbar: () => null }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: vi.fn(), queryClient: { invalidateQueries: vi.fn() } }));

import VerificationPage from "../verification-page";
import PaymentMethodsPage from "../payment-methods-page";

const consent = { version: "v", notice: "n", checkboxLabel: "c", policyPath: "/p", consented: true, consentedAt: null };
const idStatus = (status: string) => ({ status, legalFullName: "Pat Neighbour", submittedAt: "2026-03-10T00:00:00Z", verifiedAt: "2026-03-10T00:00:00Z", failureReason: null });
const card = (has: boolean, status: string = has ? "verified" : "missing") => ({ hasPaymentMethod: has, status, paymentMethod: has ? { last4: "4242", brand: "visa", expMonth: 1, expYear: 2030, addedAt: "2026-11-29" } : null });

function renderPage(page: React.ReactElement, data: { id: string; card: ReturnType<typeof card> }) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) =>
          queryKey[0] === "/api/biometric-consent" ? consent : queryKey[0] === "/api/payment-method" ? data.card : queryKey[0] === "/api/verification-status" ? idStatus(data.id) : {},
      },
    },
  });
  return render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
}

beforeEach(() => mocks.navigate.mockClear());
afterEach(cleanup);

describe("Identity Verification page, ID approved", () => {
  it("asks for the card when none is on file, and Add Payment opens Payment Methods", async () => {
    renderPage(<VerificationPage />, { id: "verified", card: card(false) });
    expect(await screen.findByTestId("verify-add-payment")).toBeTruthy();
    expect(screen.queryByTestId("verify-complete")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Add Payment/ }));
    expect(mocks.navigate).toHaveBeenCalledWith("/payment-methods");
  });

  it("asks for nothing more once the card is on file", async () => {
    renderPage(<VerificationPage />, { id: "verified", card: card(true) });
    await screen.findByText("Identity Verified");
    expect(screen.queryByTestId("verify-add-payment")).toBeNull();
    expect(screen.queryByTestId("verify-complete")).toBeNull();
  });
});

describe("Payment Methods page", () => {
  it("asks for a missing ID and Verify ID opens the verification page", async () => {
    renderPage(<PaymentMethodsPage />, { id: "unverified", card: card(true) });
    expect(await screen.findByText("Verify your ID")).toBeTruthy();
    fireEvent.click(screen.getByTestId("verify-id-button"));
    expect(mocks.navigate).toHaveBeenCalledWith("/verification");
  });

  it("says nothing about the ID while it is under review", async () => {
    renderPage(<PaymentMethodsPage />, { id: "pending", card: card(true) });
    await screen.findByText(/payment provider|stored securely by Stripe/);
    expect(screen.queryByTestId("verify-id-card")).toBeNull();
  });

  it("says nothing about the ID once it is approved", async () => {
    renderPage(<PaymentMethodsPage />, { id: "verified", card: card(true) });
    await screen.findByText(/payment provider|stored securely by Stripe/);
    expect(screen.queryByTestId("verify-id-card")).toBeNull();
  });
});

describe("an expired card", () => {
  it("shows an Expired tag on Payment Methods, with Update payment method beside it", async () => {
    renderPage(<PaymentMethodsPage />, { id: "verified", card: card(true, "expired") });
    expect(await screen.findByText("Expired")).toBeTruthy();
    expect(screen.getAllByText(/Update payment method/).length).toBeGreaterThan(0);
    expect(screen.queryByText("Needs update")).toBeNull();
  });
});
