import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BANDS } from "@/lib/test-bands";
import { calculateRentalPrice } from "@/lib/rental-calculator";
import { processingFeeFor } from "@/lib/pricing-bands";

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/lib/pricing-bands", async () => ({ ...(await vi.importActual<object>("@/lib/pricing-bands")), usePricingBands: () => TEST_BANDS }));
vi.mock("@/hooks/use-verification", () => ({
  useVerification: () => ({ requireCapability: () => true, showVerificationModal: vi.fn(), VerificationModal: () => null }),
}));

import { ItemRequestForm } from "../item-request-form";
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holds-flag.ts). The flag-off behaviour is in holds-off.test.tsx.
vi.mock("@/lib/holds-flag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

const item = { id: 7, name: "Camping stove", tier: 2, replacementValue: 200, shareCoinPrice: "7", dollarsPrice: "14", securityDeposit: 70, photos: [], ownerId: 2 } as never;
const renderForm = (requestType: "BORROW" | "RENT" = "BORROW") => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } })}>
    <ItemRequestForm item={item} requestType={requestType} isOpen onClose={vi.fn()} />
  </QueryClientProvider>,
);

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("the maximum-charge box on the borrow form", () => {
  it("shows for an in-app deposit, with its acknowledgment, and Send Request waits for the tick", async () => {
    renderForm();
    expect(await screen.findByTestId("box-max-charge")).toHaveTextContent("Maximum Charge if Item Is Not Returned: $200");
    expect(screen.getByRole("button", { name: "Send Request" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send Request" })).toBeEnabled());
  });

  it("goes, with its checkbox, when the deposit is exchanged in person, and Send Request no longer waits for it", async () => {
    renderForm();
    await screen.findByTestId("box-max-charge");
    fireEvent.click(screen.getByText(/Exchange in person/i));
    await waitFor(() => expect(screen.queryByTestId("box-max-charge")).toBeNull());
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/Maximum Charge if Item Is Not Returned/)).toBeNull();
    expect(screen.getByRole("button", { name: "Send Request" })).toBeEnabled();
  });
});

describe("a rental has no in-person deposit to choose", () => {
  it("offers no deposit method at all", async () => {
    renderForm("RENT");
    await screen.findByRole("button", { name: /Send Request/ });
    expect(screen.queryByText(/Exchange in person/i)).toBeNull();
    expect(screen.queryByText(/Handle in-app/i)).toBeNull();
  });
});

describe("the rent form matches the mobile rent sheet", () => {
  // The form is a dialog, rendered in a portal outside the render container.
  const pickDates = () => {
    const [start, end] = Array.from(document.querySelectorAll('input[type="date"]'));
    fireEvent.change(start, { target: { value: "2030-01-01" } });
    fireEvent.change(end, { target: { value: "2030-01-08" } });
  };

  it("lists the rental, then the security deposit, then the processing fee, then a total of all three", async () => {
    renderForm("RENT");
    pickDates();
    const rental = calculateRentalPrice(14, 7, TEST_BANDS)!;
    const fee = processingFeeFor(TEST_BANDS, rental.total + 70) ?? 0;
    const total = await screen.findByTestId("text-rental-request-total");
    expect(total).toHaveTextContent(`$${(rental.total + 70 + fee).toFixed(2)}`);
    expect(screen.getByTestId("text-rental-request-deposit")).toHaveTextContent("$70.00");
    expect(screen.getByTestId("text-rental-request-processing-fee")).toHaveTextContent(`$${fee.toFixed(2)}`);
    const text = document.body.textContent ?? "";
    const order = ["Rental (7 days", "Security deposit", "Refunded after a normal return", "Processing fee", "not refundable", "Total"].map((label) => text.indexOf(label));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).not.toContain("Rental total");
    expect(text).not.toContain("not refundable if you cancel");
  });

  it("has the same maximum-charge box, and Send Request waits for the tick", async () => {
    renderForm("RENT");
    const box = await screen.findByTestId("box-max-charge-rent");
    expect(box).toHaveTextContent("Maximum charge if item is not returned: $200");
    expect(box).toHaveTextContent("Only charged if the item is not returned and a claim is approved. Your deposit is applied first, and the total never goes above this amount. The rental price is separate.");
    expect(box).toHaveTextContent("I agree that my saved card can be charged up to $200.00 if I don't return this item.");
    expect(screen.getByRole("button", { name: "Send Request" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send Request" })).toBeEnabled());
  });
});
