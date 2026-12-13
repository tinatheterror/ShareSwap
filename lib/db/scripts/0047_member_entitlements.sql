-- Member can now be bought in the mobile app (Apple / Google, through RevenueCat) as well as on the web (Stripe).
--  * users.stripe_tier: the tier of the member's Stripe subscription ('free' when there is none), so the plan can be worked out
--    from both sources without asking Stripe. users.subscription_tier stays the plan the rest of the app reads: the best of the two.
--  * iap_subscriptions: the member's store subscription as RevenueCat reports it, one row per member.
-- Idempotent.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "stripe_tier" text;
UPDATE "users" SET "stripe_tier" = COALESCE("subscription_tier", 'free') WHERE "stripe_tier" IS NULL AND "stripe_subscription_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS iap_subscriptions (
  id                    serial PRIMARY KEY,
  user_id               integer NOT NULL CONSTRAINT iap_subscriptions_user_id_users_id_fk REFERENCES users(id),
  store                 text NOT NULL,
  product_id            text,
  entitlement_expires_at timestamp,
  will_renew            boolean NOT NULL DEFAULT false,
  billing_issue         boolean NOT NULL DEFAULT false,
  last_event_id         text,
  updated_at            timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS iap_subscriptions_user_uidx ON iap_subscriptions (user_id);
