# Post-launch

Work that was deliberately deferred until after launch, and work that is designed but waiting on something outside the code. Each entry says what is needed.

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

## 3. Universal links / app links for the verification email, and the "Open the app" button

**Goal.** On a phone with the app installed, the "Verify your email" link in the sign-up email opens the app. Without the app, the same link opens the "Email verified" web page (already built). The page's **Open the app** button works the same way: today it is a plain `shareswap://email-verified` link, which does nothing when the app is not installed. Use universal links (iOS) and app links (Android) for it too, and fall back to the App Store or Play Store when the app is not installed.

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

## 6. Long-lead charged borrows: when to take the deposit

A borrow of 4 days or more is a charged deposit, which can be paid as soon as the owner accepts and must be paid within 48 hours of acceptance (otherwise the request is cancelled). For a borrow booked weeks ahead (for example accepted Dec 11 for a Jan 1 start), the borrower's card is charged about three weeks before they get the item.

Decide what to do. Options to weigh:

- Start the 48-hour payment window later for a long lead, for example open payment N days before the start, with the same "Pay deposit - opens ..." wording the holds use.
- Keep payment open from acceptance, but allow it until a later cutoff (for example the day before the start) instead of 48 hours.
- Leave as is, and tell the borrower at booking time that the deposit is charged within 48 hours of acceptance.

Whatever is chosen has to keep the handoff opening rule (12:00 AM Vancouver time the day before the start) and the late handoff cutoff working together, and the deposit timeout in `handoff-deadline-service.ts` (`DEPOSIT_PAYMENT_TIMEOUT_MS`).

## 7. "Powered by Stripe" badge on Payment Methods

**Goal.** Show Stripe's official "Powered by Stripe" badge below the footer of the Payment Methods page, linking to https://stripe.com. Today the mobile Payment Methods header only says "Powered by Stripe" as a subtitle (`app/payment-methods.tsx`) and the cash-out screens have the same words in plain text.

**Checked (stripe.com/newsroom/brand-assets):**
- The badge is downloaded from the newsroom ("Download badges", a zip). Use it as downloaded.
- Stripe suggests linking the badge to stripe.com. It says businesses that use Stripe may show the logo on their checkout pages.
- That page does not say whether the badge may be resized or modified, and it does not list separate light and dark variants. For the wordmark it says not to use any other colour. Everything else is under Stripe's Marks Usage Agreement (stripe.com/marks/legal), which I have not read.

**Before building.** Read the Marks Usage Agreement and confirm the Payment Methods page counts as a place where the badge may be shown. Download the zip and see which variants it has. If it has no dark variant, do not recolour the badge: put it on a background it was made for.

**Then.** Add the unmodified files as static assets, one per variant, switched with the theme; link with `rel="noopener noreferrer"`; give it alt text "Powered by Stripe"; same on the web and mobile Payment Methods screens.

## 8. Convert HEIC/HEIF photo uploads to JPEG on the server

**Problem.** An iPhone photo saved as HEIC cannot be uploaded from a desktop browser. The upload filter only accepts JPEG, PNG, GIF and WebP (`routes/routes.ts`, the multer `fileFilter`), and answers 400 `INVALID_IMAGE_TYPE` ("That photo can't be used (image/heic)..."). Desktop browsers generally cannot decode HEIC, so the web cannot convert it first. The mobile app avoids this because iOS hands over an already-decoded image (`lib/itemFormConstants.ts`).

**Plan**
1. Accept `.heic` and `.heif` (and `image/heic`, `image/heif`, `image/heic-sequence`) in the filter. Browsers often report an empty or `application/octet-stream` type, so also check the file's first bytes (an `ftyp` box with a `heic`, `heix`, `mif1` or `msf1` brand), not only the name and type.
2. Convert to JPEG on the server before anything else sees the file (hashing in `photo-hash.ts`, storage, the AI import), keeping the orientation and applying the same metadata stripping as `image-metadata.ts`.
3. The library matters. Check that the chosen one can really read HEIC: sharp's prebuilt binaries have not included HEIC decoding, so it may need a different package or a libvips build with libheif.
4. Keep the 10 MB limit and bound how many conversions run at once; conversion is CPU and memory heavy.
5. Tests: a real HEIC fixture converts and keeps its orientation; a renamed non-image is still refused; the friendly-error text is updated.

## 9. Combined-payment chargeback gap

Tracked in `docs/todo-combined-payment-chargebacks.md` (opened 2026-11-27). A rental with a charged deposit is now one card payment, but chargeback handling (`findDisputeContext` in `platform-disputes.ts`) tries the rental payout first, so a chargeback after a claim award may be classified as a rental dispute and split the liability wrongly. The effect on the numbers has not been tested.

**To do:** decide how a chargeback on the combined payment splits between the rental part (owner payout and fee) and the deposit part (claim award); make `findDisputeContext` and its readers tell the two roles of one PaymentIntent apart; add the test described in that file. Do this before real members rent with a charged deposit.

## 10. "Currently promised to someone else" note on items

**Goal.** When an item has an accepted request, other members who view it see a plain note that it is promised to someone else for now, so they do not wait on a request that cannot be answered.

**Today.** An item that is out with a neighbour (accepted through to return) stays visible, with requests switched off and a notify-me option (see the status list at the top of `GET /api/items` and `item-active-requests.ts`, `item-availability.ts`). It does not say why.

**Plan.** Show the note on the item page and the browse card, for everyone except the owner and the person the item is promised to. Do not say who it is promised to. Decide whether to show the dates (the lender may not want them public), and what the note says once the item is handed over and returned. Reuse the existing status list so the note and the disabled request button can never disagree.

## 11. Drop `item_condition_verifications` and `isConditionVerified`

The condition-verification feature is retired (`condition-verification-retired.test.ts`). The table and the column are no longer written, but code still reads them:
- `legacy-evidence-cleanup.ts` lists the photos in the table so it can delete the stored files. **Run it to the end before dropping the table**, or those files are orphaned in storage.
- `broken-condition-photos.ts` and `condition-rating-repair.ts` read the table and `is_condition_verified`.
- `account-deletion/anonymize.ts` has a manifest entry for the table.
- The schema in `lib/db` and the retirement test also refer to both.

**Plan.** Finish the evidence cleanup; remove the readers and the manifest entry; drop the schema definitions; add a numbered SQL file in `lib/db/scripts` that drops the table and column, and the matching `ensure...` in `startup-migrations.ts` (production boots from SQL, not drizzle). Check on a scratch database that `drizzle-kit push --verbose --force` then reports no changes.

## 12. Device GPS location detection

**Today.** Location is a postal code. The server turns it into the centre of that postal area (`defaultLatitude` / `defaultLongitude`, `postal-areas.ts`), and distances are shown as approximate.

**Plan.** Add "Use my current location" to the location step on the web (browser Geolocation API, HTTPS only) and mobile (the location permission). Keep the postal code entry as the fallback for a refusal, a timeout, no signal, or a position outside the places ShareSwap is offered.
- Send the coordinates to the server once and have it find the postal area they fall in. Store the postal area, not the exact position, so the "approximate distance" promise stays true.
- Update the permission text in the iOS and Android config, the Privacy Policy, and the App Store and Play data-safety answers (location now collected from the device).
- Tests: permission granted, denied and timed out; a position outside the service area falls back to postal entry.

## 13. Sponsored games: re-enable, and put them back in the tour

**Today.** Three sample games ("Memory Match", "Number Puzzle", "Word Quest", with invented sponsors) are created by the boot when the table is empty. They are hidden with `UPDATE sponsored_games SET is_active = false;` (do not delete them: the boot recreates them, see `docs/pre-deploy-checklist.md`). The mobile Games tab is hidden (`app/(tabs)/_layout.tsx`, `href: null`). The web tour's ShareCoins step still says "...and playing sponsored games" (`lib/onboarding-content/src/index.ts`); the mobile step does not mention them.

**To do**
1. Replace the invented sponsors and the CodePen link with real ones, then set `is_active = true`. Finishing a game pays 3.50 to 5.00 ShareCoins, with a monthly cap of 20 and a "complete your first transaction" rule; check those still suit real sponsors.
2. Show the Games tab on mobile again (`app/(tabs)/_layout.tsx`, `href: null`), and turn the games switch on (next line).
   **Sponsored games: turn the games flag on to show all entry points.** The flag is `GAMES_ENABLED` in the mobile app's `lib/gamesFlags.ts` and the web app's `lib/games-flags.ts` (set both to `true`). It is off for launch, even while a game is active, and controls the "Play Games" items in the web wallet menus, the row on the mobile ShareCoin wallet screen and the "Play games" route in the "Not enough ShareCoins" sheet (web and mobile). With it on, each entry shows whenever a sponsored game is active.
3. Put games back in the mobile ShareCoins step text, and keep the web wording in step with it (both come from the one shared file). The tests that pin the exact tour wording (`onboarding-content.test.ts`, `OnboardingTour.test.tsx`) change with it.
4. Until then, if games stay hidden at launch, take the games sentence out of the web step so the tour does not mention something members cannot find.

## 14. Deferred deep linking for referral codes (e.g. Branch)

**Problem.** A shared referral link opens the invite page (`/register?ref=CODE`), which shows the code and sends the visitor to the App Store or Google Play. Once the app is installed the code is gone: the store install does not carry it, so the friend has to remember or copy the code and type it at sign-up. If the app is already installed, **Already have the app? Open it** (`shareswap://register?ref=CODE`) fills it in, but nothing does for a fresh install.

**What deferred deep linking does.** A link service (Branch is the usual choice; Firebase Dynamic Links is shut down, and AppsFlyer OneLink and Adjust do the same) keeps the code through the store install and hands it to the app the first time it opens. The referral code field is then already filled in, with no copying.

**Plan**
1. Pick the service and create the account. Check the price at the volume we expect, and what it reports about people (it is another place personal data goes: update the Privacy Policy and the App Store and Play data-safety answers).
2. Make the shared link a Branch link that carries `ref=CODE`, with the invite page (`/register?ref=CODE`) as the fallback for desktop and for a visitor who cannot be matched. Keep the invite page: it is also the page people see on a computer.
3. In the app (`expo-router`, `app/register.tsx`): add the Branch SDK (a new native build, not an over-the-air update), read the install parameters at first launch, and put the code in the referral field, the same way `shareswap://register?ref=CODE` does today. Social sign-in already sends the field's code, so Apple and Google sign-up carry it too.
4. Matching is approximate on iOS without the clipboard or a probabilistic match, so keep the visible code and Copy button on the invite page as the fallback, and keep the "Referral code not found" message for a mistyped code.
5. Tests: the code arrives at first launch and fills the field; an unknown or already-used code is handled; a returning user (not a first launch) is not changed.

**Needs from you.** The service account and key, the universal-link setup in item 3 (Apple Team ID and Android SHA-256), and the real App Store and Google Play addresses (the invite page uses placeholders until the app is live).

## 15. Apple sign-in with no name: ask for first and last name

**Today.** A new Apple account Apple sent no name for, on a private relay address, is asked for a first and last name (iPhone and web; `AppleNamePrompt` and `POST /api/auth/apple/complete-name`). Two cases still get a placeholder instead:
- **Real email address, no name.** The display name is made from the address (`generateDisplayName` in `auth.ts`: the letters before the `@`, plus the first letter of the domain, so `maria@live.ca` becomes "Maria L."). That is a guess, and wrong when the address is not the person's name.
- **Android browser flow.** It has no screen of ours to ask on, so a nameless new account is called "Member".

**To do.** Ask for a first and last name in these two cases too, instead of creating "Member" or an address-derived name.
1. Real email with no name: set `requireName` for it as well (`createAccount` in `apple-signin.ts`), so the server answers `name_required` and the app and web ask.
2. Android browser flow: the browser session cannot reach the app, so either serve a small name page from the server that finishes sign-up and then returns to the app with the one-time token, or send the app back with `apple=name_required` plus a short-lived token it can use to finish through `complete-name`.
3. Tests: the name is asked for in both cases, nothing is created until it is given, and an existing member is never asked.

## 16. On-session 3D Secure for deposit holds

**Goal.** A borrower whose bank asks for extra verification (3D Secure) can still place a deposit hold, with the bank's challenge shown in the app.

**Where it stands today**
- A borrow's deposit hold (a borrow of 3 days or less) is confirmed off-session with the saved card (`POST /api/stripe/create-deposit-hold`: `confirm: true`, `off_session: true`). The bank's challenge cannot be shown there, so a card that needs it fails.
- Such a failure is answered with code `CARD_VERIFICATION_REQUIRED` and logged (`deposit hold needs bank verification (3D Secure)`). Both apps show "Your bank needs extra verification for this card. Try a different card." with a link to card settings (`card-verification.ts`).
- Refundable charges (a borrow of 4 days or more, every rental) already handle a challenge: the API answers `requiresAction` with a client secret and the web and mobile sheets confirm it on-session.

**To do.**
1. Create the hold PaymentIntent without `off_session` and return its client secret when it is `requires_action`; confirm it in the web sheet (Stripe Elements) and the mobile sheet (Stripe SDK).
2. After the bank's challenge succeeds, record the hold the way `pay-deposit` does today (the `capture_before` check and the fallback to a refundable charge stay).
3. Count the logged failures first: if few borrowers hit it, this can wait.
4. Tests: a challenged card completes the hold on-session; a failed challenge leaves no hold and no charge.

## 17. Tapping a "review requested" notification should open the review sheet

Tapping a `review_requested` notification should open the review sheet directly, skip the once-per-session limit, and show a short message if the owner already reviewed or the window has closed.

## 18. Bring back Pro when courier launches

Bring back Pro when courier launches: unlimited borrows + free courier deliveries each month, plus the reduced rental fee once rental fees start June 1, 2027.

- Pro is hidden for launch, not removed. The code, the Stripe product and its price are still there. To bring it back, set `PRO_PLAN_AVAILABLE` to `true` in `artifacts/api-server/src/plan-availability.ts`. The status route then reports `proAvailable`, and the plan screens (mobile and web) show the Pro card and the "Most Popular" badge again.
- Members who already have Pro keep it.
- **Pro needs its own store product before the mobile apps can sell it.** The apps sell Member only through In-App Purchase / Play Billing (2026-12-13); the Stripe saved-card sheet that still sits behind the Pro card on mobile must not be the way Pro is bought on iPhone or Android. Add a Pro product to the same subscription group in App Store Connect and Google Play, attach it to a `pro` entitlement in RevenueCat, and teach the server (`revenuecat.ts` reads only the `member` entitlement and `member-entitlements.ts` treats the store as Member-only) and the screen to sell it. Until then Pro stays web-only.
- Re-check the Free card line, the FAQ and the Help screen: they no longer mention Pro or the 4% fee.
- Courier is hidden too, and comes back with it: set `COURIER_AVAILABLE` to `true` in the API's `courier-availability.ts`, the web app's `lib/courier.ts` and the mobile app's `lib/courier.ts`. That restores the "Private courier delivery" button and the `/delivery` page (web), the "Item Exchange Options" and "Who is responsible during delivery?" answers in the FAQ and Help, the Courier Rider badge, the Pro line "$1.50 courier fee waived for 5 deliveries a month", and the Uber Direct routes. The courier wording is kept in the code behind that flag.
- Add Uber Direct back to `docs/legal/privacy-policy.md` when courier launches: the service-providers entry ("**Uber Direct** (delivery): the pickup and drop-off names, addresses and phone numbers, and a description of the parcel."), "Pickup and delivery addresses are shared with the other person in a request, and with the delivery service, when needed to complete it." in "Other members", and "delivery and deposit choices" in the requests line under "Messages and activity".

## 19. Deposit holds

Deposit holds: ask Stripe about extended authorization (Visa online holds only last ~4d18h). If available, turn HOLDS_ENABLED on, use extended auth, and fix the up-front 7-day window check.

- **Today (2026-12-13).** Holds are off for launch: every in-app trust deposit (a borrow of any length) is a refundable charge plus the non-refundable processing fee, like a borrow of 4 days or more. Rentals were always charges. In-person deposits have no fee. All the hold code is still there behind the switch.
- **The switch is in three places, change them together:** `HOLDS_ENABLED` in the API's `deposit-bands.ts` (also sends the apps `maxHeldDays: 0` while off), the web app's `lib/holds-flag.ts` and the mobile app's `lib/holdsFlag.ts`. Tests that exercise holds turn it on with `setHoldsEnabledForTests` (API) or a mock of the flag module (web, mobile); `deposit-holds-off.test.ts`, the web `holds-off.test.tsx` and the mobile `holdsOff*.test` files pin the off behaviour.
- **Why.** A card hold is placed late and lasts about a week, and Visa online holds only last about 4 days 18 hours (this was seen on a real 3-day borrow: the hold expired 34 hours before the borrow's protection window ended, so it fell back to a charge). A borrow needs the hold to cover the return date plus the 24-hour return buffer and the 24-hour claim-review buffer.
- **To do.** (1) Ask Stripe whether extended authorization (`STRIPE_EXTENDED_AUTHORIZATION_WINDOW_HOURS`, `request_extended_authorization`) is available on the account and for which cards. (2) Fix the up-front window check in `create-deposit-hold` (`routes.ts`): it compares the end of the protection window with now plus 7 days (`PRECHECK_AUTHORIZATION_WINDOW_HOURS`), but the real hold window is counted from when the hold is placed and is shorter than 7 days for Visa online; it lets a hold be tried that then has to be cancelled. (3) Turn the three switches on. (4) Check the hold wording again (the Help and FAQ deposit answers, the borrow and pay sheets, `docs/legal/terms-of-service.md` "Deposits") and the reminders that only exist for holds (the "You can now pay the deposit" notification and the Pay deposit button that opens the day before the start).
- **Terms of Service.** `docs/legal/terms-of-service.md` now says every in-app deposit is a refundable charge plus a non-refundable processing fee (open point 7 for counsel). When holds come back, restore the old wording listed at the end of this section and bump the Terms version.
- **Terms of Service wording to restore** (2026-12-13: replaced by the charge-only wording; keep all three together).
  - Payments paragraph sentence: A deposit may be authorised on the borrower's card and released, or captured in whole or in part following a claim.
  - **Deposit holds and charges.** For an in-app borrow of three days or less, the deposit is a hold on the borrower's card, not a charge. The borrower pays it from 12:00 AM (Vancouver time) on the day before the borrow starts, and the owner's handoff code is not shown until the hold is placed. The hold covers the return date plus a day for return processing and a day in which the owner can open a claim. An owner can open a claim on a hold until 24 hours before the hold expires; after that the hold is released and the owner is no longer covered by it. For a borrow of four days or more, and for every rental whatever its length, the deposit is charged to the borrower's card, with the rental payment and the processing fee for a rental, and refunded after a safe return unless a claim is opened. The amounts and which of the two applies are shown before you confirm.
  - **Processing fee.** On every rental, and on a borrow of four days or more where the deposit is charged and refunded instead of held, a single processing fee is added to the payment. It is calculated up front from the card network's cost plus a 25% markup, rounded up to the next five cents, and shown before you confirm. It is calculated on the amount actually charged to your card: for a rental, on the rental payment and the deposit together, which are taken with the fee as one card payment (only the deposit is refunded after a safe return); and for a borrow whose deposit is charged, on the deposit. A deposit that is only held (borrows of three days or less) has no processing fee. The processing fee isn't refundable if you, as the requester, cancel; it is refunded in full if the owner cancels, if a block ends the request, or if the request expires because the handoff code was not entered in time.
- **Counsel notes moved here from the Terms (2026-12-13), for when holds come back.** They were open point (6) in the Terms' "Open points for counsel" list when moved (it is point (7) since the 2026-12-15 renumbering), added 2026-12-05 and updated 2026-12-09:
  > Deposit hold wording (added 2026-12-05; scheduling and thresholds updated 2026-12-09): holds now apply only to in-app borrows of three days or less, and every rental takes a refundable charge. The hold can be paid only from 12:00 AM Vancouver time the day before the start (the button shows when it opens), the owner's handoff code stays hidden until the hold is placed, a hold that fails because the card's bank asks for extra verification is not retried (the borrower is told to use a different card), an owner can open a claim on a hold only until 24 hours before it expires, and the borrower has 48 hours to respond to a claim; check that each of these is disclosed adequately in the Terms ("Deposit holds and charges") and the FAQ. The borrow confirm screens say only "Not a charge. Released after return unless there's a claim." with a "Learn more" link to the FAQ deposit section, which holds the rest (the card may show the hold as pending, the hold lasts until the return date plus two extra days (one for return processing, one for the owner to open a claim), and the deposit may be charged while a claim is reviewed). Check that the short line, with the FAQ one tap away, is adequate disclosure and consent for a card hold, and for a deposit taken when a claim is opened, in each province and state served. The same check applies to the refundable-charge case (a borrow of 4 days or more, and every rental), where the confirm screens and the stored consent message now say only "Charged now. Deposit refunded after return unless there's a claim. Fee isn't refundable." with the same "Learn more" link: confirm it discloses enough that the deposit is a real charge, that the processing fee is not refunded, and that a claim can keep part or all of the deposit. The deposit rows are named "Trust deposit" (borrows) and "Security deposit" (rentals), with "Authorized hold, not charged" (borrows of three days or less only) or "Refundable charge" underneath.
- Before turning holds back on, have counsel review the restored hold wording and the moved counsel notes, then bump the Terms version.
- **Rename the Terms section back.** For launch the section in `docs/legal/terms-of-service.md` is headed "Deposits" (it was "Deposit holds and charges"; nothing in the apps, the FAQ or Help links to it by name or anchor). When holds return, rename it back to "Deposit holds and charges" together with restoring the wording above, and update the places that name it (the counsel open points in the Terms, and this section).

## 20. Platform fee report

Before June 1, 2027: add an admin report of platform fees (from rental_payouts.platform_fee) by month.

## 21. Auto-approve unanswered claims

Consider auto-approving claims when the borrower/renter doesn't respond within 48h, once claim volume grows.

## 22. Push for every in-app notification: one shared helper, then the rest

**The gap.** Notifications are written to the `notifications` table in about 95 places, and each place has to remember to send its own push (`sendPushToUser`). Many forgot: "Rental Payment Ready" was one (fixed), and the list below is the rest. Nothing ties the two together, so a new notification silently ships without a push.

**Already pushed (done).** Rental Payment Ready (and "Rental payment being processed"), Return initiated, Return not received, Return Confirmed, New Terms Proposed, Terms Declined, Dispute Opened, Dispute Resolved (admin resolves in the borrower's favour), Dispute evidence due (to admins).

**Proposed helper.** One function, for example `notifyMember({ userId, type, title, message, itemId, requestId, category, data })`, that writes the notification row and sends the push with the same title and text, and that:
- takes the push **category** (`messages`, `requests`, `payments`, `achievements`, `sharecoins`) as a required argument, so every call decides it and the member's settings apply;
- accepts the open transaction and sends the push only **after it commits** (a push for a rolled-back notification is a lie);
- never throws (a failed push must not undo the notification) and takes an injectable `push`, as the services already do for tests;
- handles the "one event, one push" cases: a caller can pass `push: false` where another push already covers the event (see "Don't push twice" below).
Then replace the direct `insert(notifications)` calls one area at a time, and add a test that fails when a new `insert(notifications)` appears outside the helper.

**Still without a push** (file, then the notice). Decide for each whether it should push; most should, a few are admin or low-value.
- *Payments and wallet:* `wallet-chargebacks.ts` "A payment was disputed" (member copy; admins are pushed from `platform-disputes.ts`), "Dispute decided in your favour / against you", "An amount was recorded as owed to ShareSwap"; `security-claims-service.ts` "Payment reconciliation in progress", the hold-expired notice and four untitled ones; `non-return-recovery.ts` (two); ShareCoin earned or paid in `routes.ts` (+1 ShareCoin earned, swap offset coins).
- *Requests, handoff and returns:* "Offer Withdrawn" (check it is not already covered by the cancel push), "Handoff Confirmed" (PIN handoff), "Delivery Confirmed", "Gift Completed / Received", "How did the return go?" (the review ask, `return-recovery-service.ts`), "Transaction Expired" (`handoff-deadline-service.ts`), "Request cancelled" on account deletion (`account-deletion/service.ts`).
- *Disputes and reports:* "Dispute won / lost" (`platform-disputes.ts`), the admin alerts "deposit hold expired" and "deposit hold expires within 48 hours" (`platform-disputes.ts`), "We reviewed your report" (`reports-service.ts`, two).
- *Trust, reviews, badges and growth:* Trust score changes (gift, swap, rental, borrow return, penalties in `routes.ts`), "Level up" (`trust-score-service.ts`: pushed by the verification flow but not by the route path), New review received, Badge Unlocked (`achievement-awards.ts`), "Your Referral Paid Off!" / "Welcome Bonus!" (pushed by the verification path, not by the scheduled `payPendingReferrals`), "New Match For Your Wishlist", "Swap Match", "Verification Failed".
- *Admin only, probably leave:* `account-deletion/persona-redaction.ts` redaction-failed alert.

**Don't push twice.** These already have a push for the same event, so the helper must be able to skip one:
- *Dispute Opened.* A damage report with a deposit opens a claim, and the borrower is already pushed "A claim was opened — you can respond" (`claim-response-reminders.ts`). The "Dispute Opened" push is sent only when no claim was opened (no deposit).
- *Cancelled requests* push "Request Cancelled" through the cancel service's `deps.push`; expiry and extension-expiry use the same pattern (`deliveries`).
- *Terms Accepted* and *Request Accepted/Declined* are already pushed.

**Found while doing this.**
- **"Earnings on hold" is gone.** `freezeRentalEarnings` had no caller since handoff disputes were removed (`ba20a11a`), so the notification and the push I added to it could never fire. The freeze code, `handoff-dispute-service.ts` and the boot cleanup `stuck-handoff-cleanup.ts` were removed together. If earnings should be protected while a damage claim or a chargeback is open, that is a new rule (see the open question under "Chargebacks" below); it does not need the old freeze.
- "Return Confirmed" is pushed when the return completes. The earlier "Deposit released" / "Return Confirmation Pending" notices written by `updatePendingNotice` share the `return_confirmed` type but are not pushed (they are interim and are replaced by the final notice).

## 23. Chargebacks: ShareSwap absorbs by default

Chargebacks: ShareSwap absorbs by default. Review after launch whether to recover from owners.

Today (`CHARGEBACK_RECOVERY_FROM_OWNERS` unset or not `true`) a Stripe dispute on a renter's payment is recorded in `platform_disputes`, admins are alerted and the owner is asked for evidence, but no member is charged and no wallet changes. With the switch on, the disputed amount becomes a recovery debt on the owner: it blocks withdrawals and is paid from their later earnings. Decide after launch, with real dispute volume, whether to turn it on, and if so whether earnings on a rental with an open dispute should also be held back.

## 24. Remove the last traces of handoff disputes

Handoff disputes, the auto-confirm and the earnings freeze are gone, with their boot cleanup. What is left is data and read-only code, kept because it describes stored rows and is read in many places:
- the statuses `HANDOFF_DISPUTED`, `HANDOFF_FLAGGED` and `AWAITING_HANDOFF_CONFIRM` in the request lanes, item availability, the web and mobile status labels and the admin transaction list;
- the `item_requests` columns `handoff_dispute_at`, `handoff_proof_deadline`, `handoff_proof_owner`, `handoff_proof_borrower` and `handoff_auto_advanced` (shown on the transaction page and in dispute evidence);
- the ShareCoin hold reasons `dispute_released`, `flag_rejected` and `dispute_settled` (allowed by the `sharecoin_holds_reason_check` constraint);
- the wallet ledger kinds `rental_payout_freeze` and `rental_payout_unfreeze` and their labels in `wallet-summary.ts`.
Drop them with a numbered migration once no database holds such rows (production has none: it launches from an empty database).

## 25. A borrow stays DISPUTED after its claim is resolved

A damage report sets the request to `DISPUTED` and opens a claim, and deciding or settling the claim never moved the request. For **rentals** that is now fixed (`rental-claim-completion.ts`: once every claim is resolved the rental is completed, the item listed again and the owner's held earnings released, whichever way the claim went). A **borrow** has no earnings, so it was left alone, but it has the same stuck `DISPUTED` status and its item stays unavailable until an admin completes it by hand (`/api/admin/transactions/:id/override`). Extend `completeRentalsWithResolvedClaims` to `BORROW` once the ShareCoin side (the hold settles at the handoff code, so it should be unaffected) has been checked.
