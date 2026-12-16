// The words of the first-run tour, shared by the web app and the mobile app so they cannot drift apart. Plain data only: no JSX, no
// framework, no styling. Each app decides how to point at a target (a spotlight on a nav button on the web, on a bottom tab on mobile).
//
// A step is written once, with a per-platform override where the apps differ (the web names things Take and Give, mobile has tabs) or
// is left out of a platform's order altogether. `stepsFor(platform)` is the resolved list, in that platform's order.

export type TourPlatform = "web" | "mobile";

/**
 * What a step points at. The apps map these to their own thing: `browse` is the web's Take button and the mobile Home tab; `list`
 * is Give and the Share tab; `inbox` the chats; `wishlist` and `profile` the tab or menu item of that name; `wallet` the ShareCoin
 * balance; `sharedItems` the member's own listings; `none` is a centred card with nothing highlighted.
 */
export type TourTarget = "browse" | "list" | "inbox" | "wishlist" | "profile" | "wallet" | "sharedItems" | "none";

export type TourStepId =
  | "welcome"
  | "browse"
  | "list"
  | "inbox"
  | "borrow"
  | "wishlist"
  | "profile"
  | "shareCoins"
  | "achievements"
  | "sharedItems"
  | "done";

export type TourStep = { id: TourStepId; title: string; text: string; target: TourTarget };

type StepOverride = Partial<Pick<TourStep, "title" | "text" | "target">>;
type StepDefinition = TourStep & { web?: StepOverride; mobile?: StepOverride };

const DEFINITIONS: Record<TourStepId, StepDefinition> = {
  welcome: {
    id: "welcome",
    title: "Welcome to ShareSwap!",
    text: "Borrow, lend, rent, swap and gift with neighbours.",
    target: "none",
    web: {
      text: "ShareSwap is your neighbourhood sharing marketplace where you can borrow, lend, rent, swap, and gift items with people nearby. This quick tour will walk you through each feature. You can skip at any time.",
    },
  },
  browse: {
    id: "browse",
    title: "Browse nearby",
    text: "Search for items to borrow with ShareCoins, rent with money, swap items or receive as a gift.",
    target: "browse",
    // The web's own label for this button is Take, so the step says Take: what is spoken of is what is highlighted.
    web: {
      title: "Take from the ShareChest",
      text: "Tap Take to see what neighbours are sharing. Borrow with ShareCoins, rent, or request a swap or gift.",
    },
  },
  list: {
    id: "list",
    title: "List your items",
    text: "Add something to lend, rent, swap or give away. Manage all your listings in My Shared Items.",
    target: "list",
    // The web has My Shared Items as a step of its own, so the sentence about it is left out here.
    web: {
      title: "Give to the ShareChest",
      text: "Tap Give to add something to lend, rent, swap or give away.",
    },
  },
  inbox: {
    id: "inbox",
    title: "Requests and chats",
    text: "Accept, decline or counter requests, and arrange meetups in chat. Deposits, payments, and claims are also handled here.",
    target: "inbox",
  },
  borrow: {
    id: "borrow",
    title: "How borrowing works",
    text: "Request → owner accepts → pay your refundable deposit within 48 hours → meet and enter the PIN (ShareCoins are charged then) → return it → deposit refunded.",
    target: "none",
  },
  wishlist: {
    id: "wishlist",
    title: "Can't find what you're looking for?",
    text: "Add it to your wishlist so neighbours can see what you need and we'll notify you when it's listed.",
    target: "wishlist",
    web: {
      title: "My Wishlist",
      text: "If you can't find what you're looking for, add it to your wishlist. Your neighbours will be able to see what you need, and you'll get notified when a matching item is listed.",
    },
  },
  profile: {
    id: "profile",
    title: "Your profile",
    text: "Tap your profile card to see what neighbours see. Manage your cash balance, verification, subscription and settings here too.",
    target: "profile",
  },
  shareCoins: {
    id: "shareCoins",
    title: "Your ShareCoins",
    text: "Earn ShareCoins by lending, inviting friends, and unlocking achievements. Tap for your ShareCoin history.",
    target: "wallet",
    mobile: {
      title: "ShareCoin Wallet",
      text: "Earn ShareCoins by lending, inviting friends, and unlocking achievements. Tap to see ShareCoin and trust score history. Trust score reflects your reliability and participation in the community, unlocking benefits as you build trust.",
    },
  },
  achievements: {
    id: "achievements",
    title: "Earn Achievements",
    text: "As you participate in the sharing, you'll earn badges and build your trust score — view your trust score here. Trust scores show neighbours who is active and reliable. Reaching higher trust scores will unlock community benefits like discounted deposits.",
    target: "wallet",
  },
  sharedItems: {
    id: "sharedItems",
    title: "My Shared Items",
    text: "This is your personal inventory — view, edit, and manage all the items you've listed. You can update availability, adjust pricing, check who's requested your items, and track items that are currently out on loan.",
    target: "sharedItems",
  },
  done: {
    id: "done",
    title: "You're All Set!",
    text: "Now you know the basics of ShareSwap. Start by listing an item you'd like to share, or browse the ShareChest to see what's available near you. The more you share, the more you earn — and the stronger your community becomes.",
    target: "none",
  },
};

/** The order each app shows its steps in. A step in neither list is simply not part of that app's tour. */
export const TOUR_ORDER: Record<TourPlatform, readonly TourStepId[]> = {
  web: ["welcome", "browse", "list", "inbox", "borrow", "shareCoins", "achievements", "sharedItems", "wishlist", "done"],
  mobile: ["welcome", "browse", "shareCoins", "list", "inbox", "borrow", "wishlist", "profile"],
};

/** The tour for one app, in order, with that app's wording. */
export function stepsFor(platform: TourPlatform): TourStep[] {
  return TOUR_ORDER[platform].map((id) => {
    const { web, mobile, ...base } = DEFINITIONS[id];
    return { ...base, ...(platform === "web" ? web : mobile) };
  });
}

export type FinishAction = { key: "list" | "browse"; label: string };

/**
 * What the last step offers. The web's last step has one plain button; mobile's one button takes the member straight to browsing, beside Back.
 */
export const FINISH: Record<TourPlatform, { label: string; actions: readonly FinishAction[] }> = {
  web: { label: "Finish", actions: [] },
  mobile: {
    label: "Finish",
    actions: [{ key: "browse", label: "Start browsing" }],
  },
};

/** The row at the top of Help & FAQ that starts the tour again. */
export const REPLAY_LABEL = "Take the app tour";
