import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BANDS } from "@/lib/test-bands";
import { processingFeeFor } from "@/lib/pricing-bands";
import { calculateRentalPrice } from "@/lib/rental-calculator";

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
const renderModal = (dates: { startDate: string; endDate: string } = { startDate: "2026-12-01", endDate: "2026-12-04" }) => render(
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
  consentMessage: "Charged now. Deposit refunded after return unless there's a claim. Fee isn't refunded if you cancel.", depositAmount: DEPOSIT, processingFee,
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("RentalDepositModal: the processing fee is on what is actually charged", () => {
  it("a rental of any length is one charge: the fee is on rental + deposit, and nothing is set up until Pay", async () => {
    const chargedFee = processingFeeFor(TEST_BANDS, RENTAL + DEPOSIT) as number;
    mocks.apiRequest.mockRejectedValueOnce(consentError(chargedFee)).mockResolvedValueOnce(ok({ selectionState: "confirmed", nextStep: "await_handoff" }));
    renderModal(); // 3 days
    expect(await screen.findByTestId("form-rental-charge-confirm")).toBeInTheDocument();
    expect(mocks.apiRequest).not.toHaveBeenCalled();
    expect(screen.getByTestId("text-rental-deposit-note")).toHaveTextContent("Refunded after a normal return");
    expect(screen.queryByText("Authorized hold, not charged")).toBeNull();
    const pay = screen.getByTestId("button-pay-rental-charge");
    expect(pay).toHaveTextContent(`Pay $${(RENTAL + chargedFee + DEPOSIT).toFixed(2)}`);
    fireEvent.click(pay);
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/42/confirm-refundable-deposit", {}));
    const body = mocks.apiRequest.mock.calls[0][2];
    expect(body.rentalAmount).toBe(RENTAL);
    expect(body.processingFee).toBe(chargedFee);
    expect(body.processingFee).toBeGreaterThan(processingFeeFor(TEST_BANDS, RENTAL) as number);
  });

  it("every rental is a charge, 1 day or 5: nothing is set up on open", async () => {
    for (const endDate of ["2026-12-01", "2026-12-04", "2026-12-05", "2026-12-06"]) {
      renderModal({ startDate: "2026-12-01", endDate });
      expect(await screen.findByTestId("form-rental-charge-confirm"), endDate).toBeInTheDocument();
      expect(mocks.apiRequest).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("a 5-day rental shows a refundable deposit with the fee on rental + deposit, and one Pay pays it with no second sheet", async () => {
    const chargedFee = processingFeeFor(TEST_BANDS, RENTAL_5 + DEPOSIT) as number;
    mocks.apiRequest.mockRejectedValueOnce(consentError(chargedFee)).mockResolvedValueOnce(ok({ selectionState: "confirmed", nextStep: "await_handoff" }));
    renderModal({ startDate: "2026-12-01", endDate: "2026-12-06" }); // 5 days: return minus start
    expect(await screen.findByText("Security deposit")).toBeInTheDocument();
    expect(screen.getByTestId("text-rental-deposit-amount")).toHaveTextContent(`$${DEPOSIT.toFixed(2)}`);
    expect(screen.getByTestId("text-rental-deposit-note")).toHaveTextContent("Refunded after a normal return");
    expect(screen.getByTestId("text-rental-charged-now-note")).toHaveTextContent("Charged now. Only the security deposit is refunded after a normal return.");
    expect(screen.getByTestId("text-rental-processing-fee")).toHaveTextContent(`$${chargedFee.toFixed(2)}`);
    expect(screen.getByTestId("text-rental-fee-note").textContent).toBe("Kept if you cancel");
    // The duplicate notes and the blue info box are gone.
    for (const gone of ["Learn more", "Refundable charge", "isn't refundable if you cancel", "Deposit refunded after return unless there's a claim", "Charged today"]) expect(document.body.textContent).not.toContain(gone);
    expect(screen.queryByTestId("text-rental-refundable-consent")).toBeNull();
    expect(screen.queryByTestId("link-charge-learn-more")).toBeNull();
    expect(screen.queryByText("Authorized hold, not charged")).toBeNull();
    const pay = screen.getByTestId("button-pay-rental-charge");
    expect(pay).toHaveTextContent(`Pay $${(RENTAL_5 + chargedFee + DEPOSIT).toFixed(2)}`);
    fireEvent.click(pay);
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/42/confirm-refundable-deposit", {}));
    expect(mocks.apiRequest.mock.calls.map(([, path]) => path)).toEqual(["/api/rentals/create-payment-hold", "/api/requests/42/confirm-refundable-deposit"]);
    expect(screen.queryByTestId("screen-rental-refundable-deposit-consent")).toBeNull();
  });

  it("a short rental shows the charge wording, never the hold's", async () => {
    renderModal();
    expect(await screen.findByTestId("text-rental-charged-now-note")).toHaveTextContent("Charged now. Only the security deposit is refunded after a normal return.");
    expect(screen.queryByTestId("text-hold-confirm-line")).toBeNull();
    expect(screen.queryByText("Authorized hold, not charged")).toBeNull();
    expect(screen.queryByText(/Plus a separate/)).toBeNull();
    expect(screen.getByText("Security deposit")).toBeInTheDocument();
  });
});

describe("RentalDepositModal: the breakdown order", () => {
  it("has the confirm-your-borrow heading: a small label, then the item's name", async () => {
    renderModal();
    await screen.findByTestId("form-rental-charge-confirm");
    const label = screen.getByTestId("text-rental-confirm-label");
    expect(label).toHaveTextContent("Confirm your rental");
    // The credit card icon is in front of the label's words.
    const icon = screen.getByTestId("icon-rental-confirm");
    expect(label.contains(icon)).toBe(true);
    expect(label.firstElementChild).toBe(icon);
    expect(label.className).toContain("uppercase");
    expect(label.className).toContain("text-teal-500");
    expect(screen.getByTestId("text-rental-item-name")).toHaveTextContent("Camping stove");
    expect(screen.getByTestId("text-rental-item-name").className).toContain("font-bold");
    expect(document.body.textContent).not.toContain("Confirm Your Rental");
    expect(document.body.textContent).not.toContain("Renting Camping stove");
    expect(label.compareDocumentPosition(screen.getByTestId("text-rental-item-name")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("has no \"Maximum charge if not returned\" line (the mobile rental sheet has none either)", async () => {
    renderModal();
    await screen.findByTestId("form-rental-charge-confirm");
    expect(screen.queryByTestId("text-max-charge")).toBeNull();
    expect(document.body.textContent).not.toContain("Maximum charge if not returned");
  });

  it("runs rental, security deposit, processing fee, total, then the one charged-now line", async () => {
    const fee = processingFeeFor(TEST_BANDS, RENTAL + DEPOSIT) as number;
    renderModal();
    await screen.findByTestId("form-rental-charge-confirm");
    const text = document.body.textContent ?? "";
    const order = ["Rental (3 days", "Security deposit", "Refunded after a normal return", "Processing fee", "Kept if you cancel", "Total", "Charged now. Only the security deposit is refunded after a normal return."].map((label) => text.indexOf(label));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).not.toContain("Rental total"); // no discount at 3 days
    expect(screen.getByTestId("text-rental-total")).toHaveTextContent(`$${(RENTAL + DEPOSIT + fee).toFixed(2)}`);
  });

  it("shows Rental total only when a discount applies, between the discount and the security deposit", async () => {
    const rental = calculateRentalPrice(14, 14, TEST_BANDS)!;
    expect(rental.discountPct).toBeGreaterThan(0);
    renderModal({ startDate: "2026-12-01", endDate: "2026-12-15" });
    await screen.findByTestId("form-rental-charge-confirm");
    expect(screen.getByTestId("text-rental-total-after-discount")).toHaveTextContent(`$${rental.total.toFixed(2)}`);
    const text = document.body.textContent ?? "";
    const order = ["Rental (14 days", "10% off", "Rental total", "Security deposit", "Processing fee", "Total"].map((label) => text.indexOf(label));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe("RentalDepositModal: the charged sheet's card row and a declined card", () => {
  it("shows the card in use above the Pay button, and a decline says 'You weren't charged.' with no hold wording", async () => {
    const chargedFee = processingFeeFor(TEST_BANDS, RENTAL + DEPOSIT) as number;
    const declined = Object.assign(new Error("declined"), { status: 402, code: "card_declined" });
    mocks.apiRequest.mockRejectedValueOnce(consentError(chargedFee)).mockRejectedValueOnce(declined);
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
    qc.setQueryData(["/api/payment-method"], { hasPaymentMethod: true, paymentMethod: { brand: "visa", last4: "0341" } });
    render(
      <QueryClientProvider client={qc}>
        <RentalDepositModal
          isOpen onClose={vi.fn()} onSuccess={vi.fn()}
          request={{ id: 42, itemId: 7, deliveryMethod: "pickup", startDate: "2026-12-01", endDate: "2026-12-04" }}
          item={{ name: "Camping stove", tier: 2, category: "Sports & Outdoors", replacementValue: 200, dollarsPrice: "14", securityDeposit: DEPOSIT, photos: [] }}
        />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("text-charge-card")).toHaveTextContent("Visa •••• 0341");
    const pay = screen.getByTestId("button-pay-rental-charge");
    expect(screen.getByTestId("row-charge-card").compareDocumentPosition(pay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(pay);
    const box = await screen.findByTestId("text-deposit-decline-error");
    expect(box).toHaveTextContent("Your card was declined. Try another card or contact your bank.");
    expect(screen.getByTestId("text-deposit-decline-note").textContent).toBe("You weren't charged.");
    expect(box.textContent ?? "").not.toMatch(/\bhold\b/i);
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(screen.getByTestId("button-pay-rental-charge")).toBeEnabled();
  });
});
