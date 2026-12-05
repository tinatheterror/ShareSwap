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
// A 5-day rental at $14 a week: five days of the daily rate, before any discount.
const RENTAL_5 = 10;
const ok = (body: unknown) => ({ json: async () => body });
const renderModal = (dates: { startDate: string; endDate: string } = { startDate: "2026-12-01", endDate: "2026-12-03" }) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
    <RentalDepositModal
      isOpen onClose={vi.fn()} onSuccess={vi.fn()}
      request={{ id: 42, itemId: 7, deliveryMethod: "pickup", startDate: dates.startDate, endDate: dates.endDate }}
      item={{ name: "Camping stove", tier: 2, category: "Sports & Outdoors", replacementValue: 200, dollarsPrice: "14", securityDeposit: DEPOSIT, photos: [] }}
    />
  </QueryClientProvider>,
);
const consentError = (processingFee: number) => Object.assign(new Error("consent"), {
  status: 409, consentRequired: true, consentEndpoint: "/api/requests/42/confirm-refundable-deposit",
  consentMessage: "A deposit hold isn't available for this rental. Charged now. Deposit refunded after return unless there's a claim. Fee isn't refundable.", depositAmount: DEPOSIT, processingFee,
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

  it("fallback: a short rental whose card cannot hold the deposit gets its own confirmation with the server fee and total, then confirms", async () => {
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
    expect(confirm).toHaveTextContent(`Pay $${total}`);
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/42/confirm-refundable-deposit", {}));
  });

  it("the 5-day rule: 4 days is a hold (set up on open), 5 days is a charge (nothing is set up until Pay)", async () => {
    mocks.apiRequest.mockRejectedValue(consentError(0));
    renderModal({ startDate: "2026-12-01", endDate: "2026-12-04" });
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledTimes(1));
    cleanup();
    mocks.apiRequest.mockReset();
    renderModal({ startDate: "2026-12-01", endDate: "2026-12-05" });
    expect(await screen.findByTestId("form-rental-charge-confirm")).toBeInTheDocument();
    expect(mocks.apiRequest).not.toHaveBeenCalled();
  });

  it("a 5-day rental shows a refundable deposit with the fee on rental + deposit, and one Pay pays it with no second sheet", async () => {
    const chargedFee = processingFeeFor(TEST_BANDS, RENTAL_5 + DEPOSIT) as number;
    mocks.apiRequest.mockRejectedValueOnce(consentError(chargedFee)).mockResolvedValueOnce(ok({ selectionState: "confirmed", nextStep: "await_handoff" }));
    renderModal({ startDate: "2026-12-01", endDate: "2026-12-05" });
    expect(await screen.findByText("Security deposit")).toBeInTheDocument();
    expect(screen.getByTestId("text-rental-deposit-amount")).toHaveTextContent(`$${DEPOSIT.toFixed(2)}`);
    expect(screen.getByTestId("text-rental-deposit-charge-note")).toHaveTextContent("Refundable charge");
    expect(screen.getByTestId("text-rental-refundable-consent")).toHaveTextContent("Charged now. Deposit refunded after return unless there's a claim. Fee isn't refundable. Learn more");
    expect(screen.getByTestId("text-rental-processing-fee")).toHaveTextContent(`$${chargedFee.toFixed(2)}`);
    expect(screen.getByTestId("text-processing-fee-not-refundable")).toHaveTextContent("isn't refundable if you cancel");
    expect(screen.getByTestId("link-charge-learn-more")).toHaveAttribute("href", "/faq#deposits-coverage");
    expect(screen.getByTestId("text-rental-refundable-consent")).not.toHaveTextContent("in the same payment as your rental");
    expect(screen.queryByText("Authorized hold, not charged")).toBeNull();
    const pay = screen.getByTestId("button-pay-rental-charge");
    expect(pay).toHaveTextContent(`Pay $${(RENTAL_5 + chargedFee + DEPOSIT).toFixed(2)}`);
    fireEvent.click(pay);
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/42/confirm-refundable-deposit", {}));
    expect(mocks.apiRequest.mock.calls.map(([, path]) => path)).toEqual(["/api/rentals/create-payment-hold", "/api/requests/42/confirm-refundable-deposit"]);
    expect(screen.queryByTestId("screen-rental-refundable-deposit-consent")).toBeNull();
  });

  it("a short rental shows the hold wording, not the charge", async () => {
    mocks.apiRequest.mockResolvedValueOnce(ok({ clientSecret: "cs", hasSavedCard: true, paymentIntentId: "pi_1" }));
    renderModal();
    expect(await screen.findByText("Authorized hold, not charged")).toBeInTheDocument();
    expect(screen.getByTestId("text-hold-confirm-line")).toHaveTextContent("Not a charge. Released after return unless there's a claim. Learn more");
    expect(screen.getByTestId("link-hold-learn-more")).toHaveAttribute("href", "/faq#deposits-coverage");
    expect(screen.queryByText(/one extra day|pending or temporarily/)).toBeNull();
    expect(screen.queryByText("Refundable deposit")).toBeNull();
    expect(screen.getByText("Security deposit")).toBeInTheDocument();
  });
});
