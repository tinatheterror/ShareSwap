import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("wouter", () => ({
  useLocation: () => ["/", navigate],
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { GamesDropdownItem, GamesMobileMenuItem } from "../games-entry";
import { InsufficientShareCoinsModal } from "../borrow/insufficient-sharecoins-modal";

// The one launch switch for every games entry point (lib/games-flags.ts). On here so the rules below are tested; the block after them turns it off.
const flag = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/games-flags", () => ({ gamesEnabled: () => flag.on }));

let games: unknown[] | Error = [];

let client: QueryClient;

function wrap(node: React.ReactNode) {
  client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => {
          if (queryKey[0] !== "/api/games") return null;
          if (games instanceof Error) throw games;
          return games;
        },
      },
    },
  });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const modal = <InsufficientShareCoinsModal isOpen onClose={() => {}} currentBalance={1} required={5} />;
const dropdown = (
  <DropdownMenu open>
    <DropdownMenuTrigger>wallet</DropdownMenuTrigger>
    <DropdownMenuContent>
      <GamesDropdownItem />
    </DropdownMenuContent>
  </DropdownMenu>
);

beforeEach(() => {
  games = [];
  navigate.mockReset();
});
afterEach(() => cleanup());

describe("Games entry points while no sponsored game is active", () => {
  const nothingAboutGames = () => {
    expect(screen.queryByText(/Play Games/i)).toBeNull();
    expect(screen.queryByText(/coming soon/i)).toBeNull();
    expect(screen.queryByRole("link", { name: /games/i })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /games/i })).toBeNull();
  };

  it("the phone-width wallet menu shows nothing for games", async () => {
    const { container } = wrap(<GamesMobileMenuItem onNavigate={() => {}} />);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(container.textContent).toBe("");
    nothingAboutGames();
  });

  it("the desktop wallet menu shows nothing for games", async () => {
    wrap(dropdown);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByRole("menu")).toBeTruthy(); // the menu is open, and has no games entry in it
    nothingAboutGames();
  });

  it("the 'Not enough ShareCoins' sheet drops the Play games route and keeps the others", async () => {
    wrap(modal);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole("button", { name: /Play games/i })).toBeNull();
    nothingAboutGames();
    expect(screen.getByRole("button", { name: /Invite friends/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Help neighbours/i })).toBeTruthy();
  });

  it("shows nothing, not the button, while the list is still loading", () => {
    games = [{ id: 1 }];
    const { container } = wrap(<GamesMobileMenuItem onNavigate={() => {}} />);
    expect(container.textContent).toBe("");
  });
});

describe("Games entry points once a sponsored game is active", () => {
  beforeEach(() => {
    games = [{ id: 1, title: "Memory Match" }];
  });

  it("the mobile wallet menu shows the Play Games button, linking to /games", async () => {
    wrap(<GamesMobileMenuItem onNavigate={() => {}} />);
    const link = await screen.findByRole("link", { name: /Play Games/ });
    expect(link.getAttribute("href")).toBe("/games");
  });

  it("the desktop wallet menu shows the normal Play Games item", async () => {
    wrap(dropdown);
    expect(await screen.findByRole("menuitem", { name: /Play Games/ })).toBeTruthy();
  });

  it("the 'Not enough ShareCoins' sheet offers Play games, which goes to /games", async () => {
    wrap(modal);
    fireEvent.click(await screen.findByRole("button", { name: /Play games/i }));
    expect(navigate).toHaveBeenCalledWith("/games");
  });
});

describe("with the launch switch off, every games entry point is hidden even while a game is active", () => {
  beforeEach(() => {
    flag.on = false;
    games = [{ id: 1, title: "Memory Match" }];
  });
  afterEach(() => { flag.on = true; });

  it("the phone-width menu, the desktop menu and the sheet show nothing for games, and keep the sheet's other routes", async () => {
    const first = wrap(<GamesMobileMenuItem onNavigate={() => {}} />);
    expect(first.container.textContent).toBe("");
    first.unmount();
    cleanup();

    wrap(dropdown);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /games/i })).toBeNull();
    cleanup();

    wrap(modal);
    expect(screen.getByRole("button", { name: /Invite friends/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Help neighbours/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Play games/i })).toBeNull();
    expect(screen.queryByText(/Play Games/i)).toBeNull();
  });

  it("the games list is not even requested", async () => {
    wrap(<GamesMobileMenuItem onNavigate={() => {}} />);
    expect(client.isFetching()).toBe(0);
    const query = client.getQueryCache().find({ queryKey: ["/api/games"] });
    expect(query?.state.fetchStatus ?? "idle").toBe("idle");
    expect(query?.state.dataUpdateCount ?? 0).toBe(0);
  });
});

describe("when the list of games cannot be read", () => {
  it("the entries stay hidden, in the wallet menu and in the sheet", async () => {
    games = new Error("offline");
    const first = wrap(<GamesMobileMenuItem onNavigate={() => {}} />);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(first.container.textContent).toBe("");
    first.unmount();

    wrap(modal);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole("button", { name: /Play games/i })).toBeNull();
    expect(screen.getByRole("button", { name: /Invite friends/i })).toBeTruthy();
  });
});
