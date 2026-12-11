# Post-launch tasks

Work that was deliberately deferred until after launch.

## 1. Web: report and block

Add report and block UI to the web app, matching what mobile already has. Cover:

- item detail page
- wishlist posts
- chat
- member profiles
- reviews

## 2. Separate "Email updated" confirmation page

Confirming a new email address (a change, not a sign-up) currently ends on the same "Email verified" page as sign-up.

- For email changes: title "Email updated", text "Your new email address is confirmed."
- Keep "Email verified" for sign-up.

The page is `artifacts/api-server/src/email-verified-page.ts`; the confirmation handler in `artifacts/api-server/src/auth.ts` serves it for both cases.

## 3. "Open the app" on the email-verified page

The button is a plain `shareswap://email-verified` link. If the app is not installed it does nothing.

- Use universal links (iOS) / app links (Android).
- Fall back to the App Store / Play Store when the app is not installed.

## 4. Decide what happens to a charged deposit when the item is never returned and no claim is opened

For a borrow of 4 days or more, and for every rental, the deposit is charged up front (not held). Today, if the item is never returned and the owner never opens a claim, nothing ever happens to that money:

- The overdue sweep only changes the stage, sends reminders, restricts new borrows (7 days overdue) and applies the trust penalty (15 days). It never refunds or pays out.
- The hold-expiry sweep (`reconcileClaimDeadlines` in `security-claims-service.ts`) only looks at deposits made as holds (`depositMode = "authorization"`), so a charged deposit never expires.
- The only refunds are a confirmed return, a resolved claim, or a cancellation or expiry before the handoff.
- The result: the borrower's deposit stays charged indefinitely, and the owner is not paid unless they open a claim. For a 1–3 day borrow the hold simply expires (`EXPIRED_UNSECURED`) and the borrower is told it was not charged.

Decide a default and build it. Options to weigh:

- Refund the borrower automatically after N days with no claim.
- Pay the owner automatically after N days (riskier for the borrower).
- Keep it as is, but alert staff and both people after N days so someone resolves it.

Also confirm whether a claim on a charged deposit has any time limit (none was found).

## 5. Move "Add condition photos (optional)" to the handoff code screens

Today the link is on the request card in the chat. Move it to the handoff code screens, for both the owner and the borrower, on mobile and web.

- It opens the same photo sheet as now.
- Remove it from the chat card.

## 6. Drop the "How did the return go?" notification, once the review prompt is guaranteed

The notification ("\"ice plant\" is back. Leave a review for the borrower.", type `review_requested`) is not needed as long as the review prompt for sure appears right after the owner's return condition rating prompt.

- First confirm the prompt always shows after the condition rating, on mobile and web, including when the app is reopened between the two steps.
- Then remove the notification.

## 7. Long-lead charged borrows: when to take the deposit

A borrow of 4 days or more is a charged deposit, which can be paid as soon as the owner accepts and must be paid within 48 hours of acceptance (otherwise the request is cancelled). For a borrow booked weeks ahead (for example accepted Dec 11 for a Jan 1 start), the borrower's card is charged about three weeks before they get the item.

Decide what to do. Options to weigh:

- Start the 48-hour payment window later for a long lead, for example open payment N days before the start, with the same "Pay deposit - opens ..." wording the holds use.
- Keep payment open from acceptance, but allow it until a later cutoff (for example the day before the start) instead of 48 hours.
- Leave as is, and tell the borrower at booking time that the deposit is charged within 48 hours of acceptance.

Whatever is chosen has to keep the handoff opening rule (12:00 AM Vancouver time the day before the start) and the late handoff cutoff working together, and the deposit timeout in `handoff-deadline-service.ts` (`DEPOSIT_PAYMENT_TIMEOUT_MS`).

