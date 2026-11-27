import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BANDS } from "@/lib/test-bands";
import { processingFeeFor } from "@/lib/pricing-bands";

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

import { RentalDepositModal } from "../rental-deposit-modal";

// A 3-day rental at $14 a week is $6.00, for an item whose owner set a $70 deposit.
const RENTAL = 6;
const DEPOSIT = 70;
const ok = (body: unknown) => ({ json: async () => body });
const renderModal = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
    <RentalDepositModal
      isOpen onClose={vi.fn()} onSuccess={vi.fn()}
      request={{ id: 42, itemId: 7, deliveryMethod: "pickup", startDate: "2026-12-01", endDate: "2026-12-03" }}
      item={{ name: "Camping stove", tier: 2, category: "Sports & Outdoors", replacementValue: 200, dollarsPrice: "14", securityDeposit: DEPOSIT, photos: [] }}
    />
  </QueryClientProvider>,
);
const consentError = (processingFee: number) => Object.assign(new Error("consent"), {
  status: 409, consentRequired: true, consentEndpoint: "/api/requests/42/confirm-refundable-deposit",
  consentMessage: "A deposit hold isn't available for this rental.", depositAmount: DEPOSIT, processingFee,
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("RentalDepositModal: the processing fee is on what is actually charged", () => {
  it("asks for the hold with the fee on the rental alone", async () => {
    mocks.apiRequest.mockRejectedValueOnce(consentError(0));
    renderModal();
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledTimes(1));
    const body = mocks.apiRequest.mock.calls[0][2];
    expect(body.rentalAmount).toBe(RENTAL);
    expect(body.processingFee).toBe(processingFeeFor(TEST_BANDS, RENTAL));
    expect(body.processingFee).toBeLessThan(processingFeeFor(TEST_BANDS, RENTAL + DEPOSIT) as number);
  });

  it("a deposit that has to be charged shows the server's higher fee and the total charged now, then confirms", async () => {
    const chargedFee = processingFeeFor(TEST_BANDS, RENTAL + DEPOSIT) as number;
    mocks.apiRequest.mockRejectedValueOnce(consentError(chargedFee)).mockResolvedValueOnce(ok({ selectionState: "confirmed", nextStep: "await_handoff" }));
    renderModal();
    expect(await screen.findByTestId("screen-rental-refundable-deposit-consent")).toBeInTheDocument();
    expect(screen.getByTestId("text-rental-refundable-rental")).toHaveTextContent(`$${RENTAL.toFixed(2)}`);
    expect(screen.getByTestId("text-rental-refundable-processing-fee")).toHaveTextContent(`$${chargedFee.toFixed(2)}`);
    const total = (DEPOSIT + RENTAL + chargedFee).toFixed(2);
    expect(screen.getByTestId("text-rental-refundable-total")).toHaveTextContent(`$${total}`);
    expect(screen.getByTestId("text-processing-fee-not-refundable-consent")).toHaveTextContent("The processing fee isn't refundable if you cancel.");
    const confirm = screen.getByTestId("button-confirm-rental-refundable-payment");
    expect(confirm).toHaveTextContent(`Confirm payment of $${total}`);
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/42/confirm-refundable-deposit", {}));
  });
});
