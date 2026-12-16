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

Element.prototype.scrollIntoView = vi.fn();
afterEach(() => { cleanup(); window.location.hash = ""; });

// The FAQ as it launches: holds, courier, Pro and games are off, and the answers match the current rules (docs/post-launch.md).
const open = (question: string) => {
  render(<QueryClientProvider client={new QueryClient()}><FAQPage /></QueryClientProvider>);
  fireEvent.click(screen.getByText(question));
  return document.body.textContent ?? "";
};

describe("FAQ at launch", () => {
  it("mentions no hidden feature anywhere on the page", () => {
    render(<QueryClientProvider client={new QueryClient()}><FAQPage /></QueryClientProvider>);
    // Everything that has an answer is opened, so closed answers are checked too.
    for (const trigger of Array.from(document.querySelectorAll("button[aria-expanded]"))) fireEvent.click(trigger);
    const all = document.body.textContent ?? "";
    expect(all.replace(/fine print games/gi, "")).not.toMatch(/\bgames\b/i); // "No fine print games" is a tagline, not the Games feature
    expect(all).not.toMatch(/sponsored game|daily play limit/i);
    expect(all).not.toMatch(/courier|uber direct|coming soon/i);
    expect(all).not.toMatch(/\bPro\b/);
    expect(all).not.toMatch(/deposit hold|hold on your card|uses a hold|it's a hold/i);
  });

  it("says a claim opens from 24 hours overdue, gets 48 hours to answer, and never changes the owner's rental earnings", () => {
    const text = open("Does an overdue return automatically settle the security deposit?");
    expect(text).toContain("once the item is 24 hours overdue");
    expect(text).toContain("The borrower has 48 hours to respond");
    expect(text).toContain("the owner keeps their rental earnings either way");
  });

  it("explains unpaid requests: 48 hours, reminders at 24 and 6, refunds in 5–10 business days", () => {
    const text = open("What happens if I don't pay after my request is accepted?");
    expect(text).toContain("48 hours from acceptance");
    expect(text).toContain("24 hours and 6 hours before");
    expect(text).toContain("owner cancels or blocks you");
    expect(text).toContain("5–10 business days");
  });

  it("explains extensions: borrows free before or after due; rentals paid only if accepted, before the deadline, not refunded once applied", () => {
    const text = open("Can I extend a borrow or a rental?");
    expect(text).toContain("free, before or after the due time");
    expect(text).toContain("1, 2 or 3 extra days, once per request, and they accept or decline");
    expect(text).toContain("the request is declined for you: at the return deadline if you asked before it, or 24 hours after you asked if you asked late (borrows only)");
    expect(text).toContain("daily rate");
    expect(text).toContain("only if the owner accepts, and only before the return deadline");
    expect(text).toContain("an extension charge isn't refunded");
  });

  it("explains Notify me as a one-time alert", () => {
    expect(open('What does "Notify me" do?')).toContain("one alert when it is available again");
  });

  it("explains the plans: Free until June 2027 with no rental platform fee, Member through the stores in the apps and by card on the web", () => {
    const text = open("What are the plans?");
    expect(text).toContain("3 borrows per month");
    expect(text).toContain("no platform fee on rentals until June 1, 2027");
    expect(text).toContain("App Store or Google Play");
    expect(text).toContain("On the website you pay by card");
  });

  it("states the trust points, and that only an owner cancelling after payment loses 5", () => {
    let text = open("How do I build my trust score?");
    expect(text).toContain("(+10 each)");
    expect(text).toContain("(+20)");
    expect(text).toContain("(+25 to +40)");
    cleanup();
    text = open("What can lower my trust score?");
    expect(text).toContain("An owner cancelling a borrow or rental after the other person has paid (−5)");
    expect(text).not.toContain("Cancelling after a transaction is accepted");
  });

  it("says earnings are available after handoff once 3 days have passed since payment, cashed out through Stripe", () => {
    const text = open("How do I get my rental earnings paid out?");
    expect(text).toContain("available after handoff, once 3 days have passed since payment");
    expect(text).toContain("through Stripe");
    expect(text).toContain("Payouts usually take 2–3 business days after you cash out; your first payout may take longer");
    expect(text).not.toContain("will be deposited to your bank within");
    expect(text).toContain("no platform fee on rentals until June 1, 2027");
    expect(text).toContain("5% platform fee");
    expect(text).toContain("you keep your rental earnings either way");
  });
});
