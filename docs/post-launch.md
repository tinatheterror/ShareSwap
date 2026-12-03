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
