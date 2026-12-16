import { describe, expect, it } from "vitest";
import { FINISH, REPLAY_LABEL, TOUR_ORDER, stepsFor } from "@workspace/onboarding-content";

describe("the shared tour content", () => {
  it("is eight steps on mobile, in the agreed words", () => {
    const steps = stepsFor("mobile");
    expect(steps).toHaveLength(8);
    expect(steps.map((s) => [s.title, s.text, s.target])).toEqual([
      ["Welcome to ShareSwap!", "Borrow, lend, rent, swap and gift with neighbours.", "none"],
      ["Browse nearby", "Search for items to borrow with ShareCoins, rent with money, swap items or receive as a gift.", "browse"],
      ["ShareCoin Wallet", "Earn ShareCoins by lending, inviting friends, and unlocking achievements. Tap to see ShareCoin and trust score history. Trust score reflects your reliability and participation in the community, unlocking benefits as you build trust.", "wallet"],
      ["List your items", "Add something to lend, rent, swap or give away. Manage all your listings in My Shared Items.", "list"],
      ["Requests and chats", "Accept, decline or counter requests, and arrange meetups in chat. Deposits, payments, and claims are also handled here.", "inbox"],
      ["How borrowing works", "Request → owner accepts → pay your refundable deposit within 48 hours → meet and enter the PIN (ShareCoins are charged then) → return it → deposit refunded.", "none"],
      ["Can't find what you're looking for?", "Add it to your wishlist so neighbours can see what you need and we'll notify you when it's listed.", "wishlist"],
      ["Your profile", "Tap your profile card to see what neighbours see. Manage your cash balance, verification, subscription and settings here too.", "profile"],
    ]);
  });

  it("is ten steps on the web, and uses the web's own Take and Give labels", () => {
    const steps = stepsFor("web");
    expect(steps).toHaveLength(10);
    expect(steps.map((s) => s.id)).toEqual(["welcome", "browse", "list", "inbox", "borrow", "shareCoins", "achievements", "sharedItems", "wishlist", "done"]);
    const [, take, give] = steps;
    expect(take.title).toBe("Take from the ShareChest");
    expect(take.text).toMatch(/^Tap Take /);
    expect(give.title).toBe("Give to the ShareChest");
    expect(give.text).toMatch(/^Tap Give /);
  });

  it("keeps the My Shared Items sentence on mobile only, because the web has a step for it", () => {
    expect(stepsFor("mobile")[3].text).toContain("My Shared Items");
    expect(stepsFor("web")[2].text).not.toContain("My Shared Items");
    expect(stepsFor("web").some((s) => s.id === "sharedItems" && s.target === "sharedItems")).toBe(true);
  });

  it("joins the wallet and earning steps into one Your ShareCoins step (no games), with Achievements separate", () => {
    const web = stepsFor("web");
    const coins = web.find((s) => s.title === "Your ShareCoins")!;
    expect(coins.text).toBe("Earn ShareCoins by lending, inviting friends, and unlocking achievements. Tap for your ShareCoin history.");
    expect(coins.text).not.toMatch(/game/i);
    expect(coins.target).toBe("wallet");
    expect(web.filter((s) => s.target === "wallet").map((s) => s.title)).toEqual(["Your ShareCoins", "Earn Achievements"]);
    expect(web.some((s) => /Play Games|Earn More ShareCoins/.test(s.title))).toBe(false);
  });

  it("gives both apps the same inbox and borrow steps, and neither app the other's steps", () => {
    const [web, mobile] = [stepsFor("web"), stepsFor("mobile")];
    for (const id of ["inbox", "borrow"] as const) expect(web.find((s) => s.id === id)).toEqual(mobile.find((s) => s.id === id));
    expect(mobile.some((s) => ["achievements", "sharedItems", "done"].includes(s.id))).toBe(false);
    expect(web.some((s) => s.id === "profile")).toBe(false);
  });

  it("offers Finish on the web and only Start browsing on mobile", () => {
    expect(FINISH.web).toEqual({ label: "Finish", actions: [] });
    expect(FINISH.mobile.actions.map((a) => [a.key, a.label])).toEqual([["browse", "Start browsing"]]);
    expect(REPLAY_LABEL).toBe("Take the app tour");
  });

  it("lists every step id exactly once per app", () => {
    for (const platform of ["web", "mobile"] as const) {
      expect(new Set(TOUR_ORDER[platform]).size).toBe(TOUR_ORDER[platform].length);
    }
  });
});
