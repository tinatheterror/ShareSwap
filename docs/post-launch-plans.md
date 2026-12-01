# Post-launch plans

Work that is designed but waiting on something outside the code. Each entry says what is needed and what to do once it arrives.

## Universal links for the verification email

**Goal.** On a phone with the app installed, the "Verify your email" link in the sign-up email opens the app. Without the app, the same link opens the "Email verified" web page (already built).

**Where it stands today**
- The email links to `https://<domain>/api/auth/verify-email?token=...` (`api-server/src/mail.ts`). The server verifies the token and returns the "Email verified" page, which has **Open the app** (`shareswap://email-verified`) and **Continue on web**.
- `shareswap://email-verified` opens `app/email-verified.tsx`, which re-reads the account and goes Home. The app also re-reads the account whenever it returns to the foreground.
- The app only has the `shareswap` scheme (`artifacts/shareswap-mobile/app.json`). There is no associated-domains or intent-filter config, so the link always opens in the browser. The page's **Open the app** button is the way into the app until this is done.
- App ids: iOS bundle id `com.shareswap.mobile`, Android package `com.shareswap.mobile`.

**What is needed from you**
1. **Apple Team ID**: developer.apple.com, Membership details (10 characters).
2. **Android SHA-256 certificate fingerprint(s)** of the key that signs the store build: Play Console, App integrity, App signing key certificate (the Play-managed key, not the upload key). If builds are installed outside Play, also the EAS upload/signing key fingerprint (`eas credentials`).
3. **The production domain** the email links use (`CUSTOM_DOMAIN`, currently `shareswap.app` by default in the Apple routes). Universal links only work on a domain you control and serve over HTTPS without redirects.

**Steps once those are in hand**
1. **Server: serve the two association files**, with `Content-Type: application/json`, no redirect, no auth:
   - `/.well-known/apple-app-site-association` (no file extension): `{"applinks":{"details":[{"appIDs":["<TEAMID>.com.shareswap.mobile"],"components":[{"/":"/api/auth/verify-email","?":{"token":"*"}}]}]}}`
   - `/.well-known/assetlinks.json`: `[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"com.shareswap.mobile","sha256_cert_fingerprints":["<SHA-256>"]}}]`
   - Add a test that both are served as JSON from the app root.
2. **App config** (`app.json`): `ios.associatedDomains: ["applinks:<domain>"]` and an Android `intentFilters` entry with `autoVerify: true`, `action: VIEW`, `category: [BROWSABLE, DEFAULT]`, `data: { scheme: "https", host: "<domain>", pathPrefix: "/api/auth/verify-email" }`.
3. **App routing**: the incoming URL is `/api/auth/verify-email?token=...`, which has no screen. Add `app/+native-intent.tsx` (Expo Router) that rewrites that path to `/email-verified?token=...`.
4. **Redeeming the token in the app.** Pick one:
   - Have `email-verified.tsx` call `GET /api/auth/verify-email?token=...` with fetch and ignore the HTML (simplest; the server already verifies on GET), then re-read the account; or
   - add a `POST /api/auth/verify-email` that returns JSON, so errors (invalid or expired link) can be shown in the app. This is cleaner; the expired-link case today only shows the web error toast.
5. **Ship a new native build** (EAS). This cannot go out over the air: associated domains and intent filters are native configuration.

**Things to know**
- The email-change confirmation link is the same URL and will open the app the same way.
- A link tapped inside an in-app browser or a mail app's preview may still open the web page; that is why the page keeps **Open the app**.
- iOS caches the association file when the app is installed. After changing it, test with a fresh install.
- Development builds and Expo Go do not take part; test with a TestFlight or internal-track build.

**Check when done**
- iPhone and Android with the app installed: tapping the email link opens the app, which shows the verified state without a manual refresh.
- Same phone with the app removed: the link shows the "Email verified" page and **Continue on web** works.
- Desktop browser: the page shows and **Continue on web** goes to the signed-in app.
- An expired and an already-used link show a clear message.
