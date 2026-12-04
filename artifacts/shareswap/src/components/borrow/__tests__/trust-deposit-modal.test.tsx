import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BANDS } from "@/lib/test-bands";

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/lib/pricing-bands", async () => ({ ...(await vi.importActual<object>("@/lib/pricing-bands")), usePricingBands: () => TEST_BANDS }));
vi.mock("@/lib/stripe-client", () => ({ getStripePromise: () => null }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: unknown }) => children,
  PaymentElement: () => null,
  useStripe: () => null,
  useElements: () => null,
}));

import { TrustDepositModal } from "../trust-deposit-modal";

const ok = (body: unknown) => ({ json: async () => body });
const renderModal = (over: { replacementValue?: number | null; startDate?: string; endDate?: string } = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
    <TrustDepositModal
      isOpen onClose={vi.fn()} requestType="BORROW" ownerId={1} trustScore={0} onSuccess={vi.fn()}
      request={{ id: 42, itemId: 7, deliveryMethod: "pickup", depositMethod: "in_app", startDate: over.startDate ?? "2026-12-01", endDate: over.endDate ?? "2026-12-03" }}
      item={{ name: "Camping stove", tier: 2, replacementValue: "replacementValue" in over ? over.replacementValue : 200, shareCoinPrice: "7", photos: [] }}
    />
  </QueryClientProvider>,
);
const consentError = (processingFee: number) => Object.assign(new Error("consent"), {
  status: 409, consentRequired: true, consentEndpoint: "/api/requests/42/confirm-refundable-deposit",
  consentMessage: "Borrows of 5 days or more use a refundable charge instead of a deposit hold.", depositAmount: 60, processingFee,
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("TrustDepositModal: the borrow deposit and its processing fee", () => {
  it("a held deposit shows no fee, places only the hold, and sends no fee to the server", async () => {
    mocks.apiRequest
      .mockResolvedValueOnce(ok({ paymentIntentId: "pi_hold" })) // create-deposit-hold
      .mockResolvedValueOnce(ok({ nextStep: "await_handoff" })); // pay-deposit
    renderModal();
    expect(screen.queryByText(/Platform fee/)).toBeNull();
    expect(screen.queryByText(/free/i)).toBeNull();
    const button = screen.getByTestId("button-authorize-deposit");
    expect(button).toHaveTextContent("Authorize $60 Deposit Hold");
    expect(button.textContent).not.toMatch(/\+|Pay /);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledTimes(2));
    expect(mocks.apiRequest.mock.calls.map(([, path]) => path)).toEqual(["/api/stripe/create-deposit-hold", "/api/requests/42/pay-deposit"]);
    const payBody = mocks.apiRequest.mock.calls[1][2];
    for (const key of ["processingFee", "totalAmount", "platformFeeChargeId"]) expect(payBody).not.toHaveProperty(key);
    expect(payBody.depositAmount).toBe(60);
  });

  it("a refundable charge shows the server's fee and the total charged now, and confirms at that total", async () => {
    mocks.apiRequest.mockRejectedValueOnce(consentError(2.75)).mockResolvedValueOnce(ok({ selectionState: "confirmed", nextStep: "await_handoff" }));
    renderModal();
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    expect(await screen.findByTestId("screen-refundable-deposit-consent")).toBeInTheDocument();
    expect(screen.getByTestId("text-refundable-consent-message")).toHaveTextContent("Borrows of 5 days or more use a refundable charge");
    expect(screen.getByTestId("text-refundable-processing-fee")).toHaveTextContent("$2.75");
    expect(screen.getByTestId("text-refundable-total")).toHaveTextContent("$62.75");
    const confirm = screen.getByTestId("button-confirm-refundable-payment");
    expect(confirm).toHaveTextContent("Confirm refundable payment of $62.75");
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/42/confirm-refundable-deposit", {}));
    expect(await screen.findByTestId("row-processing-fee-charged")).toHaveTextContent("$2.75");
  });

  it("a borrower whose fee is waived sees the deposit alone, with no fee rows", async () => {
    mocks.apiRequest.mockRejectedValueOnce(consentError(0));
    renderModal();
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    expect(await screen.findByTestId("screen-refundable-deposit-consent")).toBeInTheDocument();
    expect(screen.queryByTestId("breakdown-refundable-fee")).toBeNull();
    expect(screen.getByTestId("button-confirm-refundable-payment")).toHaveTextContent("Confirm refundable payment of $60.00");
  });

  it("quotes the deposit from the item's replacement value, not $0", () => {
    renderModal({ replacementValue: 200 });
    expect(screen.getAllByText(/\$60\.00/).length).toBeGreaterThan(0);
    expect(screen.queryByText("$0.00")).toBeNull();
    cleanup();
    renderModal({ replacementValue: null });
    expect((screen.getByTestId("button-authorize-deposit") as HTMLButtonElement).disabled).toBe(true);
  });

  it("a 5-day or longer borrow (Dec 3-8) shows a refundable charge, not a hold", () => {
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-08" });
    expect(screen.getAllByText(/refundable charge/).length).toBeGreaterThan(0);
    expect(screen.getByTestId("button-authorize-deposit").textContent).toMatch(/^Pay \$\d+(\.\d\d)? fee \+ Place \$60 deposit$/);
    expect(screen.queryByText(/deposit hold, not a charge/)).toBeNull();
  });

  it("a borrow of up to 4 days still shows a hold", () => {
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-06" });
    expect(screen.getByTestId("button-authorize-deposit").textContent).toBe("Authorize $60 Deposit Hold");
    expect(screen.getByText(/deposit hold, not a charge/)).toBeTruthy();
  });

});
