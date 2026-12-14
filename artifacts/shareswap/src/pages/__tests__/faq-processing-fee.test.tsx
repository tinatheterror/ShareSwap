// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("wouter", () => ({ useLocation: () => ["/faq", vi.fn()] }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: vi.fn() }));
vi.mock("@/components/shared/navbar", () => ({ Navbar: () => null }));

import FAQPage from "../faq-page";
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holds-flag.ts). The flag-off behaviour is in holds-off.test.tsx.
vi.mock("@/lib/holds-flag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

// jsdom has no layout: the page scrolls to the section it was linked to.
Element.prototype.scrollIntoView = vi.fn();

const mount = () => render(<QueryClientProvider client={new QueryClient()}><FAQPage /></QueryClientProvider>);

afterEach(() => { cleanup(); window.location.hash = ""; });

describe("FAQ: What is the processing fee?", () => {
  it("is a question in Deposits & Protection, and the answer states each point", () => {
    mount();
    const item = screen.getByTestId("faq-processing-fee");
    expect(item).toHaveAttribute("id", "processing-fee");
    expect(item).toHaveTextContent("What is the processing fee?");
  });

  it("opens already when the page is reached from #processing-fee (the charge case's Learn more)", () => {
    window.location.hash = "#processing-fee";
    mount();
    const text = screen.getByTestId("faq-processing-fee").textContent ?? "";
    expect(text).toContain("The processing fee covers card processing and payment handling.");
    expect(text).toContain("It applies to every rental, and to borrows of 4 days or more");
    expect(text).toContain("Borrows of 3 days or less use a hold, so they have no processing fee.");
    expect(text).toContain("based on the total charged");
    expect(text).toContain("you always see the exact amount before you pay");
    expect(text).toContain("If you cancel, the processing fee isn't refunded");
    expect(text).toContain("If you cancel a rental before the handoff, the rental fee and the deposit are refunded and the processing fee is kept.");
    expect(text).toContain("If the owner cancels, everything is refunded, the processing fee included.");
    expect(text).toContain("your deposit is still refunded in full");
  });

  it("is closed on a plain visit", () => {
    mount();
    expect(screen.getByTestId("faq-processing-fee").textContent).not.toContain("card processing and payment handling");
  });
});
