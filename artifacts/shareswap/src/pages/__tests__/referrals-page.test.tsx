import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/components/shared/navbar", () => ({ Navbar: () => null }));

import ReferralsPage from "../referrals-page";
import { REFERRAL_REWARD_COPY, referralShareText, referralShareUrl } from "@/lib/app-links";

let user: Record<string, unknown> = { id: 1, referralCode: "TINA42" };

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => user } } });
  return render(
    <QueryClientProvider client={client}>
      <ReferralsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.toast.mockReset();
  user = { id: 1, referralCode: "TINA42" };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Referrals page", () => {
  it("states the reward once, in the agreed words", async () => {
    renderPage();
    expect((await screen.findByTestId("referral-reward-copy")).textContent).toBe("You get 10 ShareCoins and your friend gets 5 when they join with your link and get verified.");
    expect(REFERRAL_REWARD_COPY).toBe("You get 10 ShareCoins and your friend gets 5 when they join with your link and get verified.");
    expect(screen.queryByText(/first transaction/i)).toBeNull();
  });

  it("shows the fixed code, and has no way to generate another", async () => {
    renderPage();
    expect(((await screen.findByDisplayValue("TINA42")) as HTMLInputElement).readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: /generate/i })).toBeNull();
  });

  it("says so when an account has no code, instead of offering to make one", async () => {
    user = { id: 1, referralCode: null };
    renderPage();
    expect(await screen.findByText(/couldn't find your referral code/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /generate/i })).toBeNull();
  });

  it("shares the invite link (not the web sign-up) with a message to a friend", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, share });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Share/ }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const shared = share.mock.calls[0][0] as { text: string; url: string };
    expect(shared.url).toBe(referralShareUrl(window.location.origin, "TINA42"));
    expect(shared.url).toMatch(/\/register\?ref=TINA42$/);
    expect(shared.text).toBe(referralShareText("TINA42"));
    expect(shared.text).toContain("TINA42");
    expect(shared.text).toContain("verified");
  });
});
