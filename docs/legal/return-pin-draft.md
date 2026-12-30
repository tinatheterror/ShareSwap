# Return PIN: draft wording for counsel

**Status: DRAFT. Not published.** Nothing here is in the app, the Terms of Service or the FAQ yet. It describes how the feature works so that counsel can approve or change it. If counsel does not approve it, turn the feature off (`RETURN_PIN=off`, see the pre-deploy checklist) before launch.

## How it works (plain facts for counsel)

- When a borrow or rental is handed over, the owner is shown a 4-digit **Return PIN** in the app. The borrower is shown the **Pickup PIN** flow at pickup as before.
- To hand the item back, the borrower types the Return PIN the owner gives them. Typing it marks the item as returned at that moment.
- For a deposit paid in the app, the owner then has **48 hours** to report damage (the existing "Open Dispute" on the return form). The owner can also confirm the return at once, which refunds the deposit straight away. If the owner does neither, the deposit is **refunded automatically after 48 hours**. A claim opened inside the 48 hours stops the refund until it is decided.
- For a deposit handled in person, typing the PIN completes the return at once. ShareSwap holds no deposit, so nothing is refunded and no claim can be opened.
- Without the PIN nothing is refunded automatically. After 10 wrong tries in total the PIN is locked and the borrower is told to contact support, who can complete the return.
- The 48-hour refund gives no condition rating (the owner is not asked for one later), so the return is not rated "same condition" by default.
- The owner can lose the right to report damage in this way: by sharing the PIN before checking the item, or by not reporting within the 48 hours.

## Terms of Service: proposed text

> **Returning an item with the Return PIN.** When an item is handed over, the owner is given a 4-digit Return PIN. The owner should share it only once they have the item back and have checked it. The borrower enters it in the app to mark the item as returned; the item is treated as returned from the moment it is entered. Do not hand over an item before you have the PIN: the PIN is how you get your deposit back.
>
> **Deposits paid in the app.** After the Return PIN is entered, the owner has 48 hours to report damage or another problem through the app. If the owner confirms the return, the deposit is refunded straight away. If the owner reports a problem, we hold the deposit and decide under the claim process. If the owner does nothing within 48 hours, the deposit is refunded automatically and the owner can no longer claim against it for that return. An owner who shares the Return PIN before checking the item, or who does not report within 48 hours, may lose the right to a claim for damage that could have been found then.
>
> **No Return PIN.** Without the Return PIN we do not refund a deposit automatically. If the Return PIN cannot be entered (for example the owner is not there), contact support; we may complete the return and refund the deposit after checking the request. After ten wrong tries the PIN is locked and only support can finish the return.
>
> **Deposits handled in person.** For a deposit handled in person, entering the Return PIN completes the return. ShareSwap is not involved in that deposit, so no refund or claim is made through ShareSwap.
>
> **Late returns.** Whether a return is on time is decided by when the Return PIN is entered, not by when the owner confirms or when the deposit is refunded.

## FAQ: proposed questions

**What is the Return PIN?** A 4-digit code that proves an item came back. The owner sees it in the app. Ask for it when you hand the item back, and enter it in the app.

**Why shouldn't I hand over an item before I get the PIN?** The PIN is how your deposit is returned. Without it, nothing is refunded automatically; you would have to contact support.

**I'm the owner. When should I share the PIN?** Only once you have your item back and have checked it. After the borrower enters it you have 48 hours to report damage. If you report nothing, the deposit is refunded automatically.

**What if the owner never gives me the PIN?** Use "Can't get the PIN?" in the app to contact support with your request number filled in. Support can complete the return.

**What if I type the PIN wrongly?** After 5 wrong tries entry is locked for 15 minutes. After 10 wrong tries in total it is locked and you will be asked to contact support.

**What if my deposit was paid in person?** Entering the PIN completes the return right away. ShareSwap is not holding that deposit, so give it back yourself (owners: "If you haven't already, give the deposit back").

**Will I be rated when the 48 hours pass without a report?** No rating is recorded for that return. The normal review is unchanged.

## Points for counsel

1. Is an automatic refund after 48 hours of silence acceptable, and is the wording above enough to remove the owner's claim after it (the Terms already say decisions on deposits are final within ShareSwap)?
2. Is "the item is treated as returned from the moment the PIN is entered" enough for lateness and trust points?
3. Quebec and other consumer-protection rules on a short window to report problems.
4. Whether an owner who shares the PIN early should be told, in the app at the moment of sharing, that they are giving up the 48-hour check (the owner's card already says "Check your item before sharing this PIN. You'll have 48 hours to report damage.").
