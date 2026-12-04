import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ user: null as any, apiRequest: vi.fn(), navigate: vi.fn(), toast: vi.fn() }));

vi.mock("wouter", () => ({ useLocation: () => ["/faq", mocks.navigate], Link: ({ children, ...props }: any) => <a {...props}>{children}</a> }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...args: unknown[]) => mocks.apiRequest(...args) }));
vi.mock("@/components/shared/navbar", () => ({ Navbar: () => null }));

import FAQPage from "../faq-page";

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FAQPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.user = { id: 1 };
  mocks.apiRequest.mockReset().mockResolvedValue({ json: async () => ({}) });
  mocks.navigate.mockReset();
  mocks.toast.mockReset();
});
afterEach(cleanup);

describe("Take the app tour on Help & FAQ", () => {
  it("is at the top of the page, above everything else", () => {
    mount();
    const button = screen.getByTestId("take-app-tour");
    expect(button.textContent).toBe("Take the app tour");
    const why = screen.getByText("Why ShareSwap?");
    expect(button.compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("clears the account's flag and goes home, where the tour starts from step 1", async () => {
    mount();
    fireEvent.click(screen.getByTestId("take-app-tour"));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith("/"));
    expect(mocks.apiRequest).toHaveBeenCalledWith("POST", "/api/user/onboarding-tutorial", { completed: false });
  });

  it("stays put and says so when the tour cannot be started", async () => {
    mocks.apiRequest.mockRejectedValue(new Error("offline"));
    mount();
    fireEvent.click(screen.getByTestId("take-app-tour"));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("is not offered to someone who is signed out", () => {
    mocks.user = null;
    mount();
    expect(screen.queryByTestId("take-app-tour")).toBeNull();
  });
});

describe("FAQ deposit section: the 5-day rule covers borrows and rentals", () => {
  it("says so in both the borrowing and the renting deposit answers", () => {
    mount();
    // The accordion opens one answer at a time.
    for (const [question, id] of [["What is a trust deposit for borrowing?", "text-faq-five-day-rule-borrow"], ["What is the security deposit for renting?", "text-faq-five-day-rule-rental"]]) {
      fireEvent.click(screen.getByText(question));
      const text = screen.getByTestId(id).textContent ?? "";
      expect(text).toContain("5-day rule applies to borrows and rentals");
      expect(text).toContain("4 days or fewer the deposit is a hold");
      expect(text).toContain("5 days or more it is a refundable charge");
    }
  });
});
