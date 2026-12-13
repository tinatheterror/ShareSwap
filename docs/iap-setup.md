# Member subscription in the mobile apps: set-up checklist

Member is sold with **In-App Purchase** (iPhone) and **Google Play Billing** (Android) through **RevenueCat**. The web keeps **Stripe Checkout**. The code is built and tested against fakes; nothing here has been tried against the real stores. Do the steps in this order, then run the test plan at the end.

How it works, in short: the app signs the member in to RevenueCat with their ShareSwap user number, the store sells the subscription, RevenueCat tells our server (webhook) and the server asks RevenueCat for the member's state before it believes anything. The server keeps the plan in `users.subscription_tier` as the best of the Stripe plan and the store plan. If both are live, the Stripe one is set to cancel at its period end (no refund) and the member is told: "You were subscribed twice. We've cancelled your web subscription at the end of its current month. Nothing else to do."

Use these names everywhere so the code and the dashboards agree:

| What | Value |
|---|---|
| Subscription group (Apple) | `ShareSwap Member` |
| Product id (Apple and Google) | `shareswap_member_monthly` (any id works: RevenueCat maps it; if you choose another, nothing in our code changes) |
| RevenueCat entitlement | `member` (exact: `MEMBER_ENTITLEMENT` in `revenuecat.ts` and `lib/purchases.ts`) |
| RevenueCat offering | `default`, with a **monthly** package holding the product |
| App user id | the ShareSwap user number, set by the app (never an email) |
| Bundle id / package | `com.shareswap.mobile` |
| Webhook URL | `https://shareswap.app/api/revenuecat/webhook` |

## 1. App Store Connect

1. **Agreements, Tax and Banking:** accept the **Paid Apps Agreement**, add the bank account and tax forms for ShareSwap Marketplace Inc. Subscriptions cannot be tested for real, or sold, until this is Active.
2. **Subscriptions > Create a subscription group** named `ShareSwap Member`. Add the group's localization (display name "ShareSwap Member").
3. **Create the subscription** in that group: reference name `Member monthly`, product id `shareswap_member_monthly`, duration **1 month**.
4. **Price:** base territory **Canada**, **CA$4.99**. Launch is **Canada only**, so no other price is needed.
4a. **App Availability: set the app to Canada only** (App Information / Pricing and Availability > App Availability). Also check the subscription's own availability lists Canada only. If US is added later, set a USD price first (the US storefront bills in USD).
5. **Localization** of the subscription (name "Member", description "Unlimited borrows"), and the **review screenshot** (a screenshot of the Subscription screen on a device) plus review notes for the product.
6. **App Information > Subscription pricing / Terms of Use:** the app links Terms of Use (`https://shareswap.app/terms`) and Privacy Policy on the screen. Put the Privacy Policy URL in App Information too. Using the standard Apple EULA is fine; if you use the custom Terms, add them in the EULA field.
7. **Attach the subscription to the app version** you submit (App Store tab > the version > In-App Purchases and Subscriptions > add). Apple reviews the first subscription together with a build.
8. **In-App Purchase key** (Users and Access > Integrations > In-App Purchase): generate a key. Download the `.p8` (once!), and note the **Key ID** and **Issuer ID**.
9. **App Store Server Notifications:** App Information > App Store Server Notifications > set the **Production** and **Sandbox** URL to the one RevenueCat shows for the iOS app (step 3.4 below), Version 2.
10. **Sandbox testers** (Users and Access > Sandbox): create two (one for you, one to give the reviewer in the notes if you want them to use their own).
11. **In-App Purchase capability** on the App ID `com.shareswap.mobile` (EAS turns it on when it syncs capabilities; confirm it is enabled in Certificates, Identifiers & Profiles).

## 2. Google Play Console

1. **Payments profile / merchant account** linked to the developer account (Setup > Payments profile), with the tax information.
2. **Upload a build with billing to a testing track.** The Play Billing library comes with `react-native-purchases`. Play usually only lets you create subscriptions once an app bundle containing the billing permission has been uploaded (internal testing is enough: `eas submit` uses the `internal` track already).
3. **Monetize > Products > Subscriptions > Create subscription:** product id `shareswap_member_monthly`, name "ShareSwap Member". Add a **base plan**: auto-renewing, billing period **monthly**, price **CAD 4.99**; keep it available in **Canada only** (no other country prices). **Activate** the base plan.
3a. **Release the app in Canada only:** Production (or the testing track) > Countries / regions > select **Canada** only. Add the US later, with a USD price, when launch widens.
4. **Service account for RevenueCat** (so RevenueCat can read purchases): in Google Cloud create a service account in the project linked to Play, enable the **Google Play Android Developer API** and the **Cloud Pub/Sub API**, create a JSON key. In Play Console > Users and permissions invite the service account's email with **View financial data** and **Manage orders and subscriptions**. (It can take hours to take effect.) Keep the JSON for step 3.5.
5. **Real-time developer notifications:** Monetize > Monetization setup > set the Pub/Sub topic name RevenueCat gives you (step 3.5), and send a test notification.
6. **License testers:** Setup > License testing > add the Gmail addresses that will test (their purchases are free test purchases and renew every few minutes).
7. **Data safety / policy:** fill the Purchase history answer in `docs/store-forms.md` ("Added 2026-12-13"). The account-deletion URL is already `https://shareswap.app/delete-account`.

## 3. RevenueCat

1. Create a **project** "ShareSwap".
2. **Add the iOS app** (App Store): bundle id `com.shareswap.mobile`, upload the In-App Purchase key (`.p8`, Key ID, Issuer ID from 1.8). Copy the **public SDK key** (starts `appl_`).
3. **Add the Android app** (Play Store): package `com.shareswap.mobile`, upload the service-account JSON (2.4). Copy the **public SDK key** (starts `goog_`).
4. Copy the **Apple Server Notifications URL** RevenueCat shows for the iOS app into App Store Connect (1.9).
5. Copy the **Google RTDN topic** RevenueCat shows for the Android app into Play Console (2.5).
6. **Products:** import `shareswap_member_monthly` from each store (Product catalog > Products).
7. **Entitlement `member`** with that product (Apple and Google) attached.
8. **Offering `default`** (set as **current**) with a **Monthly** package holding the product.
9. **Project settings > Restore behaviour:** choose **Transfer to new App User ID** (the subscription follows the ShareSwap account that restores it; the server handles the TRANSFER event and clears the old account).
10. **Webhook** (Integrations > Webhooks): URL `https://shareswap.app/api/revenuecat/webhook`, **Authorization header value:** a long random string you make up (for example 40+ random characters). Send events for **Production and Sandbox**. Use "Send test event" once the server has the secret (step 4).
11. **Secret API key** (API keys > + New > **Secret key**, read access to customer information is enough; a v1 secret key `sk_...`): for the server.

## 4. Where the keys go

| Secret / setting | Where | Notes |
|---|---|---|
| `REVENUECAT_WEBHOOK_AUTH` | server secrets (Replit Secrets, production) | the exact string from 3.10. Without it the webhook answers 503 and the server logs a warning at boot (names only). |
| `REVENUECAT_SECRET_KEY` | server secrets (production) | the `sk_...` key from 3.11. Without it the sync endpoint answers 503 and purchases are not recognised; account deletion skips the RevenueCat step. |
| `EXPO_PUBLIC_REVENUECAT_IOS_KEY` | `eas.json` env of the `production` (and `preview`, `development`) profiles | the `appl_...` public key. Public keys are not secret. |
| `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` | same | the `goog_...` public key. |

Without the two public keys a build shows "Not available right now" on the Member button (it never falls back to Stripe on iPhone or Android).

Then **rebuild the apps** (a new EAS build): `react-native-purchases` is a native module, so it is not in the builds already made, and it does not run in Expo Go.

## 5. Test plan (do all of it before submitting)

Sandbox purchases in a build from EAS (`preview` profile, or TestFlight), signed in as a **Free** member.

1. **iPhone, sandbox tester:** the Member button shows the store price; buy; the plan shows Member at once ("Renews on …"); `iap_subscriptions` has a row; the server log shows `[revenuecat] … tier member, source apple`.
2. **Cancel in the sandbox** (Settings > Apple Account > Subscriptions): the screen says "won't renew… keep it until …", and Member ends at the end date (sandbox months last 5 minutes: it ends soon after).
3. **Restore purchases** on a second device / after reinstall: Member comes back.
4. **Android, license tester:** repeat 1-3 (Manage in Google Play opens the Play subscriptions page).
5. **Both sources:** buy Member on the web with Stripe test mode (or use a Stripe Member account), then buy in the app. Within seconds the Stripe subscription shows "cancels at period end" in the Stripe dashboard (no refund, no proration), the member gets the notification, push and email, and the plan stays Member. The web page then shows "Billed through the App Store".
6. **Web first, app later, iOS:** an iPhone signed in to a web-subscribed member sees words only ("You subscribed on the web…"), no button and no link.
7. **Wrong Authorization header:** a webhook with no/incorrect header gets 401 (check in the RevenueCat dashboard's event log after a test event shows 200).
8. **Account deletion** of a member with a store plan: the screen says to cancel in the store; after deletion the RevenueCat customer is gone.
9. **Review notes:** fill `[PRODUCT_ID]`, `[PURCHASE_TEST_EMAIL]` and `[PURCHASE_TEST_PASSWORD]` in `docs/app-review-notes.md` (a Free account for the reviewer's sandbox purchase).

## 6. Things to know

- **A store subscription can only be cancelled by the member, in the store.** ShareSwap can neither cancel nor refund it (refunds go through Apple or Google; a refund removes Member when RevenueCat reports it).
- **Sandbox and test purchases are accepted in production** on purpose: Apple's reviewer buys in the sandbox against the production server. They grant Member like real ones; they cost nobody anything.
- **Price in the app is the store's own price string**, never a hardcoded number, so it is right whichever storefront is added later.
- **Pro** is hidden and stays web-only until it has its own store product (docs/post-launch.md #18).
- **Privacy:** RevenueCat now receives the user number and purchase receipts: the privacy policy, App Store privacy labels and Play Data safety form must say so (docs/store-forms.md, last section).
