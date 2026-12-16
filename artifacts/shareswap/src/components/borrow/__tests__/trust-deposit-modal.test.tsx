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
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holds-flag.ts). The flag-off behaviour is in holds-off.test.tsx.
vi.mock("@/lib/holds-flag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

const ok = (body: unknown) => ({ json: async () => body });
const renderModal = (over: { replacementValue?: number | null; startDate?: string; endDate?: string; maxChargeAckNeeded?: boolean } = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
    <TrustDepositModal
      isOpen onClose={vi.fn()} requestType="BORROW" ownerId={1} trustScore={0} onSuccess={vi.fn()}
      request={{ id: 42, itemId: 7, deliveryMethod: "pickup", depositMethod: "in_app", startDate: over.startDate ?? "2026-12-01", endDate: over.endDate ?? "2026-12-03", maxChargeAckNeeded: over.maxChargeAckNeeded }}
      item={{ name: "Camping stove", tier: 2, replacementValue: "replacementValue" in over ? over.replacementValue : 200, shareCoinPrice: "7", photos: [] }}
    />
  </QueryClientProvider>,
);
const consentError = (processingFee: number) => Object.assign(new Error("consent"), {
  status: 409, consentRequired: true, consentEndpoint: "/api/requests/42/confirm-refundable-deposit",
  consentMessage: "Charged now. Deposit refunded after return unless there's a claim. Fee isn't refunded if you cancel.", depositAmount: 60, processingFee,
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

  it("a refundable charge pays straight from the one sheet: consent wording on it, no second sheet", async () => {
    mocks.apiRequest.mockRejectedValueOnce(consentError(2.75)).mockResolvedValueOnce(ok({ selectionState: "confirmed", nextStep: "await_handoff" }));
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-08" });
    const note = screen.getByTestId("text-deposit-hold-explainer");
    expect(note).toHaveTextContent("Charged now. Deposit refunded after return unless there's a claim. Fee isn't refunded if you cancel.");
    expect(note).not.toHaveTextContent("real, refundable charge");
    const consentText = screen.getByTestId("text-refundable-consent");
    expect(consentText).toHaveTextContent("Charged now. Deposit refunded after return unless there's a claim. Fee isn't refunded if you cancel. Learn more");
    // The charge case's Learn more opens the processing fee answer; the hold case's opens the deposit answer.
    expect(screen.getByTestId("link-hold-learn-more")).toHaveAttribute("href", "/faq#processing-fee");
    expect(screen.getByTestId("text-deposit-subline")).toHaveTextContent("Refundable charge");
    expect(screen.queryByText(/will be charged now and refunded after return/)).toBeNull();
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/42/confirm-refundable-deposit", {}));
    expect(await screen.findByTestId("row-processing-fee-charged")).toHaveTextContent("$2.75");
    expect(screen.queryByTestId("screen-refundable-deposit-consent")).toBeNull();
    expect(screen.queryByText("Confirm refundable deposit")).toBeNull();
  });

  it("a bank that insists on verification shows the extra-verification message and that nothing was charged, with no settings link (Change is on the card row), and another card can be used", async () => {
    const verification = Object.assign(new Error("verify"), { status: 402, code: "CARD_VERIFICATION_REQUIRED" });
    mocks.apiRequest
      .mockRejectedValueOnce(consentError(2.75)).mockRejectedValueOnce(verification)
      .mockRejectedValueOnce(consentError(2.75)).mockResolvedValueOnce(ok({ selectionState: "confirmed", nextStep: "await_handoff" }));
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-08" });
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    const note = await screen.findByTestId("text-card-verification-needed");
    expect(note).toHaveTextContent("Your bank needs extra verification for this card. Try a different card.");
    expect(screen.getByTestId("text-card-verification-note").textContent).toBe("You weren't charged.");
    // A charged sheet switches cards with the card row's Change, so there is no separate settings link.
    expect(screen.queryByTestId("link-card-settings")).toBeNull();
    expect(screen.queryByText("Go to card settings")).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    expect(await screen.findByTestId("row-processing-fee-charged")).toHaveTextContent("$2.75");
    expect(screen.queryByTestId("text-card-verification-needed")).toBeNull();
  });

  it("a borrower whose fee is waived is charged the deposit alone, with no second sheet", async () => {
    mocks.apiRequest.mockRejectedValueOnce(consentError(0)).mockResolvedValueOnce(ok({ selectionState: "confirmed", nextStep: "await_handoff" }));
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-08" });
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/42/confirm-refundable-deposit", {}));
    expect(screen.queryByTestId("screen-refundable-deposit-consent")).toBeNull();
    expect(screen.queryByTestId("row-processing-fee-charged")).toBeNull();
  });

  it("fallback: a 3-day borrow shown as a hold whose card cannot hold it gets its own confirmation, not a silent charge", async () => {
    mocks.apiRequest.mockRejectedValueOnce(consentError(2.75)).mockResolvedValueOnce(ok({ selectionState: "confirmed", nextStep: "await_handoff" }));
    renderModal({ startDate: "2026-12-01", endDate: "2026-12-03" });
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    expect(await screen.findByTestId("screen-refundable-deposit-consent")).toBeInTheDocument();
    expect(screen.getByText("Your card can’t hold this deposit")).toBeInTheDocument();
    expect(mocks.apiRequest).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("text-refundable-total")).toHaveTextContent("$62.75");
    fireEvent.click(screen.getByTestId("button-confirm-refundable-payment"));
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/requests/42/confirm-refundable-deposit", {}));
  });

  it("when the bank asks for card authentication the step is headed 'Verify your card', not 'Confirm refundable deposit'", async () => {
    mocks.apiRequest
      .mockRejectedValueOnce(consentError(2.75))
      .mockRejectedValueOnce(Object.assign(new Error("auth"), { status: 402, requiresAction: true, clientSecret: "pi_secret" }));
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-08" });
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    expect(await screen.findByText("Verify your card")).toBeInTheDocument();
    expect(screen.queryByText("Confirm refundable deposit")).toBeNull();
    expect(screen.queryByText("Payment Confirmation")).toBeNull();
  });

  it("quotes the deposit from the item's replacement value, not $0", () => {
    renderModal({ replacementValue: 200 });
    expect(screen.getAllByText(/\$60\.00/).length).toBeGreaterThan(0);
    expect(screen.queryByText("$0.00")).toBeNull();
    cleanup();
    renderModal({ replacementValue: null });
    expect((screen.getByTestId("button-authorize-deposit") as HTMLButtonElement).disabled).toBe(true);
  });

  it("a borrow of 4 days or more (Dec 3 to Dec 7 is 4 days) shows a refundable charge, not a hold", () => {
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-07" });
    expect(screen.getByText("Refundable charge")).toBeTruthy();
    expect(screen.getByTestId("button-authorize-deposit").textContent).toMatch(/^Pay \$\d+(\.\d\d)? fee \+ Place \$60 deposit$/);
    expect(screen.queryByTestId("text-hold-confirm-line")).toBeNull();
    expect(screen.getByText("Trust deposit")).toBeTruthy();
  });

  it("a borrow of up to 3 days shows a hold", () => {
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-05" });
    expect(screen.getByTestId("button-authorize-deposit").textContent).toBe("Authorize $60 Deposit Hold");
    const line = screen.getByTestId("text-hold-confirm-line");
    expect(line).toHaveTextContent("Not a charge. Released after return unless there's a claim. Learn more");
    expect(screen.getByTestId("link-hold-learn-more")).toHaveAttribute("href", "/faq#deposits-coverage");
    expect(screen.getByText("Trust deposit")).toBeTruthy();
    expect(screen.getByText("Authorized hold, not charged")).toBeTruthy();
    expect(screen.queryByText("Deposit hold")).toBeNull();
    expect(screen.queryByText(/one extra day|pending or temporarily/)).toBeNull();
  });

  it("shows the processing fee in the breakdown under the trust deposit for a charge, and not at all for a hold", () => {
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-08" });
    expect(screen.getByTestId("text-deposit-processing-fee").textContent).toMatch(/^\$\d+\.\d\d$/);
    expect(screen.getByText("Processing fee")).toBeTruthy();
    cleanup();
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-05" });
    expect(screen.queryByTestId("row-deposit-processing-fee")).toBeNull();
  });

  it("a hold the bank wants to verify (3D Secure) says so, with a link to card settings, and does not fall back to a charge", async () => {
    mocks.apiRequest.mockRejectedValueOnce(Object.assign(new Error("verify"), { status: 402, code: "CARD_VERIFICATION_REQUIRED" }));
    renderModal({ startDate: "2026-12-03", endDate: "2026-12-05" });
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    const box = await screen.findByTestId("text-card-verification-needed");
    expect(box).toHaveTextContent("Your bank needs extra verification for this card. Try a different card.");
    expect(screen.getByTestId("text-card-verification-note").textContent).toBe("You weren't charged.");
    expect(screen.getByTestId("link-card-settings")).toHaveAttribute("href", "/settings"); // the hold sheet has no card row to Change
    expect(screen.queryByTestId("screen-refundable-deposit-consent")).toBeNull();
    expect(mocks.apiRequest).toHaveBeenCalledTimes(1);
  });

  it("a borrow with no recorded maximum charge shows the box and checkbox, and cannot be paid until it is ticked", async () => {
    mocks.apiRequest
      .mockResolvedValueOnce(ok({ paymentIntentId: "pi_hold" }))
      .mockResolvedValueOnce(ok({ nextStep: "await_handoff" }));
    renderModal({ maxChargeAckNeeded: true });
    expect(screen.getByTestId("box-max-charge-confirm")).toHaveTextContent("Maximum Charge if Item Is Not Returned: $200");
    expect(screen.queryByTestId("text-max-charge")).toBeNull();
    const button = screen.getByTestId("button-authorize-deposit");
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(mocks.apiRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("checkbox-max-charge-confirm"));
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledTimes(2));
    // The acknowledgment goes with the payment calls, for the server to record.
    expect(mocks.apiRequest.mock.calls[0][2]).toMatchObject({ requestId: 42, replacementValueAcknowledged: true });
    expect(mocks.apiRequest.mock.calls[1][2]).toMatchObject({ replacementValueAcknowledged: true });
  });

  it("a borrow whose maximum is already recorded shows no box and sends no acknowledgment", async () => {
    mocks.apiRequest
      .mockResolvedValueOnce(ok({ paymentIntentId: "pi_hold" }))
      .mockResolvedValueOnce(ok({ nextStep: "await_handoff" }));
    renderModal();
    expect(screen.queryByTestId("box-max-charge-confirm")).toBeNull();
    expect(screen.getByTestId("text-max-charge")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("button-authorize-deposit"));
    await waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledTimes(2));
    expect(mocks.apiRequest.mock.calls[0][2]).not.toHaveProperty("replacementValueAcknowledged");
  });
});
