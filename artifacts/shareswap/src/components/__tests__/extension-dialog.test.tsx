import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { format } from "date-fns";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.apiRequest }));

import { ExtensionDialog } from "../extension-dialog";
import { extensionAcceptLabel, extensionPriceLine } from "@/lib/extension-price";

const quotes = {
  paid: true,
  quotes: [
    { days: 1, rentalAmount: 10, processingFee: 0.6, total: 10.6 },
    { days: 2, rentalAmount: 20, processingFee: 1.15, total: 21.15 },
    { days: 3, rentalAmount: 30, processingFee: 1.7, total: 31.7 },
  ],
};

function open(requestType: string, onRequest = vi.fn()) {
  mocks.apiRequest.mockResolvedValue({ json: async () => quotes });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ExtensionDialog open onClose={() => {}} requestId={7} requestType={requestType} currentEndDate="2026-12-20T00:00:00.000Z" itemName="Tent" isPending={false} onRequest={onRequest} />
    </QueryClientProvider>,
  );
  return onRequest;
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("extension price wording", () => {
  it("is the line the renter sees before sending, and the owner's button label", () => {
    expect(extensionPriceLine(quotes.quotes[1])).toBe("2 extra days: $20 + $1.15 fee. You'll only be charged if the owner accepts.");
    expect(extensionPriceLine(quotes.quotes[0])).toBe("1 extra day: $10 + $0.60 fee. You'll only be charged if the owner accepts.");
    expect(extensionAcceptLabel(20)).toBe("Accept ($20)");
    expect(extensionAcceptLabel("20.00")).toBe("Accept ($20)");
    expect(extensionAcceptLabel(12.5)).toBe("Accept ($12.50)");
    expect(extensionAcceptLabel(null)).toBe("Accept");
  });
});

describe("ExtensionDialog", () => {
  it("shows the price of the picked days before a rental extension is sent", async () => {
    const onRequest = open("RENT");
    expect(await screen.findByText(/Pick the extra days to see the price/)).toBeInTheDocument();
    expect((screen.getByTestId("button-request-extension") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("extension-days-2"));
    expect(await screen.findByText("2 extra days: $20 + $1.15 fee. You'll only be charged if the owner accepts.")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("button-request-extension"));
    expect(onRequest).toHaveBeenCalledWith(2);
  });

  it("shows no price for a free borrow extension", async () => {
    const onRequest = open("BORROW");
    fireEvent.click(screen.getByTestId("extension-days-3"));
    expect(screen.queryByTestId("extension-price")).toBeNull();
    expect(mocks.apiRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("button-request-extension"));
    expect(onRequest).toHaveBeenCalledWith(3);
  });

  it("a late borrow extension previews now + the chosen days, not a date in the past", async () => {
    mocks.apiRequest.mockResolvedValue({ json: async () => quotes });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ExtensionDialog open onClose={() => {}} requestId={7} requestType="BORROW" currentEndDate="2020-01-01T00:00:00.000Z" itemName="Tent" isPending={false} onRequest={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId("extension-days-2"));
    expect(screen.getByText(format(new Date(Date.now() + 2 * 86_400_000), "MMM d"))).toBeInTheDocument();
  });
});
