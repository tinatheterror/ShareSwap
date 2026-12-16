// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("wouter", () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

import SupportPage from "../support-page";
import LandingPage from "../landing-page";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Support page (public)", () => {
  it("shows the app, a mailto link to support@shareswap.app, the FAQ and a link to /privacy", () => {
    render(<SupportPage />);
    expect(document.body.textContent).toContain("ShareSwap");
    expect(screen.getByTestId("link-support-email").getAttribute("href")).toBe("mailto:support@shareswap.app");
    expect(screen.getByTestId("link-support-privacy").getAttribute("href")).toBe("/privacy");
    const text = document.body.textContent ?? "";
    expect(text).toContain("How do I delete my account?");
    expect(text).toContain("How do I report a problem?");
    expect(text).toContain("I can't log in");
  });

  describe("contact form", () => {
    beforeEach(() => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    });
    const fill = () => {
      fireEvent.change(screen.getByTestId("input-support-name"), { target: { value: "Sam" } });
      fireEvent.change(screen.getByTestId("input-support-email"), { target: { value: "sam@example.com" } });
      fireEvent.change(screen.getByTestId("input-support-message"), { target: { value: "My card was charged twice" } });
    };

    it("posts name, email and message to the API and says it was sent", async () => {
      render(<SupportPage />);
      fill();
      fireEvent.submit(screen.getByTestId("form-support"));
      await waitFor(() => expect(screen.getByTestId("text-support-sent")).toBeTruthy());
      const [url, init] = (fetch as any).mock.calls[0];
      expect(url).toBe("/api/support/contact");
      expect(JSON.parse(init.body)).toMatchObject({ name: "Sam", email: "sam@example.com", message: "My card was charged twice", website: "" });
    });

    it("shows the server's error and keeps the form when sending fails", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Too many messages." }), { status: 429 })));
      render(<SupportPage />);
      fill();
      fireEvent.submit(screen.getByTestId("form-support"));
      await waitFor(() => expect(screen.getByTestId("text-support-error").textContent).toBe("Too many messages."));
      expect(screen.getByTestId("form-support")).toBeTruthy();
    });
  });
});

describe("Landing page (public)", () => {
  it("shows the name, a description and links to Log in, Support and Privacy", () => {
    render(<LandingPage />);
    expect(screen.getByTestId("text-landing-title").textContent).toBe("ShareSwap");
    expect(screen.getByTestId("text-landing-description").textContent).toContain("borrow, rent, swap");
    expect(screen.getByTestId("link-landing-login").closest("a")?.getAttribute("href")).toBe("/auth");
    expect(screen.getByTestId("link-landing-support").closest("a")?.getAttribute("href")).toBe("/support");
    expect(screen.getByTestId("link-landing-privacy").closest("a")?.getAttribute("href")).toBe("/privacy");
  });
});
