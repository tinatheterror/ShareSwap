import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BANDS } from "@/lib/test-bands";

// HOLDS_ENABLED is false for launch (lib/holds-flag.ts): every in-app trust deposit is a refundable charge plus the processing fee. This file runs
// with the switch as shipped (nothing mocks it); the files that test the hold wording mock it on.

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn(), toast: vi.fn(), user: { id: 1 } as any }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("wouter", () => ({ useLocation: () => ["/faq", vi.fn()], Link: ({ children, ...props }: any) => <a {...props}>{children}</a> }));
vi.mock("@/components/shared/navbar", () => ({ Navbar: () => null }));
vi.mock("@/lib/pricing-bands", async () => ({ ...(await vi.importActual<object>("@/lib/pricing-bands")), usePricingBands: () => TEST_BANDS }));
vi.mock("@/lib/stripe-client", () => ({ getStripePromise: () => null }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: unknown }) => children,
  PaymentElement: () => null,
  useStripe: () => null,
  useElements: () => null,
}));

import { HOLDS_ENABLED } from "@/lib/holds-flag";
import { borrowDepositFee, borrowDepositMode } from "@/lib/pricing-bands";
import { holdReleasedBody, holdReleasedTitle } from "@/lib/deposit-copy";
import { TrustDepositModal } from "../trust-deposit-modal";
import FAQPage from "@/pages/faq-page";

const HOLD_ONLY = /Authorized hold, not charged|Not a charge\. Released after return|Deposit hold released|can.t hold this deposit|Authorize \$\d+ Deposit Hold/i;

const renderModal = (startDate: string, endDate: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
    <TrustDepositModal
      isOpen onClose={vi.fn()} requestType="BORROW" ownerId={1} trustScore={0} onSuccess={vi.fn()}
      request={{ id: 42, itemId: 7, deliveryMethod: "pickup", depositMethod: "in_app", startDate, endDate }}
      item={{ name: "Camping stove", tier: 2, replacementValue: 200, shareCoinPrice: "7", photos: [] }}
    />
  </QueryClientProvider>,
);

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("with holds off, every in-app deposit is a refundable charge with the fee", () => {
  it("the switch ships off, and no borrow length is a hold", () => {
    expect(HOLDS_ENABLED).toBe(false);
    for (const days of [1, 2, 3, 4, 10]) expect(borrowDepositMode(TEST_BANDS, days)).toBe("refundable_charge");
    expect(borrowDepositMode(null, 2)).toBeNull();
  });

  it("a 1 to 3 day borrow carries the same fee as a long one ($120 deposit: $4.90)", () => {
    for (const days of [1, 2, 3, 5]) expect(borrowDepositFee(TEST_BANDS, 120, days)).toBe(4.9);
  });

  it("a deposit is shown as refunded, not as a hold released", () => {
    expect(holdReleasedTitle()).toBe("Deposit refunded");
    expect(holdReleasedBody(105)).toBe("$105 deposit refunded to your card.");
  });

  it("the borrow sheet for a 2-day borrow is the charge sheet: fee in the button, charge wording, no hold wording", () => {
    renderModal("2026-12-03", "2026-12-05");
    expect(screen.getByTestId("button-authorize-deposit").textContent).toMatch(/^Pay \$\d+\.\d\d fee \+ Place \$60\.00 deposit$|^Pay \$\d+\.\d\d fee \+ Place \$60 deposit$/);
    expect(screen.getByTestId("text-deposit-subline")).toHaveTextContent("Refundable charge");
    expect(screen.getByTestId("text-deposit-hold-explainer")).toHaveTextContent("Charged now. Deposit refunded after return unless there's a claim. Fee isn't refunded if you cancel.");
    expect(screen.getByTestId("text-deposit-processing-fee").textContent).toMatch(/^\$\d+\.\d\d$/);
    expect(document.body.textContent ?? "").not.toMatch(HOLD_ONLY);
  });

  it("the FAQ's processing fee answer is the short answer with five bullets", () => {
    render(<QueryClientProvider client={new QueryClient()}><FAQPage /></QueryClientProvider>);
    fireEvent.click(screen.getByText("What is the processing fee?"));
    const answer = screen.getByTestId("text-faq-fee-answer");
    expect(answer).toHaveTextContent("It covers card processing for in-app deposits and rentals. You see the exact amount before you pay.");
    const bullets = Array.from(answer.querySelectorAll("li")).map((li) => li.textContent);
    expect(bullets).toEqual([
      "In-app deposits: your deposit is charged, then refunded in full after a normal return. The processing fee is not part of that refund.",
      "In-person deposits (borrows only): no processing fee.",
      "If you cancel: your deposit is refunded, but the fee is kept. A rental cancelled before the handoff gets the rental fee and the deposit back.",
      "If the owner cancels or blocks you, or the request expires: you get everything back, the fee included (for a rental, the rental fee too).",
      "Refunds take 5–10 business days to appear on your card.",
    ]);
    expect(answer.textContent).not.toMatch(/\bhold\b|payment handling/i);
  });

  it("the FAQ says in-app deposits are a refundable charge plus a processing fee, and in-person deposits (borrows only) have no fee", () => {
    render(<QueryClientProvider client={new QueryClient()}><FAQPage /></QueryClientProvider>);
    fireEvent.click(screen.getByText("What is a trust deposit for borrowing?"));
    const rules = screen.getByTestId("text-faq-fee-rules");
    expect(rules).toHaveTextContent("In-app deposits are a refundable charge plus a processing fee.");
    expect(rules).toHaveTextContent("Deposits handled in person (borrows only) have no processing fee");
    expect(screen.getByTestId("text-faq-charge-timing")).toHaveTextContent("We remind you 24 hours and 6 hours before it does");
    expect(screen.getByTestId("text-faq-charge-refund")).toBeTruthy();
    expect(screen.queryByTestId("text-faq-hold-timing")).toBeNull();
    expect(screen.queryByTestId("text-faq-five-day-rule-borrow")).toBeNull();
    fireEvent.click(screen.getByText("What is the security deposit for renting?"));
    expect(screen.getByTestId("text-faq-fee-rules-rental")).toHaveTextContent("Every rental deposit is a refundable charge plus a processing fee, paid in the app.");
    expect(document.body.textContent ?? "").not.toMatch(HOLD_ONLY);
    expect(document.body.textContent ?? "").not.toMatch(/uses a hold|deposit hold|hold on your card|It's a hold/i);
  });
});
