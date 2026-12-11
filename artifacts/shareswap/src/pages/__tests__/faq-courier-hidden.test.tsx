// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("wouter", () => ({ useLocation: () => ["/faq", vi.fn()] }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: vi.fn() }));
vi.mock("@/components/shared/navbar", () => ({ Navbar: () => null }));

import FAQPage from "../faq-page";
import { COURIER_AVAILABLE } from "@/lib/courier";

Element.prototype.scrollIntoView = vi.fn();

afterEach(() => { cleanup(); window.location.hash = ""; });

describe("FAQ with courier delivery not available", () => {
  it("is switched off for launch", () => {
    expect(COURIER_AVAILABLE).toBe(false);
  });

  it("has no courier responsibility question, and exchange options say courier delivery is coming soon with no prices", () => {
    render(<QueryClientProvider client={new QueryClient()}><FAQPage /></QueryClientProvider>);
    expect(screen.queryByText("Who is responsible during delivery?")).toBeNull();
    fireEvent.click(screen.getByText("Item Exchange Options"));
    const text = document.body.textContent ?? "";
    expect(text).toContain("Items are exchanged in person:");
    expect(text).toContain("Courier delivery");
    expect(text).toContain("Coming soon");
    expect(text).not.toMatch(/Uber Direct/i);
    expect(text).not.toMatch(/small\s*fee/i);
    expect(text).not.toMatch(/courier (picks|loses|fee)/i);
  });
});
