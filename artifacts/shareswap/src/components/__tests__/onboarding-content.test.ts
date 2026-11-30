import { describe, expect, it } from "vitest";
import { FINISH, REPLAY_LABEL, TOUR_ORDER, stepsFor } from "@workspace/onboarding-content";

describe("the shared tour content", () => {
  it("is seven steps on mobile, in the agreed words", () => {
    const steps = stepsFor("mobile");
    expect(steps).toHaveLength(7);
    expect(steps.map((s) => [s.title, s.text, s.target])).toEqual([
      ["Welcome to ShareSwap!", "Borrow, lend, rent, swap and gift with neighbours.", "none"],
      ["Browse nearby", "See what neighbours are sharing. Borrow with ShareCoins, rent, or request a swap or gift.", "browse"],
      ["List your items", "Add something to lend, rent, swap or give away. Manage everything you've listed in My Shared Items, also here.", "list"],
      ["Requests and chats", "Accept requests, chat, and arrange a meetup here.", "inbox"],
      ["How a borrow works", "Request → owner accepts → meet and enter the PIN → return it → deposit released.", "none"],
      ["Can't find it?", "Add it to your wishlist and we'll tell you when it's listed.", "wishlist"],
      ["Your profile", "Your ShareCoins, achievements and verification.", "profile"],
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
    expect(stepsFor("mobile")[2].text).toContain("My Shared Items");
    expect(stepsFor("web")[2].text).not.toContain("My Shared Items");
    expect(stepsFor("web").some((s) => s.id === "sharedItems" && s.target === "sharedItems")).toBe(true);
  });

  it("joins the wallet, earning and games steps into one Your ShareCoins step, with Achievements separate", () => {
    const web = stepsFor("web");
    const coins = web.find((s) => s.title === "Your ShareCoins")!;
    expect(coins.text).toBe("Your balance. Earn more by lending, inviting friends and playing sponsored games. Spend it to borrow. Tap for your history.");
    expect(coins.target).toBe("wallet");
    expect(web.filter((s) => s.target === "wallet").map((s) => s.title)).toEqual(["Your ShareCoins", "Earn Achievements"]);
    expect(web.some((s) => /Play Games|Earn More ShareCoins/.test(s.title))).toBe(false);
  });

  it("gives both apps the same inbox and borrow steps, and neither app the other's steps", () => {
    const [web, mobile] = [stepsFor("web"), stepsFor("mobile")];
    for (const id of ["inbox", "borrow"] as const) expect(web.find((s) => s.id === id)).toEqual(mobile.find((s) => s.id === id));
    expect(mobile.some((s) => ["shareCoins", "achievements", "sharedItems", "done"].includes(s.id))).toBe(false);
    expect(web.some((s) => s.id === "profile")).toBe(false);
  });

  it("offers Finish on the web and List something / Start browsing on mobile", () => {
    expect(FINISH.web).toEqual({ label: "Finish", actions: [] });
    expect(FINISH.mobile.actions.map((a) => [a.key, a.label])).toEqual([["list", "List something"], ["browse", "Start browsing"]]);
    expect(REPLAY_LABEL).toBe("Take the app tour");
  });

  it("lists every step id exactly once per app", () => {
    for (const platform of ["web", "mobile"] as const) {
      expect(new Set(TOUR_ORDER[platform]).size).toBe(TOUR_ORDER[platform].length);
    }
  });
});
