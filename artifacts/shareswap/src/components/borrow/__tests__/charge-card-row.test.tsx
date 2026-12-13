import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_BANDS } from "@/lib/test-bands";

// The charged deposit confirm sheet (a borrow here; the rental sheet shares the row and the decline note): the card the charge goes on, a Change
// link that comes back to the sheet, and a decline that says "You weren't charged." with no hold wording (holds are off as shipped).

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn(), toast: vi.fn(), navigate: vi.fn(), user: { id: 1 } as any }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("wouter", () => ({ useLocation: () => ["/", mocks.navigate], Link: ({ children, ...props }: any) => <a {...props}>{children}</a> }));
vi.mock("@/lib/pricing-bands", async () => ({ ...(await vi.importActual<object>("@/lib/pricing-bands")), usePricingBands: () => TEST_BANDS }));
vi.mock("@/lib/stripe-client", () => ({ getStripePromise: () => null }));
vi.mock("@stripe/react-stripe-js", () => ({ Elements: ({ children }: { children: unknown }) => children, PaymentElement: () => null, useStripe: () => null, useElements: () => null }));

import { cardLabel, forgetDepositSheet, peekDepositSheet } from "@/lib/charge-card";
import { TrustDepositModal } from "../trust-deposit-modal";

const HOLD_WORDING = /\bhold\b/i;

function renderSheet(onClose = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
  qc.setQueryData(["/api/payment-method"], { hasPaymentMethod: true, paymentMethod: { brand: "visa", last4: "0341" } });
  render(
    <QueryClientProvider client={qc}>
      <TrustDepositModal
        isOpen onClose={onClose} requestType="BORROW" ownerId={1} trustScore={0} onSuccess={vi.fn()}
        request={{ id: 42, itemId: 7, deliveryMethod: "pickup", depositMethod: "in_app", startDate: "2026-12-03", endDate: "2026-12-05" }}
        item={{ name: "Camping stove", tier: 2, replacementValue: 200, shareCoinPrice: "7", photos: [] }}
      />
    </QueryClientProvider>,
  );
  return onClose;
}

beforeEach(() => { forgetDepositSheet(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); forgetDepositSheet(); });

describe("card label", () => {
  it("names the brand and the last four digits", () => {
    expect(cardLabel("visa", "0341")).toBe("Visa •••• 0341");
    expect(cardLabel("mastercard", "4444")).toBe("Mastercard •••• 4444");
    expect(cardLabel("amex", "0005")).toBe("American Express •••• 0005");
    expect(cardLabel("somebrand", "1111")).toBe("Somebrand •••• 1111");
    expect(cardLabel(null, "1111")).toBe("Card •••• 1111");
    expect(cardLabel("visa", null)).toBeNull();
  });
});

describe("charged deposit confirm sheet", () => {
  it("shows the card being used above the pay button", () => {
    renderSheet();
    const row = screen.getByTestId("row-charge-card");
    expect(screen.getByTestId("text-charge-card")).toHaveTextContent("Visa •••• 0341");
    const button = screen.getByTestId("button-authorize-deposit");
    expect(row.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Change closes the sheet, remembers it, and opens the card page", () => {
    const onClose = renderSheet();
    fireEvent.click(screen.getByTestId("link-change-card"));
    expect(onClose).toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith("/payment-methods");
    expect(peekDepositSheet()).toEqual({ requestId: 42, sheet: "borrow" });
  });

  it("a declined card: the reason, then \"You weren't charged.\", with no hold wording and no toast", async () => {
    mocks.apiRequest.mockRejectedValue({ status: 402, code: "card_declined", error: "declined" });
    renderSheet();
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    const box = await screen.findByTestId("text-deposit-decline-error");
    expect(box).toHaveTextContent("Your card was declined. Try another card or contact your bank.");
    expect(screen.getByTestId("text-deposit-decline-note").textContent).toBe("You weren't charged.");
    expect(box.textContent ?? "").not.toMatch(HOLD_WORDING);
    expect(mocks.toast).not.toHaveBeenCalled();
    // The card row and the pay button are still there for another try with another card.
    expect(screen.getByTestId("link-change-card")).toBeTruthy();
    await waitFor(() => expect((screen.getByTestId("button-authorize-deposit") as HTMLButtonElement).disabled).toBe(false));
  });

  it("the failure when the server sends no message does not mention a hold", async () => {
    mocks.apiRequest.mockResolvedValue({ json: async () => ({}) });
    renderSheet();
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    const box = await screen.findByTestId("text-deposit-decline-error");
    expect(box.textContent ?? "").not.toMatch(HOLD_WORDING);
    expect(screen.getByTestId("text-deposit-decline-note")).toHaveTextContent("You weren't charged.");
  });
});
