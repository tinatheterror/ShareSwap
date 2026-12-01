import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ search: "", toast: vi.fn() }));

vi.mock("wouter", () => ({ useSearch: () => mocks.search }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

import RegisterLandingPage from "../register-landing-page";
import { APP_STORE_URL, PLAY_STORE_URL } from "@/lib/app-links";

let invite: unknown = { found: false };
const lookups: string[] = [];

function renderPage() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => {
          lookups.push(String(queryKey[0]));
          return invite;
        },
      },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <RegisterLandingPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  lookups.length = 0;
  mocks.toast.mockReset();
  invite = { found: false };
});
afterEach(() => cleanup());

describe("the invite landing page for /register?ref=CODE", () => {
  it("names the inviter (first name and last initial only), shows the code to copy, and says what happens next", async () => {
    mocks.search = "ref=ABC123";
    invite = { found: true, inviter: "Tina L." };
    renderPage();
    expect(await screen.findByText("Tina L. invited you to ShareSwap")).toBeTruthy();
    expect(lookups).toEqual(["/api/referrals/invite?code=ABC123"]);
    expect(screen.getByTestId("landing-code-value").textContent).toBe("ABC123");
    expect(screen.getByText("Enter the code when you sign up. You'll both get ShareCoins once you're verified.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Copy/ })).toBeTruthy();
  });

  it("copies the code", async () => {
    mocks.search = "ref=ABC123";
    invite = { found: true, inviter: "Tina L." };
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Copy/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("ABC123"));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Copied!" }));
  });

  it("links to the App Store and Google Play, and to the app itself with the code", async () => {
    mocks.search = "ref=ABC123";
    invite = { found: true, inviter: "Tina L." };
    renderPage();
    await screen.findByText("Tina L. invited you to ShareSwap");
    expect(screen.getByRole("link", { name: /App Store/ }).getAttribute("href")).toBe(APP_STORE_URL);
    expect(screen.getByRole("link", { name: /Google Play/ }).getAttribute("href")).toBe(PLAY_STORE_URL);
    expect(screen.getByRole("link", { name: "Already have the app? Open it" }).getAttribute("href")).toBe("shareswap://register?ref=ABC123");
    expect(screen.getByRole("link", { name: /Continue on the web/ }).getAttribute("href")).toBe("/auth?ref=ABC123");
  });

  it("with a code that does not exist, shows the page without the invite line, the code, or the code in the app link", async () => {
    mocks.search = "ref=NOSUCH";
    invite = { found: false };
    renderPage();
    await waitFor(() => expect(lookups).toHaveLength(1));
    expect(screen.getByTestId("landing-heading").textContent).toBe("Get ShareSwap");
    expect(screen.queryByText(/invited you/)).toBeNull();
    expect(screen.queryByTestId("landing-code")).toBeNull();
    expect(screen.queryByText(/Enter the code/)).toBeNull();
    expect(screen.getByRole("link", { name: "Already have the app? Open it" }).getAttribute("href")).toBe("shareswap://register");
    expect(screen.getByRole("link", { name: /App Store/ })).toBeTruthy();
  });

  it("with no code at all, asks nothing and shows the plain page", () => {
    mocks.search = "";
    renderPage();
    expect(lookups).toHaveLength(0);
    expect(screen.getByTestId("landing-heading").textContent).toBe("Get ShareSwap");
    expect(screen.queryByTestId("landing-code")).toBeNull();
  });

  it("with a code whose owner has no name on file, still welcomes the visitor and shows the code", async () => {
    mocks.search = "ref=ABC123";
    invite = { found: true, inviter: null };
    renderPage();
    expect(await screen.findByText("You're invited to ShareSwap")).toBeTruthy();
    expect(screen.getByTestId("landing-code-value").textContent).toBe("ABC123");
  });
});
