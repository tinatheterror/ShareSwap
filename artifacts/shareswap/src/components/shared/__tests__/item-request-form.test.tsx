import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BANDS } from "@/lib/test-bands";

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
