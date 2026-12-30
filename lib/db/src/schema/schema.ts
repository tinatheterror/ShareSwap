import { pgTable, text, serial, bigserial, boolean, timestamp, integer, bigint, decimal, numeric, varchar, index, uniqueIndex, date, jsonb, check } from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { relations, sql } from "drizzle-orm";
import { LEGACY_PAYMENT_CURRENCY } from "../currency";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").unique().notNull(),
  handle: text("handle").unique(), // Auto-generated unique handle (e.g., jessica483) - never changes
  displayName: text("display_name"), // User-editable display name shown on cards, chats, reviews
  displayNameChangedAt: timestamp("display_name_changed_at"), // Last time display name was changed (30-day cooldown)
  password: text("password"), // Made nullable for OAuth/phone auth
  authProvider: text("auth_provider").default("local"), // 'local', 'google', 'phone'
  email: text("email"),
  googleId: text("google_id").unique(),
  appleId: text("apple_id").unique(), // Sign in with Apple: the stable `sub` claim
  phoneNumber: text("phone_number").unique(),
  phoneVerified: boolean("phone_verified").default(false),
  emailVerified: boolean("email_verified").default(false),
  emailVerificationToken: text("email_verification_token"),
  emailVerificationExpires: timestamp("email_verification_expires"),
  pendingEmail: text("pending_email"), // New email awaiting confirmation via link
  passwordResetToken: text("password_reset_token"),
  passwordResetExpires: timestamp("password_reset_expires"),
  isVerified: boolean("is_verified").default(false),
  verifiedAt: timestamp("verified_at"),
  profilePhoto: text("profile_photo"), // URL to uploaded profile photo
  hasUploadedProfilePhoto: boolean("has_uploaded_profile_photo").default(false), // For one-time bonus tracking
  profilePhotoValidationStatus: text("profile_photo_validation_status"), // 'approved', 'rejected', 'pending'
  profilePhotoValidationReason: text("profile_photo_validation_reason"), // Reason for rejection or notes
  shareCoins: decimal("share_coins", { precision: 10, scale: 2 }).default("0.00"),
  trustScore: integer("reputation_score").default(0),
  reputationLevel: text("reputation_level").default("Newcomer"),
  isPremium: boolean("is_premium").default(false),
  premiumExpiresAt: timestamp("premium_expires_at"),
  referralCode: text("referral_code").unique(),
  referredBy: integer("referred_by"),
  smartScansUsed: integer("smart_scans_used").default(0),
  smartScansResetDate: timestamp("smart_scans_reset_date").defaultNow(),
  hasCompletedFirstListing: boolean("has_completed_first_listing").default(false),
  hasCompletedFirstRent: boolean("has_completed_first_rent").default(false),
  hasCompletedFirstLend: boolean("has_completed_first_lend").default(false),
  hasCompletedFirstSwap: boolean("has_completed_first_swap").default(false),
  hasCompletedFirstGift: boolean("has_completed_first_gift").default(false),
  hasCompletedFirstBorrow: boolean("has_completed_first_borrow").default(false),
  hasSeenVerificationNudge: boolean("has_seen_verification_nudge").default(false),
  accountStatus: text("account_status").default("active"), // 'active', 'deactivated', 'pending_deletion', 'banned'
  isAdmin: boolean("is_admin").default(false),
  bannedAt: timestamp("banned_at"),
  // Set when a charge for a non-returned item could not be collected after every retry (0038). While set, the user cannot send borrow or rent requests.
  borrowingRestrictedAt: timestamp("borrowing_restricted_at", { withTimezone: true }),
  borrowingRestrictedReason: text("borrowing_restricted_reason"),
  banReason: text("ban_reason"),
  termsAcceptedAt: timestamp("terms_accepted_at"), // when they last accepted the Terms and Community Guidelines
  termsVersion: text("terms_version"), // which version (see legal-config.ts); null = never
  // Age check (age-of-majority.ts): the date they were confirmed to be of age and the province/state it was judged by. The birth date is never stored.
  ageConfirmedAt: timestamp("age_confirmed_at"),
  ageRegion: text("age_region"),
  lastActiveAt: timestamp("last_active_at"),
  deactivatedAt: timestamp("deactivated_at"),
  deletionRequestedAt: timestamp("deletion_requested_at"),
  fullName: text("full_name"),
  bio: text("bio"),
  location: text("location"),
  phone: text("phone"),
  stripeCustomerId: text("stripe_customer_id"),
  stripePaymentMethodId: text("stripe_payment_method_id"),
  paymentMethodLast4: text("payment_method_last4"),
  paymentMethodBrand: text("payment_method_brand"),
  paymentMethodExpMonth: integer("payment_method_exp_month"),
  paymentMethodExpYear: integer("payment_method_exp_year"),
  paymentMethodAddedAt: timestamp("payment_method_added_at"),
  deviceFingerprint: text("device_fingerprint"), // For referral fraud detection
  rentalBalance: decimal("rental_balance", { precision: 10, scale: 2 }).default("0.00"), // Available balance from rental earnings
  pendingRentalBalance: decimal("pending_rental_balance", { precision: 10, scale: 2 }).default("0.00"), // Pending balance (in escrow)
  stripeConnectedAccountId: text("stripe_connected_account_id"), // For Stripe Connect payouts
  defaultPostalCode: text("default_postal_code"), // Saved location for browsing
  defaultCity: text("default_city"), // Saved city for browsing
  locationRadius: integer("location_radius").default(25), // Search radius in km (5, 25, or custom)
  defaultLatitude: numeric("default_latitude", { precision: 10, scale: 6 }), // Centre of their postal area, set with the location (never typed or sent by the client)
  defaultLongitude: numeric("default_longitude", { precision: 10, scale: 6 }),
  onboardingTutorialCompletedAt: timestamp("onboarding_tutorial_completed_at"), // When they finished or skipped the first-run tour (null: not yet, or replaying); one flag for web and mobile
  hasCompletedLocationSetup: boolean("has_completed_location_setup").default(false), // Track if user completed location setup
  subscriptionTier: text("subscription_tier").default("free"), // 'free', 'member', 'pro'
  stripeSubscriptionId: text("stripe_subscription_id"),
  stripeSubscriptionStatus: text("stripe_subscription_status"), // 'active', 'canceled', 'past_due', etc.
  stripeTier: text("stripe_tier"), // The tier of the Stripe subscription alone (null/'free' without one); subscription_tier is the best of Stripe and the store subscription
  monthlyBorrowCount: integer("monthly_borrow_count").default(0),
  monthlyBorrowResetAt: timestamp("monthly_borrow_reset_at").defaultNow(),
  proDeliveryCount: integer("pro_delivery_count").default(0),
  proDeliveryResetAt: timestamp("pro_delivery_reset_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const reputationActivities = pgTable(
  "reputation_activities",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id").references(() => users.id),
    activityType: text("activity_type").notNull(),
    points: integer("points").notNull(),
    itemId: integer("item_id").references(() => items.id),
    requestId: integer("request_id").references(() => itemRequests.id),
    // Intentionally not a foreign key: repair audits may remove a review without erasing attribution.
    reviewId: integer("review_id"),
    description: text("description").notNull(),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (t) => [
    // Prevents double-application of the same activity for the same request,
    // even under concurrent calls from multiple server instances.
    uniqueIndex("reputation_activities_user_request_type_uidx").on(
      t.userId,
      t.requestId,
      t.activityType,
    ),
  ],
);

export const userReviews = pgTable(
  "user_reviews",
  {
    id: serial("id").primaryKey(),
    reviewerId: integer("reviewer_id").references(() => users.id),
    reviewedUserId: integer("reviewed_user_id").references(() => users.id),
    rating: integer("rating").notNull(),
    comment: text("comment"),
    feedbackTags: text("feedback_tags").array(), // ['reliable', 'on_time', 'as_described']
    transactionId: integer("transaction_id").references(() => itemRequests.id),
    hiddenAt: timestamp("hidden_at"), // moderator hid it from public profiles
    createdAt: timestamp("created_at").defaultNow(),
  },
  (t) => [
    uniqueIndex("user_reviews_reviewer_transaction_uidx").on(
      t.reviewerId,
      t.transactionId,
    ),
  ],
);

export const duplicateReviewRepairAudits = pgTable(
  "duplicate_review_repair_audits",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    reviewerId: integer("reviewer_id").notNull(),
    transactionId: integer("transaction_id").notNull(),
    canonicalReviewId: integer("canonical_review_id").notNull(),
    operatorName: text("operator_name").notNull(),
    reason: text("reason").notNull(),
    removedReviews: jsonb("removed_reviews").notNull(),
    removedReputationActivities: jsonb("removed_reputation_activities").notNull().default(sql`'[]'::jsonb`),
    removedShareCoinTransactions: jsonb("removed_share_coin_transactions").notNull().default(sql`'[]'::jsonb`),
    removedNotifications: jsonb("removed_notifications").notNull().default(sql`'[]'::jsonb`),
    removedUserAchievements: jsonb("removed_user_achievements").notNull().default(sql`'[]'::jsonb`),
    scoreAdjustments: jsonb("score_adjustments").notNull().default(sql`'[]'::jsonb`),
    coinAdjustments: jsonb("coin_adjustments").notNull().default(sql`'[]'::jsonb`),
    repairedAt: timestamp("repaired_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("duplicate_review_repair_audits_group_uidx").on(
      t.reviewerId,
      t.transactionId,
    ),
  ],
);

// Keyed hashes (HMAC-SHA256 of the trimmed, lower-cased email) of banned people whose accounts were deleted, so
// they cannot sign up again. Never holds an address. See BANNED_EMAIL_BLOCK in the account-deletion retention.
export const bannedEmailHashes = pgTable("banned_email_hashes", {
  id: serial("id").primaryKey(),
  emailHash: text("email_hash").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow(),
})

// Keyed hashes (HMAC-SHA256, domain-separated from the email hashes) of the Apple `sub` of banned people whose accounts
// were deleted, so the same Apple ID cannot sign in again. Never holds the sub. Same key as banned_email_hashes.
export const bannedAppleHashes = pgTable("banned_apple_hashes", {
  id: serial("id").primaryKey(),
  subHash: text("sub_hash").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow(),
})

// What Sign in with Apple needs per account beyond users.apple_id: the refresh token (AES-256-GCM encrypted) that
// deletion uses to revoke the grant, and whether Apple forwards mail to the person's private-relay address.
export const appleLinks = pgTable("apple_links", {
  userId: integer("user_id").primaryKey().references(() => users.id),
  refreshTokenEnc: text("refresh_token_enc"),
  emailForwardingEnabled: boolean("email_forwarding_enabled").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
})

// A Stripe Connect account that could not be deleted when its owner's account was deleted (Stripe refuses while the
// account still holds a balance). Staff see these on the admin dashboard; later finalize runs retry until `resolved_at` is set.
export const connectCleanupFailures = pgTable("connect_cleanup_failures", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().unique().references(() => users.id),
  connectedAccountId: text("connected_account_id").notNull(),
  reason: text("reason").notNull(),
  attempts: integer("attempts").notNull().default(1),
  createdAt: timestamp("created_at").defaultNow(),
  lastAttemptAt: timestamp("last_attempt_at").defaultNow(),
  resolvedAt: timestamp("resolved_at"),
})

// Persona inquiries to redact after an account is deleted (0030): retried until Persona confirms. Holds an inquiry id, no personal data.
export const personaRedactions = pgTable("persona_redactions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  // What to redact: an inquiry id, a Persona account id, or (for kind 'account_lookup') the reference id user_<id> to find the accounts of.
  inquiryId: text("inquiry_id").notNull(),
  kind: text("kind").notNull().default("inquiry"), // 'inquiry' | 'account_lookup' | 'account' (0032)
  status: text("status").notNull().default("pending"), // 'pending' | 'redacted' | 'failed' (gave up after the cap, 0031)
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  lastAttemptAt: timestamp("last_attempt_at"),
  redactedAt: timestamp("redacted_at"),
  failedAt: timestamp("failed_at"),
  adminNotifiedAt: timestamp("admin_notified_at"),
}, (table) => ({
  inquiryUidx: uniqueIndex("persona_redactions_inquiry_uidx").on(table.inquiryId),
}));

export const verifications = pgTable("verifications", {
  id: serial("id").primaryKey(),
  userId: serial("user_id").notNull().references(() => users.id),
  fullName: text("full_name"),
  idNumber: text("id_number"),
  personaInquiryId: text("persona_inquiry_id"),
  personaStatus: text("persona_status"),
  status: text("status").default("pending"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const items = pgTable("items", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").references(() => users.id),
  name: text("name").notNull(),
  description: text("description").notNull(),
  category: text("category"),
  brand: text("brand"),
  itemType: text("item_type"),
  condition: text("condition"),
  originalValue: text("original_value"),
  tier: integer("tier"),
  conditionRating: integer("condition_rating").notNull(),
  photos: text("photos").array().notNull(),
  latitude: numeric("latitude", { precision: 10, scale: 8 }),
  longitude: numeric("longitude", { precision: 11, scale: 8 }),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  country: text("country"),
  isLendable: boolean("is_lendable").default(false),
  isSwappable: boolean("is_swappable").default(false),
  isRentable: boolean("is_rentable").default(false),
  isGift: boolean("is_gift").default(false),
  securityDeposit: decimal("security_deposit"),
  lendingDuration: integer("lending_duration"),
  shareCoinsReward: decimal("share_coins_reward").notNull(),
  shareCoinPrice: decimal("share_coin_price", { precision: 10, scale: 2 }),
  dollarsPrice: decimal("dollars_price", { precision: 10, scale: 2 }),
  estimatedValue: decimal("estimated_value", { precision: 10, scale: 2 }),
  replacementValue: integer("replacement_value"),
  // Where the replacement value (the maximum charge for borrow and rent) came from: 'ai' or 'fallback' (the owner's price range midpoint
  // times a condition factor, used when the AI was not sure enough). Null when the item has no value (a swap or gift listing).
  valuationSource: text("valuation_source"),
  // The currency of replacement_value, security_deposit and dollars_price. Existing rows are CAD.
  valuationCurrency: text("valuation_currency").default("CAD").notNull(),
  // How replacement_value was reached (what the AI recognized and said, the re-estimate count, or a pending borrow/rent waiting for the
  // AI); see api-server item-valuation.ts and pending-valuation.ts.
  valuation: jsonb("valuation"),
  isAvailable: boolean("is_available").default(true),
  isSwapped: boolean("is_swapped").default(false),
  isDeleted: boolean("is_deleted").default(false),
  isConditionVerified: boolean("is_condition_verified").default(false),
  wasSmartScanned: boolean("was_smart_scanned").default(false),
  swapDesiredItem: text("swap_desired_item"),
  swapNotifyOnMatch: boolean("swap_notify_on_match").default(false),
  listingExpiresAt: timestamp("listing_expires_at"),
  // Set by a moderator, never by the owner: unlike is_deleted / is_available the owner cannot relist it.
  moderationStatus: text("moderation_status").notNull().default("visible"), // 'visible' | 'removed'
  moderationNote: text("moderation_note"),
  moderatedAt: timestamp("moderated_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  ownerCreatedIdx: index("items_owner_created_idx").on(table.ownerId, table.createdAt),
  availableCreatedIdx: index("items_available_created_idx").on(table.isAvailable, table.createdAt),
  availableRentableIdx: index("items_available_rentable_idx").on(table.isAvailable, table.isRentable),
  availableLendableIdx: index("items_available_lendable_idx").on(table.isAvailable, table.isLendable),
  availableSwappableIdx: index("items_available_swappable_idx").on(table.isAvailable, table.isSwappable),
  locationIdx: index("items_location_idx").on(table.latitude, table.longitude),
}));

export const itemConditionVerifications = pgTable("item_condition_verifications", {
  id: serial("id").primaryKey(),
  itemId: integer("item_id").references(() => items.id),
  verifierId: integer("verifier_id").references(() => users.id),
  actualConditionRating: integer("actual_condition_rating").notNull(),
  notes: text("notes"),
  photos: text("photos").array(),
  status: text("status").default("pending"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const messages = pgTable("messages", {
  id: serial("id").primaryKey(),
  content: text("content").notNull(),
  senderId: integer("sender_id").references(() => users.id),
  receiverId: integer("receiver_id").references(() => users.id),
  isRead: boolean("is_read").default(false).notNull(),
  messageType: text("message_type").default("text").notNull(), // 'text' | 'event'
  metadata: jsonb("metadata"), // for event messages: { eventType, deliveryMethod, depositMethod, startDate, endDate, ... }
  requestId: integer("request_id").references(() => itemRequests.id),
  hiddenAt: timestamp("hidden_at"), // moderator hid it from the recipient; kept as evidence
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  senderCreatedIdx: index("messages_sender_created_idx").on(table.senderId, table.createdAt),
  receiverCreatedIdx: index("messages_receiver_created_idx").on(table.receiverId, table.createdAt),
}));

export const shareCoinsTransactions = pgTable("share_coins_transactions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  amount: decimal("amount").notNull(),
  description: text("description").notNull(),
  transactionType: text("transaction_type").notNull(),
  reviewId: integer("review_id"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  userCreatedIdx: index("share_coins_transactions_user_created_idx").on(table.userId, table.createdAt),
}));

export const platformCommissions = pgTable("platform_commissions", {
  id: serial("id").primaryKey(),
  transactionId: integer("transaction_id").references(() => itemRequests.id),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  commissionRate: decimal("commission_rate", { precision: 5, scale: 4 }).notNull(),
  transactionType: text("transaction_type").notNull(), // 'RENTAL', 'PURCHASE'
  itemId: integer("item_id").references(() => items.id),
  payerId: integer("payer_id").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
});

export const swapCooldowns = pgTable("swap_cooldowns", {
  id: serial("id").primaryKey(),
  userId1: integer("user_id_1").references(() => users.id),
  userId2: integer("user_id_2").references(() => users.id),
  cooldownUntil: timestamp("cooldown_until").notNull(),
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const farmingDetections = pgTable("farming_detections", {
  id: serial("id").primaryKey(),
  userId1: integer("user_id_1").references(() => users.id),
  userId2: integer("user_id_2").references(() => users.id),
  itemId: integer("item_id").references(() => items.id),
  riskLevel: text("risk_level").notNull(), // 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'
  detectionReason: text("detection_reason").notNull(),
  actionTaken: text("action_taken").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const rentalReturns = pgTable("rental_returns", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").references(() => itemRequests.id),
  itemId: integer("item_id").references(() => items.id),
  renterId: integer("renter_id").references(() => users.id),
  ownerId: integer("owner_id").references(() => users.id),
  returnedAt: timestamp("returned_at").defaultNow(),
  commissionCharged: decimal("commission_charged", { precision: 10, scale: 2 }),
  shareCoinsAwarded: integer("share_coins_awarded").default(0),
  status: text("status").default("RETURNED"), // 'RETURNED', 'DAMAGED', 'LOST'
  notes: text("notes"),
});

export const sponsoredGames = pgTable("sponsored_games", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  imageUrl: text("image_url").notNull(),
  rewardAmount: decimal("reward_amount", { precision: 10, scale: 2 }).notNull(),
  sponsorName: text("sponsor_name").notNull(),
  gameUrl: text("game_url").notNull(),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const gameSessions = pgTable("game_sessions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  gameId: integer("game_id").references(() => sponsoredGames.id),
  startedAt: timestamp("started_at").defaultNow(),
  completedAt: timestamp("completed_at"),
  score: integer("score"),
  rewardAmount: decimal("reward_amount", { precision: 10, scale: 2 }),
  status: text("status").default("started"),
});

export const communityChallenges = pgTable("community_challenges", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  challengeType: text("challenge_type").notNull(),
  startDate: timestamp("start_date").notNull(),
  endDate: timestamp("end_date").notNull(),
  rewardAmount: decimal("reward_amount", { precision: 10, scale: 2 }).notNull(),
  status: text("status").default("upcoming"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const challengeParticipants = pgTable("challenge_participants", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  challengeId: integer("challenge_id").references(() => communityChallenges.id),
  currentScore: integer("current_score").default(0),
  currentRank: integer("current_rank"),
  rewardClaimed: boolean("reward_claimed").default(false),
  joinedAt: timestamp("joined_at").defaultNow(),
});

export const itemRequests = pgTable("item_requests", {
  id: serial("id").primaryKey(),
  itemId: integer("item_id").references(() => items.id),
  requesterId: integer("requester_id").references(() => users.id),
  requestType: text("request_type").notNull(),
  status: text("status").default("PENDING").notNull(),
  // Extended status for transaction lifecycle:
  // PENDING -> ACCEPTED -> DEPOSIT_PENDING -> DEPOSIT_CONFIRMED -> AWAITING_HANDOFF_CONFIRM ->
  // HANDOFF_CONFIRMED -> IN_PROGRESS -> RETURN_REQUESTED -> RETURN_CONFIRMED -> COMPLETED
  // Or: REJECTED, CANCELLED, DEPOSIT_FAILED
  message: text("message"),
  startDate: timestamp("start_date"),
  endDate: timestamp("end_date"),
  matchScore: integer("match_score"), // AI matching score for swap requests
  deliveryMethod: text("delivery_method").default("in_person"), // 'in_person'
  depositMethod: text("deposit_method").default("in_app"), // 'in_app' | 'in_person' (borrow only)
  
  // Terms negotiation tracking
  negotiationStatus: text("negotiation_status").default("pending_owner"), // 'pending_owner' | 'counter_proposed' | 'terms_accepted' | 'terms_declined'
  counterDeliveryMethod: text("counter_delivery_method"), // lender's proposed delivery method
  counterDepositMethod: text("counter_deposit_method"), // lender's proposed deposit method
  counterStartDate: timestamp("counter_start_date"), // proposed start date
  counterEndDate: timestamp("counter_end_date"), // proposed end date
  counterProposedAt: timestamp("counter_proposed_at"),
  counterProposedBy: integer("counter_proposed_by"), // user ID who proposed the counter
  termsAcceptedAt: timestamp("terms_accepted_at"),
  termsDeclinedAt: timestamp("terms_declined_at"),
  
  deliveryConfirmed: boolean("delivery_confirmed").default(false),
  deliveryConfirmedAt: timestamp("delivery_confirmed_at"),

  // Deposit tracking
  trustDepositAmount: decimal("trust_deposit_amount", { precision: 10, scale: 2 }), // calculated deposit after trust discount
  trustDepositBaseAmount: decimal("trust_deposit_base_amount", { precision: 10, scale: 2 }), // original deposit before discount
  trustDiscountPercentage: integer("trust_discount_percentage"), // e.g., 20, 40, 60
  requesterTrustScoreSnapshot: integer("requester_trust_score_snapshot"), // trust score at time of request
  depositStatus: text("deposit_status"), // 'pending' | 'authorized' | 'held' | 'released' | 'captured' | 'failed'
  depositPaymentIntentId: text("deposit_payment_intent_id"), // Stripe payment intent ID for the authorization hold
  depositAuthorizedAt: timestamp("deposit_authorized_at"),
  // Exact card-network deadline reported by Stripe for a manual authorization.
  // It is informative only: authorization holds are never renewed by a timer.
  depositAuthorizationExpiresAt: timestamp("deposit_authorization_expires_at"),
  depositRenewalStatus: text("deposit_renewal_status"), // null | 'healthy' | 'failed'
  depositRenewalAttemptedAt: timestamp("deposit_renewal_attempted_at"),
  depositRenewalError: text("deposit_renewal_error"),
  depositRenewalCount: integer("deposit_renewal_count").default(0),
  // Kept until the replaced hold is successfully cancelled. A later sweep can
  // finish cleanup without ever losing the reference to the live new hold.
  depositPreviousPaymentIntentId: text("deposit_previous_payment_intent_id"),
  depositOperationToken: text("deposit_operation_token"),
  depositOperationType: text("deposit_operation_type"),
  depositReleasedAt: timestamp("deposit_released_at"),
  // Set when a claim is opened and the deposit becomes a real charge (or, for a
  // refundable-charge deposit, when that charge is recorded against the claim).
  depositCapturedAmount: decimal("deposit_captured_amount", { precision: 10, scale: 2 }),
  depositCapturedAt: timestamp("deposit_captured_at"),
  depositCardBrand: text("deposit_card_brand"),
  depositCardLast4: text("deposit_card_last4"),
  // Set when the claim resolves: refunded + retained = captured.
  depositRefundedAmount: decimal("deposit_refunded_amount", { precision: 10, scale: 2 }),
  depositRetainedAmount: decimal("deposit_retained_amount", { precision: 10, scale: 2 }),
  // Tracks the most recent deposit-hold PaymentIntent created by /api/rentals/create-payment-hold,
  // before it's confirmed (depositPaymentIntentId above is only set on successful confirmation).
  // depositHoldAttemptNum increments each time a prior attempt's PI is found to be terminally
  // cancelled, so the create-payment-hold idempotency key can change and Stripe will issue a
  // fresh authorization instead of forever returning the same dead PaymentIntent.
  depositHoldAttemptId: text("deposit_hold_attempt_id"),
  depositHoldAttemptNum: integer("deposit_hold_attempt_num").default(0),
  // Immutable selection made at payment/handoff. A refundable charge is only
  // created after the requester explicitly consents to it.
  depositMode: text("deposit_mode"), // 'authorization' | 'refundable_charge'
  depositSelectionState: text("deposit_selection_state"), // 'pending' | 'hold_attempted' | 'consent_required' | 'confirmed'
  depositSelectionReason: text("deposit_selection_reason"),
  depositRequiredProtectionEnd: timestamp("deposit_required_protection_end"),
  depositConsentAt: timestamp("deposit_consent_at"),
  platformFeeChargeId: text("platform_fee_charge_id"), // Stripe charge ID for the immediately-captured platform fee
  // The currency of every Stripe object on this request (deposit hold or charge, rental charge, platform
  // fee). Stamped before the first PaymentIntent is created and never changed after, so a request that
  // started in another currency finishes in it. Existing rows are 'usd'.
  paymentCurrency: text("payment_currency").default(LEGACY_PAYMENT_CURRENCY).notNull(),
  
  // ShareCoin tracking for borrow
  shareCoinAmount: decimal("share_coin_amount", { precision: 10, scale: 2 }), // ShareCoins to be charged
  shareCoinsCharged: boolean("share_coins_charged").default(false),
  shareCoinsChargedAt: timestamp("share_coins_charged_at"),
  
  // Handoff tracking - dual confirmation
  ownerConfirmedHandoff: boolean("owner_confirmed_handoff").default(false),
  ownerConfirmedHandoffAt: timestamp("owner_confirmed_handoff_at"),
  borrowerConfirmedHandoff: boolean("borrower_confirmed_handoff").default(false),
  borrowerConfirmedHandoffAt: timestamp("borrower_confirmed_handoff_at"),
  ownerDeniedHandoff: boolean("owner_denied_handoff").default(false),
  borrowerDeniedHandoff: boolean("borrower_denied_handoff").default(false),
  handoffConfirmDeadline: timestamp("handoff_confirm_deadline"), // deadline for second party to confirm
  handoffAutoAdvanced: boolean("handoff_auto_advanced").default(false), // true if auto-advanced after timeout
  handoffRemindersLevel: integer("handoff_reminders_level").default(0), // 0=none, 1=10min sent, 2=1hr sent, 3=24hr sent
  handoffConfirmedAt: timestamp("handoff_confirmed_at"),
  borrowPeriodStartedAt: timestamp("borrow_period_started_at"),
  // PIN-based handoff confirmation
  acceptedAt: timestamp("accepted_at"),                       // when owner formally accepts
  handoffPin: text("handoff_pin"),                            // 4-digit PIN generated on accept
  pinExpiresAt: timestamp("pin_expires_at", { withTimezone: true }),  // 24h from acceptance
  pinUsed: boolean("pin_used").default(false),                // true once borrower uses PIN
  pinAttempts: integer("pin_attempts").default(0),            // rate-limit tracker
  pinLockedUntil: timestamp("pin_locked_until", { withTimezone: true }), // code entry is locked until then (5 wrong tries = 15 minutes)
  // The most that can be charged if the item is not returned, as the borrower saw and acknowledged it when requesting (0038). Separate from trust_deposit_amount.
  maxLiabilityAmount: decimal("max_liability_amount", { precision: 10, scale: 2 }),
  // The currency of max_liability_amount (the item's valuation currency when the request was made). Existing rows are CAD.
  maxLiabilityCurrency: text("max_liability_currency").default("CAD").notNull(),
  replacementValueAcknowledgedAt: timestamp("replacement_value_acknowledged_at", { withTimezone: true }),
  // When the borrower agreed that their saved card may be charged off-session, up to the maximum, after an approved non-return claim (0038).
  offSessionConsentAt: timestamp("off_session_consent_at", { withTimezone: true }),
  noPinUsed: boolean("no_pin_used").default(false),           // true if fallback to manual
  confirmationMethod: text("confirmation_method"),            // "pin" | "manual"
  // Dispute tracking (Case 5: one confirms + one denies)
  handoffDisputeTriggered: boolean("handoff_dispute_triggered").default(false),
  handoffDisputeAt: timestamp("handoff_dispute_at"),
  handoffProofDeadline: timestamp("handoff_proof_deadline"),
  handoffProofOwner: text("handoff_proof_owner"),   // proof note submitted by owner
  handoffProofBorrower: text("handoff_proof_borrower"), // proof note submitted by borrower

  // Return tracking - dual confirmation
  ownerConfirmedReturn: boolean("owner_confirmed_return").default(false),
  ownerConfirmedReturnAt: timestamp("owner_confirmed_return_at"),
  borrowerConfirmedReturn: boolean("borrower_confirmed_return").default(false),
  borrowerConfirmedReturnAt: timestamp("borrower_confirmed_return_at"),
  returnConfirmDeadline: timestamp("return_confirm_deadline"),
  returnAutoAdvanced: boolean("return_auto_advanced").default(false),
  returnConditionOk: boolean("return_condition_ok"), // true if returned in same condition
  returnDisputeTriggered: boolean("return_dispute_triggered").default(false),
  returnDisputeReason: text("return_dispute_reason"),
  returnDisputePhotoUrl: text("return_dispute_photo_url"),
  isEarlyReturn: boolean("is_early_return").default(false),
  
  // Return tracking
  returnRequestedAt: timestamp("return_requested_at"),
  returnConfirmedAt: timestamp("return_confirmed_at"),
  returnConditionNotes: text("return_condition_notes"),
  returnConditionRating: integer("return_condition_rating"), // 1-5 rating of return condition
  
  // Delay notification tracking (for avoiding late return penalties when borrower communicates)
  returnDelayNotifiedAt: timestamp("return_delay_notified_at"),
  returnDelayReason: text("return_delay_reason"),

  // Actual handoff/return timestamps (separate from booking period startDate/endDate)
  // startDate/endDate = agreed booking window (pricing source, never changes post-handoff)
  // actualHandoffAt/actualReturnAt = when the physical exchange happened
  actualHandoffAt: timestamp("actual_handoff_at"),
  actualReturnAt: timestamp("actual_return_at"),
  // This is intentionally independent of status: lateness must never turn
  // into a financial action merely by advancing a transaction status.
  overdueStage: text("overdue_stage").default("ACTIVE"),
  overdueStageChangedAt: timestamp("overdue_stage_changed_at"),
  returnDeadlineAt: timestamp("return_deadline_at"),
  claimDecisionDeadlineAt: timestamp("claim_decision_deadline_at"),
  settlementStartDeadlineAt: timestamp("settlement_start_deadline_at"),

  // Rental-specific fields
  rentalAmount: decimal("rental_amount", { precision: 10, scale: 2 }), // rental fee in dollars
  rentalProcessingFee: decimal("rental_processing_fee", { precision: 10, scale: 2 }), // 3% processing fee
  rentalPlatformFee: decimal("rental_platform_fee", { precision: 10, scale: 2 }), // platform commission (0% for 2026)

  // Swap item tracking
  swapOfferedItemIds: integer("swap_offered_item_ids").array().default([]),  // requester's offered items (initial)
  swapRequestedItemIds: integer("swap_requested_item_ids").array().default([]),  // owner's extra items requested by requester in initial swap
  counterSwapOwnerItemIds: integer("counter_swap_owner_item_ids").array().default([]), // owner's items in counter
  counterSwapRequesterItemIds: integer("counter_swap_requester_item_ids").array().default([]), // requester's items in counter
  counterNote: text("counter_note"),    // optional note with counter offer
  counterRound: integer("counter_round").default(0), // 0=initial, 1=first counter, 2=second (max)

  // Auto-unarchive tracking: set when a new message arrives on a completed/cancelled/declined thread.
  // The thread stays active until 14 days after this timestamp with no unread messages.
  unarchivedAt: timestamp("unarchived_at"),

  // Expiry: set when a BORROW/RENT request passes its late-handoff cutoff with no
  // handoff and moves to EXPIRED. The reminder timestamp makes the pre-cutoff
  // "hand off soon" notification at-most-once. See request-expiry-service.ts.
  expiredAt: timestamp("expired_at"),
  expiryReminderSentAt: timestamp("expiry_reminder_sent_at"),
  // Why an EXPIRED request expired: "no_handoff_no_deposit" | "no_handoff_deposit_paid".
  expiredReason: text("expired_reason"),

  // Cancellation record, written by the BORROW/RENT cancel route (see cancel-service.ts) and the
  // requester's withdraw. SWAP/GIFT cancels leave these null. SQL: lib/db/scripts/0009_cancellation_record.sql.
  cancelledAt: timestamp("cancelled_at"),
  cancelledBy: integer("cancelled_by"),
  cancelledFromStatus: text("cancelled_from_status"),
  cancelReason: text("cancel_reason"),
  cancelledWithPenalty: boolean("cancelled_with_penalty"),
  cancelDepositState: text("cancel_deposit_state"),

  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  itemIdx: index("item_requests_item_id_idx").on(table.itemId),
  requesterIdx: index("item_requests_requester_id_idx").on(table.requesterId),
  statusIdx: index("item_requests_status_idx").on(table.status),
  createdIdx: index("item_requests_created_at_idx").on(table.createdAt),
}));

export const locationAlerts = pgTable("location_alerts", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  keywords: text("keywords").array().notNull(),
  latitude: numeric("latitude", { precision: 10, scale: 8 }),
  longitude: numeric("longitude", { precision: 11, scale: 8 }),
  radius: integer("radius").default(10), // in kilometers
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const swapMatches = pgTable("swap_matches", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").references(() => itemRequests.id),
  matchedItemId: integer("matched_item_id").references(() => items.id),
  matchScore: integer("match_score").notNull(),
  compatibility: text("compatibility").notNull(), // JSON string with matching details
  createdAt: timestamp("created_at").defaultNow(),
});

export const deliveryArrangements = pgTable("delivery_arrangements", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").references(() => itemRequests.id),
  deliveryType: text("delivery_type").notNull(),
  deliveryFee: decimal("delivery_fee", { precision: 10, scale: 2 }),
  deliveryAddress: text("delivery_address"),
  deliveryDate: timestamp("delivery_date"),
  returnDate: timestamp("return_date"),
  securityDeposit: decimal("security_deposit", { precision: 10, scale: 2 }),
  depositPaid: boolean("deposit_paid").default(false),
  status: text("status").default("PENDING").notNull(),
  qrCodeData: text("qr_code_data"),
  specialInstructions: text("special_instructions"),
  riskAccepted: boolean("risk_accepted").default(false),
  // New fields for delivery and deposit method choices
  deliveryMethod: text("delivery_method"), // 'self_arrange' or 'shareswap_delivery'
  depositMethod: text("deposit_method"), // 'self_arrange' or 'shareswap_deposit'
  uberDeliveryId: text("uber_delivery_id"), // Uber Direct delivery ID
  uberQuoteId: text("uber_quote_id"), // Uber Direct quote ID
  uberTrackingUrl: text("uber_tracking_url"), // Tracking URL from Uber
  stripePaymentIntentId: text("stripe_payment_intent_id"), // Stripe payment hold ID
  stripeDepositStatus: text("stripe_deposit_status"), // 'authorized', 'captured', 'refunded', 'failed'
  deliveryMargin: decimal("delivery_margin", { precision: 10, scale: 2 }), // $2 margin for ShareSwap Delivery
  depositProcessingFee: decimal("deposit_processing_fee", { precision: 10, scale: 2 }), // 5% fee for ShareSwap Deposit
  uberDeliveryFee: decimal("uber_delivery_fee", { precision: 10, scale: 2 }), // Actual Uber charge
  totalDeliveryFee: decimal("total_delivery_fee", { precision: 10, scale: 2 }), // Uber fee + margin
  pickupAddress: text("pickup_address"), // Uber Direct pickup address
  createdAt: timestamp("created_at").defaultNow(),
});

// Achievement System
export const achievements = pgTable("achievements", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description").notNull(),
  badgeIcon: text("badge_icon").notNull(),
  badgeColor: text("badge_color").notNull(),
  pointsRequired: integer("points_required"),
  category: text("category").notNull(), // 'lending', 'borrowing', 'social', 'milestone'
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const userAchievements = pgTable("user_achievements", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  achievementId: integer("achievement_id").references(() => achievements.id),
  reviewId: integer("review_id"),
  earnedAt: timestamp("earned_at").defaultNow(),
  progress: integer("progress").default(0),
  isCompleted: boolean("is_completed").default(false),
}, (table) => ({
  userAchievementUniq: uniqueIndex("user_achievements_user_achievement_uidx").on(table.userId, table.achievementId),
}));

// Immutable snapshots of badge rows archived during operator-reviewed reconciliation.
// Historical rewards and notifications remain in their original tables.
export const duplicateBadgeReconciliationAudits = pgTable(
  "duplicate_badge_reconciliation_audits",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id").notNull(),
    achievementId: integer("achievement_id").notNull(),
    canonicalBadge: jsonb("canonical_badge").notNull(),
    archivedBadges: jsonb("archived_badges").notNull(),
    reviewedRewards: jsonb("reviewed_rewards").notNull(),
    reviewedNotifications: jsonb("reviewed_notifications").notNull(),
    expectedShareCoins: numeric("expected_share_coins").notNull(),
    targetShareCoins: numeric("target_share_coins").notNull(),
    correctionTransaction: jsonb("correction_transaction"),
    operatorName: text("operator_name").notNull(),
    reason: text("reason").notNull(),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("duplicate_badge_reconciliation_audits_user_achievement_uidx")
      .on(table.userId, table.achievementId),
  ],
);

// Wishlist Offers — tracks which users have tapped "I Have This Item!" on a community wishlist card
export const wishlistOffers = pgTable("wishlist_offers", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).notNull(),
  wishlistId: integer("wishlist_id").references(() => wishlists.id, { onDelete: "cascade" }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  userWishlistUniq: uniqueIndex("wishlist_offers_user_wishlist_uniq").on(table.userId, table.wishlistId),
  userIdx: index("wishlist_offers_user_idx").on(table.userId),
}));

export type InsertWishlistOffer = typeof wishlistOffers.$inferInsert;
export type SelectWishlistOffer = typeof wishlistOffers.$inferSelect;

// Item Wishlists
export const wishlists = pgTable("wishlists", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  itemName: text("item_name").notNull(),
  description: text("description"),
  category: text("category"),
  needType: text("need_type").default("borrow"), // comma-separated: 'borrow', 'rent', 'swap', 'gift'
  maxShareCoinPrice: decimal("max_share_coin_price", { precision: 10, scale: 2 }),
  maxDollarPrice: decimal("max_dollar_price", { precision: 10, scale: 2 }),
  preferredLocation: text("preferred_location"),
  neededDate: date("needed_date"),
  returnDate: date("return_date"),
  urgency: text("urgency").default("normal"), // 'low', 'normal', 'high', 'urgent'
  isActive: boolean("is_active").default(true),
  isPrivate: boolean("is_private").default(false), // Hide requester identity until they send a request
  hiddenAt: timestamp("hidden_at"), // a moderator hid it; unlike is_active the owner cannot turn it back on
  createdAt: timestamp("created_at").defaultNow(),
});

// Referral System
export const referrals = pgTable("referrals", {
  id: serial("id").primaryKey(),
  referrerId: integer("referrer_id").references(() => users.id),
  referredUserId: integer("referred_user_id").references(() => users.id),
  referralCode: text("referral_code").notNull(),
  rewardAmount: decimal("reward_amount", { precision: 10, scale: 2 }).default("10.00"),
  isRewardClaimed: boolean("is_reward_claimed").default(false),
  completedFirstTransaction: boolean("completed_first_transaction").default(false),
  referrerDeviceFingerprint: text("referrer_device_fingerprint"), // Device fingerprint of the referrer at their last login
  referredDeviceFingerprint: text("referred_device_fingerprint"), // Device fingerprint of referred user at signup
  firstTransactionId: integer("first_transaction_id"), // ID of the qualifying transaction
  firstTransactionType: text("first_transaction_type"), // 'BORROW', 'RENT', 'SWAP', 'GIFT'
  rewardedAt: timestamp("rewarded_at"), // When the bonus was awarded
  referredVerifiedAt: timestamp("referred_verified_at"), // When the friend became fully Verified (ID and card): the moment the referral was decided
  rewardOutcome: text("reward_outcome"), // null: friend not Verified yet. 'paid', 'monthly_cap' (counts, pays nothing), or 'blocked_same_device' / 'blocked_same_card' / 'blocked_self'
  createdAt: timestamp("created_at").defaultNow(),
});

// Premium Subscriptions
export const subscriptionPlans = pgTable("subscription_plans", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  monthlyPrice: decimal("monthly_price", { precision: 10, scale: 2 }).notNull(),
  annualPrice: decimal("annual_price", { precision: 10, scale: 2 }),
  features: text("features").array().notNull(),
  discountPercentage: integer("discount_percentage").default(10),
  priorityAccess: boolean("priority_access").default(true),
  lowerFees: boolean("lower_fees").default(true),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const userSubscriptions = pgTable("user_subscriptions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  planId: integer("plan_id").references(() => subscriptionPlans.id),
  startDate: timestamp("start_date").defaultNow(),
  endDate: timestamp("end_date").notNull(),
  paymentMethod: text("payment_method"), // 'card', 'paypal', etc.
  status: text("status").default("active"), // 'active', 'cancelled', 'expired'
  autoRenew: boolean("auto_renew").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const rentalPayouts = pgTable("rental_payouts", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).notNull(),
  requestId: integer("request_id").references(() => itemRequests.id),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  rentalAmount: decimal("rental_amount", { precision: 10, scale: 2 }).notNull(),
  platformFee: decimal("platform_fee", { precision: 10, scale: 2 }).default("0.00"),
  processingFee: decimal("processing_fee", { precision: 10, scale: 2 }).default("0.00"),
  netAmount: decimal("net_amount", { precision: 10, scale: 2 }).notNull(),
  status: text("status").default("pending"), // 'pending', 'held', 'released', 'paid_out', 'disputed'
  kind: text("kind").default("rental").notNull(), // 'rental' | 'extension' (a paid extension's earnings; never refunded automatically)
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  stripeTransferId: text("stripe_transfer_id"),
  releasedAt: timestamp("released_at"),
  paidOutAt: timestamp("paid_out_at"),
  disputeStatus: text("dispute_status"),
  disputeReason: text("dispute_reason"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const rentalPayoutRelations = relations(rentalPayouts, ({ one }) => ({
  user: one(users, {
    fields: [rentalPayouts.userId],
    references: [users.id],
  }),
  request: one(itemRequests, {
    fields: [rentalPayouts.requestId],
    references: [itemRequests.id],
  }),
}));

export const userRelations = relations(users, ({ many }) => ({
  verifications: many(verifications),
  sentMessages: many(messages, { relationName: "sender" }),
  receivedMessages: many(messages, { relationName: "receiver" }),
  items: many(items),
  itemVerifications: many(itemConditionVerifications, { relationName: "verifier" }),
  transactions: many(shareCoinsTransactions),
  challengeParticipations: many(challengeParticipants),
  reputationActivities: many(reputationActivities),
  receivedReviews: many(userReviews, { relationName: "reviewedUser" }),
  givenReviews: many(userReviews, { relationName: "reviewer" }),
}));

export const verificationRelations = relations(verifications, ({ one }) => ({
  user: one(users, {
    fields: [verifications.userId],
    references: [users.id],
  }),
}));

export const messageRelations = relations(messages, ({ one }) => ({
  sender: one(users, {
    fields: [messages.senderId],
    references: [users.id],
    relationName: "sender",
  }),
  receiver: one(users, {
    fields: [messages.receiverId],
    references: [users.id],
    relationName: "receiver",
  }),
}));

export const itemRelations = relations(items, ({ one, many }) => ({
  owner: one(users, {
    fields: [items.ownerId],
    references: [users.id],
  }),
  conditionVerifications: many(itemConditionVerifications),
  requests: many(itemRequests)
}));

export const itemConditionVerificationRelations = relations(itemConditionVerifications, ({ one }) => ({
  item: one(items, {
    fields: [itemConditionVerifications.itemId],
    references: [items.id],
  }),
  verifier: one(users, {
    fields: [itemConditionVerifications.verifierId],
    references: [users.id],
    relationName: "verifier",
  }),
}));

export const sponsoredGameRelations = relations(sponsoredGames, ({ many }) => ({
  sessions: many(gameSessions),
}));

export const gameSessionRelations = relations(gameSessions, ({ one }) => ({
  user: one(users, {
    fields: [gameSessions.userId],
    references: [users.id],
  }),
  game: one(sponsoredGames, {
    fields: [gameSessions.gameId],
    references: [sponsoredGames.id],
  }),
}));

export const userChallengeRelations = relations(users, ({ many }) => ({
  challengeParticipations: many(challengeParticipants),
}));

export const challengeRelations = relations(communityChallenges, ({ many }) => ({
  participants: many(challengeParticipants),
}));

export const challengeParticipantRelations = relations(challengeParticipants, ({ one }) => ({
  user: one(users, {
    fields: [challengeParticipants.userId],
    references: [users.id],
  }),
  challenge: one(communityChallenges, {
    fields: [challengeParticipants.challengeId],
    references: [communityChallenges.id],
  }),
}));

export const itemRequestRelations = relations(itemRequests, ({ one }) => ({
  item: one(items, {
    fields: [itemRequests.itemId],
    references: [items.id],
  }),
  requester: one(users, {
    fields: [itemRequests.requesterId],
    references: [users.id],
  }),
  deliveryArrangement: one(deliveryArrangements, {
    fields: [itemRequests.id],
    references: [deliveryArrangements.requestId],
  }),
}));

export const deliveryArrangementRelations = relations(deliveryArrangements, ({ one }) => ({
  request: one(itemRequests, {
    fields: [deliveryArrangements.requestId],
    references: [itemRequests.id],
  }),
}));

export const reputationActivityRelations = relations(reputationActivities, ({ one }) => ({
  user: one(users, {
    fields: [reputationActivities.userId],
    references: [users.id],
  }),
  item: one(items, {
    fields: [reputationActivities.itemId],
    references: [items.id],
  }),
}));

export const userReviewRelations = relations(userReviews, ({ one }) => ({
  reviewer: one(users, {
    fields: [userReviews.reviewerId],
    references: [users.id],
  }),
  reviewedUser: one(users, {
    fields: [userReviews.reviewedUserId],
    references: [users.id],
  }),
  transaction: one(itemRequests, {
    fields: [userReviews.transactionId],
    references: [itemRequests.id],
  }),
}));


export const insertUserSchema = createInsertSchema(users);
export const selectUserSchema = createSelectSchema(users);
export type InsertUser = typeof users.$inferInsert;
export type SelectUser = typeof users.$inferSelect;

export const insertVerificationSchema = createInsertSchema(verifications);
export const selectVerificationSchema = createSelectSchema(verifications);
export type InsertVerification = typeof verifications.$inferInsert;
export type SelectVerification = typeof verifications.$inferSelect;

export const insertMessageSchema = createInsertSchema(messages);
export const selectMessageSchema = createSelectSchema(messages);
// ── Content safeguards ──

// One row per (blocker, blocked). Either direction hides each from the other.
export const userBlocks = pgTable("user_blocks", {
  id: serial("id").primaryKey(),
  blockerId: integer("blocker_id").notNull().references(() => users.id),
  blockedId: integer("blocked_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  pairUidx: uniqueIndex("user_blocks_pair_uidx").on(table.blockerId, table.blockedId),
  blockedIdx: index("user_blocks_blocked_idx").on(table.blockedId),
}));

// The member's store (Apple or Google) subscription as RevenueCat reports it, one row per member (0047). The entitlement is live while
// entitlement_expires_at is in the future; RevenueCat keeps it live through a billing grace period. users.subscription_tier is worked out from this and Stripe.
export const iapSubscriptions = pgTable("iap_subscriptions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  store: text("store").notNull(), // 'app_store' | 'play_store'
  productId: text("product_id"),
  entitlementExpiresAt: timestamp("entitlement_expires_at"),
  willRenew: boolean("will_renew").notNull().default(false),
  billingIssue: boolean("billing_issue").notNull().default(false),
  lastEventId: text("last_event_id"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  userUidx: uniqueIndex("iap_subscriptions_user_uidx").on(table.userId),
}));

// Consent to send a kind of content to OpenAI, one row per (person, AI feature). The feature keys and the text the person
// agreed to are defined by the API server (ai-consent.ts); `version` says which text, so a change asks again.
export const aiConsents = pgTable("ai_consents", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  feature: text("feature").notNull(),
  version: text("version").notNull(),
  consentedAt: timestamp("consented_at").defaultNow().notNull(),
}, (table) => ({
  userFeatureUidx: uniqueIndex("ai_consents_user_feature_uidx").on(table.userId, table.feature),
}));

// The saved answer of an AI item valuation, keyed by a hash of the photos, details, condition and country, so the same item listed again
// gets the same value (0040, 0041). Holds only the AI's estimate and short fingerprints of the photos, nothing about a person.
export const valuationCache = pgTable("valuation_cache", {
  key: text("key").primaryKey(),
  // The item's category, condition, country and the AI settings, hashed; the photos' fingerprints are compared inside it (0041).
  scope: text("scope").notNull(),
  imageSignatures: text("image_signatures").array().notNull(),
  answer: jsonb("answer").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  scopeIdx: index("valuation_cache_scope_idx").on(table.scope, table.createdAt),
}));

// Explicit consent to ID and face data being collected for identity verification, with the version of the text agreed to (0029).
export const biometricConsents = pgTable("biometric_consents", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  version: text("version").notNull(),
  consentedAt: timestamp("consented_at").defaultNow().notNull(),
}, (table) => ({
  userUidx: uniqueIndex("biometric_consents_user_uidx").on(table.userId),
}));

// Alerts for the admin inbox waiting to be emailed in a limited number of emails (0033). payload: ids and reasons, no personal data.
export const adminAlertQueue = pgTable("admin_alert_queue", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull(),
  payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  sentAt: timestamp("sent_at"),
}, (table) => ({
  unsentIdx: index("admin_alert_queue_unsent_idx").on(table.kind, table.id).where(sql`${table.sentAt} IS NULL`),
}));

export const CONTENT_REPORT_TARGET_TYPES = ["user", "item", "message", "review", "wishlist"] as const;
export const CONTENT_REPORT_REASONS = ["spam", "harassment", "hate", "sexual", "violence", "illegal", "scam", "other"] as const;

export const contentReports = pgTable("content_reports", {
  id: serial("id").primaryKey(),
  reporterId: integer("reporter_id").references(() => users.id),
  targetType: text("target_type").notNull(), // CONTENT_REPORT_TARGET_TYPES
  targetId: integer("target_id").notNull(),
  targetUserId: integer("target_user_id").references(() => users.id), // the author, so the queue can group by person
  reason: text("reason").notNull(), // CONTENT_REPORT_REASONS
  details: text("details"),
  snapshot: jsonb("snapshot"), // the text / photo URLs at report time: content can be edited or deleted afterwards
  status: text("status").notNull().default("open"), // 'open' | 'actioned' | 'dismissed'
  resolvedBy: integer("resolved_by").references(() => users.id),
  resolvedAt: timestamp("resolved_at"),
  resolutionNote: text("resolution_note"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  statusCreatedIdx: index("content_reports_status_created_idx").on(table.status, table.createdAt),
  targetUserIdx: index("content_reports_target_user_idx").on(table.targetUserId),
  // One open report per reporter and target, so repeating a report is idempotent.
  openUidx: uniqueIndex("content_reports_open_uidx").on(table.reporterId, table.targetType, table.targetId).where(sql`status = 'open'`),
}));

// Audit log of every moderator action.
export const moderationActions = pgTable("moderation_actions", {
  id: serial("id").primaryKey(),
  adminId: integer("admin_id").references(() => users.id),
  action: text("action").notNull(), // 'remove_item' | 'restore_item' | 'hide_review' | 'hide_message' | 'warn_user' | 'ban_user' | 'unban_user' | 'dismiss_report'
  targetType: text("target_type").notNull(),
  targetId: integer("target_id").notNull(),
  reportId: integer("report_id").references(() => contentReports.id),
  note: text("note"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  targetIdx: index("moderation_actions_target_idx").on(table.targetType, table.targetId),
}));

export type InsertMessage = typeof messages.$inferInsert;
export type SelectMessage = typeof messages.$inferSelect;

export const insertItemSchema = createInsertSchema(items);
export const selectItemSchema = createSelectSchema(items);
export type InsertItem = typeof items.$inferInsert;
export type SelectItem = typeof items.$inferSelect;

export const insertItemConditionVerificationSchema = createInsertSchema(itemConditionVerifications);
export const selectItemConditionVerificationSchema = createSelectSchema(itemConditionVerifications);
export type InsertItemConditionVerification = typeof itemConditionVerifications.$inferInsert;
export type SelectItemConditionVerification = typeof itemConditionVerifications.$inferSelect;

export const insertShareCoinsTransactionSchema = createInsertSchema(shareCoinsTransactions);
export const selectShareCoinsTransactionSchema = createSelectSchema(shareCoinsTransactions);
export type InsertShareCoinsTransaction = typeof shareCoinsTransactions.$inferInsert;
export type SelectShareCoinsTransaction = typeof shareCoinsTransactions.$inferSelect;

export const insertSponsoredGameSchema = createInsertSchema(sponsoredGames);
export const selectSponsoredGameSchema = createSelectSchema(sponsoredGames);
export type InsertSponsoredGame = typeof sponsoredGames.$inferInsert;
export type SelectSponsoredGame = typeof sponsoredGames.$inferSelect;

export const insertGameSessionSchema = createInsertSchema(gameSessions);
export const selectGameSessionSchema = createSelectSchema(gameSessions);
export type InsertGameSession = typeof gameSessions.$inferInsert;
export type SelectGameSession = typeof gameSessions.$inferSelect;

export const insertCommunityChallengechema = createInsertSchema(communityChallenges);
export const selectCommunityChallengechema = createSelectSchema(communityChallenges);
export type InsertCommunityChallenge = typeof communityChallenges.$inferInsert;
export type SelectCommunityChallenge = typeof communityChallenges.$inferSelect;

export const insertChallengeParticipantSchema = createInsertSchema(challengeParticipants);
export const selectChallengeParticipantSchema = createSelectSchema(challengeParticipants);
export type InsertChallengeParticipant = typeof challengeParticipants.$inferInsert;
export type SelectChallengeParticipant = typeof challengeParticipants.$inferSelect;

export const insertItemRequestSchema = createInsertSchema(itemRequests);
export const selectItemRequestSchema = createSelectSchema(itemRequests);
export type InsertItemRequest = typeof itemRequests.$inferInsert;
export type SelectItemRequest = typeof itemRequests.$inferSelect;

export const insertDeliveryArrangementSchema = createInsertSchema(deliveryArrangements);
export const selectDeliveryArrangementSchema = createSelectSchema(deliveryArrangements);
export type InsertDeliveryArrangement = typeof deliveryArrangements.$inferInsert;
export type SelectDeliveryArrangement = typeof deliveryArrangements.$inferSelect;

export const insertReputationActivitySchema = createInsertSchema(reputationActivities);
export const selectReputationActivitySchema = createSelectSchema(reputationActivities);
export type InsertReputationActivity = typeof reputationActivities.$inferInsert;
export type SelectReputationActivity = typeof reputationActivities.$inferSelect;

export const insertUserReviewSchema = createInsertSchema(userReviews);
export const selectUserReviewSchema = createSelectSchema(userReviews);
export type InsertUserReview = typeof userReviews.$inferInsert;
export type SelectUserReview = typeof userReviews.$inferSelect;


export const notifications = pgTable("notifications", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  type: varchar("type", { length: 50 }).notNull(), // 'item_request', 'request_accepted', 'request_declined', etc.
  title: varchar("title", { length: 255 }).notNull(),
  message: text("message").notNull(),
  itemId: integer("item_id").references(() => items.id),
  requestId: integer("request_id").references(() => itemRequests.id),
  reviewId: integer("review_id"),
  isRead: boolean("is_read").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  userIdx: index("notifications_user_id_idx").on(table.userId),
  userReadIdx: index("notifications_user_read_idx").on(table.userId, table.isRead),
  createdIdx: index("notifications_created_at_idx").on(table.createdAt),
}));

export type InsertNotification = typeof notifications.$inferInsert;
export type SelectNotification = typeof notifications.$inferSelect;

export const extensionRequests = pgTable("extension_requests", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").notNull().references(() => itemRequests.id),
  borrowerId: integer("borrower_id").notNull().references(() => users.id),
  ownerId: integer("owner_id").notNull().references(() => users.id),
  requestedEndDate: timestamp("requested_end_date").notNull(),
  previousEndDate: timestamp("previous_end_date"),
  approvedEndDate: timestamp("approved_end_date"),
  approvedBy: integer("approved_by").references(() => users.id),
  depositProtectionReviewRequired: boolean("deposit_protection_review_required").default(false).notNull(),
  status: text("status").default("pending").notNull(), // pending | accepted | declined | payment_failed
  message: text("message"),
  // A rental extension is paid: the extra days' rental price and the processing fee, charged to the renter when the owner accepts.
  rentalAmount: decimal("rental_amount", { precision: 10, scale: 2 }),
  processingFee: decimal("processing_fee", { precision: 10, scale: 2 }),
  paymentStatus: text("payment_status"), // charging | charged | failed (null: a free borrow extension)
  paymentAttempts: integer("payment_attempts").default(0).notNull(),
  paymentIntentId: text("payment_intent_id"),
  paymentError: text("payment_error"),
  chargedAt: timestamp("charged_at"),
  respondedAt: timestamp("responded_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type InsertExtensionRequest = typeof extensionRequests.$inferInsert;
export type SelectExtensionRequest = typeof extensionRequests.$inferSelect;

/** Append-only record of overdue, claim, and settlement lifecycle events. */
export const requestLifecycleEvents = pgTable("request_lifecycle_events", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").notNull().references(() => itemRequests.id),
  eventType: text("event_type").notNull(),
  actorId: integer("actor_id").references(() => users.id),
  idempotencyKey: text("idempotency_key").notNull(),
  details: jsonb("details"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  requestCreatedIdx: index("request_lifecycle_events_request_created_idx").on(table.requestId, table.createdAt),
  idempotencyUniq: uniqueIndex("request_lifecycle_events_idempotency_uniq").on(table.idempotencyKey),
}));

/**
 * ShareCoins reserved for an accepted borrow or swap (0034). Accepting reserves what the payer will owe; the payer's spendable
 * balance is their balance minus their ACTIVE holds; the handoff SETTLES the hold (the coins move, exactly this amount) and every
 * way the request can end RELEASES it. `kind` is only BORROW or SWAP: rentals are paid in money and borrow deposits are card
 * authorizations, so neither holds ShareCoins. At most one ACTIVE hold per request. A request that has a hold cannot be deleted (ON DELETE RESTRICT): delete the hold first. Design: docs/sharecoin-funds-design.md.
 */
export const SHARECOIN_HOLD_KINDS = ["BORROW", "SWAP"] as const;
export const SHARECOIN_HOLD_STATUSES = ["ACTIVE", "SETTLED", "RELEASED"] as const;
export const SHARECOIN_HOLD_SETTLE_REASONS = ["handoff_manual", "handoff_pin", "handoff_auto", "dispute_settled"] as const;
export const SHARECOIN_HOLD_RELEASE_REASONS = ["cancelled", "expired", "deposit_timeout", "account_deleted", "dispute_released", "flag_rejected", "request_ended", "migration"] as const;
export const shareCoinHolds = pgTable("sharecoin_holds", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").notNull().references(() => itemRequests.id, { onDelete: "restrict" }),
  payerId: integer("payer_id").notNull().references(() => users.id),
  receiverId: integer("receiver_id").notNull().references(() => users.id),
  kind: text("kind").notNull(),
  amount: integer("amount").notNull(),
  status: text("status").notNull().default("ACTIVE"),
  reason: text("reason"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  resolvedAt: timestamp("resolved_at"),
}, (table) => ({
  activeRequestUniq: uniqueIndex("sharecoin_holds_active_request_uidx").on(table.requestId).where(sql`${table.status} = 'ACTIVE'`),
  payerActiveIdx: index("sharecoin_holds_payer_active_idx").on(table.payerId).where(sql`${table.status} = 'ACTIVE'`),
  kindCheck: check("sharecoin_holds_kind_check", sql`${table.kind} IN ('BORROW', 'SWAP')`),
  statusCheck: check("sharecoin_holds_status_check", sql`${table.status} IN ('ACTIVE', 'SETTLED', 'RELEASED')`),
  amountCheck: check("sharecoin_holds_amount_check", sql`${table.amount} > 0`),
  reasonCheck: check("sharecoin_holds_reason_check", sql`(${table.status} = 'ACTIVE' AND ${table.reason} IS NULL) OR (${table.status} = 'SETTLED' AND ${table.reason} IN ('handoff_manual', 'handoff_pin', 'handoff_auto', 'dispute_settled')) OR (${table.status} = 'RELEASED' AND ${table.reason} IN ('cancelled', 'expired', 'deposit_timeout', 'account_deleted', 'dispute_released', 'flag_rejected', 'request_ended', 'migration'))`),
}));

// Problem reports (0037): a swap handoff, a borrow or rental pickup or return that one person reported as a problem. One OPEN dispute per
// request and stage; each person adds one statement (reason + details + up to 5 private photos). Gifts have no dispute flow.
export const PROBLEM_REPORT_STAGES = ["handoff", "pickup", "return"] as const;
export const PROBLEM_REPORT_TRANSACTION_TYPES = ["swap", "borrow", "rent"] as const;
export const PROBLEM_REPORT_REASON_KEYS = ["no_show", "not_as_described", "damaged", "wrong_item", "other", "not_returned", "returned_late", "returned_damaged", "wrong_item_returned", "payment_issue", "deposit_dispute"] as const;
export const disputes = pgTable("disputes", {
  id: serial("id").primaryKey(),
  transactionId: integer("transaction_id").notNull().references(() => itemRequests.id, { onDelete: "cascade" }),
  transactionType: text("transaction_type").notNull(),
  stage: text("stage").notNull(),
  openedBy: integer("opened_by").notNull().references(() => users.id),
  status: text("status").notNull().default("open"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  resolvedAt: timestamp("resolved_at"),
}, (table) => ({
  openUniq: uniqueIndex("disputes_open_transaction_stage_uidx").on(table.transactionId, table.stage).where(sql`${table.status} = 'open'`),
  transactionIdx: index("disputes_transaction_idx").on(table.transactionId),
  typeCheck: check("disputes_transaction_type_check", sql`${table.transactionType} IN ('swap', 'borrow', 'rent')`),
  stageCheck: check("disputes_stage_check", sql`(${table.transactionType} = 'swap' AND ${table.stage} = 'handoff') OR (${table.transactionType} IN ('borrow', 'rent') AND ${table.stage} IN ('pickup', 'return'))`),
  statusCheck: check("disputes_status_check", sql`${table.status} IN ('open', 'resolved')`),
}));

export const disputeStatements = pgTable("dispute_statements", {
  id: serial("id").primaryKey(),
  disputeId: integer("dispute_id").notNull().references(() => disputes.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id),
  reason: text("reason").notNull(),
  details: text("details").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  onePerUser: uniqueIndex("dispute_statements_dispute_user_uidx").on(table.disputeId, table.userId),
  reasonCheck: check("dispute_statements_reason_check", sql`${table.reason} IN ('no_show', 'not_as_described', 'damaged', 'wrong_item', 'other', 'not_returned', 'returned_late', 'returned_damaged', 'wrong_item_returned', 'payment_issue', 'deposit_dispute')`),
}));

export const disputePhotos = pgTable("dispute_photos", {
  id: serial("id").primaryKey(),
  statementId: integer("statement_id").notNull().references(() => disputeStatements.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  statementIdx: index("dispute_photos_statement_idx").on(table.statementId),
}));

// The optional "before" photos either person adds at pickup of a borrow or rental (up to 5 each).
export const transactionConditionPhotos = pgTable("transaction_condition_photos", {
  id: serial("id").primaryKey(),
  transactionId: integer("transaction_id").notNull().references(() => itemRequests.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id),
  url: text("url").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  transactionIdx: index("transaction_condition_photos_transaction_idx").on(table.transactionId),
}));

export const securityClaims = pgTable("security_claims", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").notNull().references(() => itemRequests.id),
  ownerId: integer("owner_id").notNull().references(() => users.id),
  borrowerId: integer("borrower_id").notNull().references(() => users.id),
  claimType: text("claim_type").notNull(),
  status: text("status").notNull().default("OPEN"),
  reason: text("reason").notNull(),
  evidence: jsonb("evidence").notNull().default(sql`'[]'::jsonb`),
  borrowerResponse: text("borrower_response"),
  // Up to 5 private claim-evidence photos the borrower attached to their response (0042).
  borrowerEvidence: jsonb("borrower_evidence").notNull().default(sql`'[]'::jsonb`),
  borrowerRespondedAt: timestamp("borrower_responded_at"),
  borrowerNotifiedAt: timestamp("borrower_notified_at"),
  responseDeadlineAt: timestamp("response_deadline_at"),
  requestedAmount: decimal("requested_amount", { precision: 10, scale: 2 }).notNull(),
  approvedAmount: decimal("approved_amount", { precision: 10, scale: 2 }),
  decisionReason: text("decision_reason"),
  decidedBy: integer("decided_by").references(() => users.id),
  decidedAt: timestamp("decided_at"),
  depositPaymentIntentId: text("deposit_payment_intent_id"),
  settlementStatus: text("settlement_status").notNull().default("PENDING"),
  // Why settlement_status is MANUAL_REVIEW (CAPTURE_FAILED, HOLD_EXPIRED or RELEASE_FAILED); null otherwise.
  manualReviewReason: text("manual_review_reason"),
  // Non-return recovery (0038): the part of an approved non-return claim above the deposit, charged to the borrower's saved card.
  additionalAmount: decimal("additional_amount", { precision: 10, scale: 2 }),
  additionalChargeStatus: text("additional_charge_status"), // PENDING | CHARGED | FAILED | INDETERMINATE | EXHAUSTED; null = nothing to charge
  additionalChargeAttempts: integer("additional_charge_attempts").notNull().default(0),
  additionalChargeNextAttemptAt: timestamp("additional_charge_next_attempt_at", { withTimezone: true }),
  additionalChargeError: text("additional_charge_error"),
  additionalPaymentIntentId: text("additional_payment_intent_id"),
  additionalChargedAt: timestamp("additional_charged_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  requestIdx: index("security_claims_request_idx").on(table.requestId),
  statusIdx: index("security_claims_status_idx").on(table.status),
  // At most one unresolved claim per request. Declared to match the index already in the database.
  oneActivePerRequest: uniqueIndex("security_claims_one_active_per_request").on(table.requestId)
    .where(sql`status = ANY (ARRAY['OPEN'::text, 'CUSTOMER_RESPONSE_PENDING'::text, 'UNDER_REVIEW'::text, 'APPROVED'::text, 'PROCESSING'::text])`),
}));

export const depositSettlementOperations = pgTable("deposit_settlement_operations", {
  id: serial("id").primaryKey(),
  claimId: integer("claim_id").references(() => securityClaims.id),
  requestId: integer("request_id").notNull().references(() => itemRequests.id),
  operationKey: text("operation_key").notNull(),
  status: text("status").notNull().default("PENDING"),
  approvedAmount: decimal("approved_amount", { precision: 10, scale: 2 }).notNull(),
  retainedAmount: decimal("retained_amount", { precision: 10, scale: 2 }).notNull().default("0"),
  releasedAmount: decimal("released_amount", { precision: 10, scale: 2 }).notNull().default("0"),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  stripeCaptureId: text("stripe_capture_id"),
  stripeRefundId: text("stripe_refund_id"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at"),
  // The claim award credited to the owner's wallet when this operation settled (0018). Null = nothing credited.
  walletCreditedAmount: decimal("wallet_credited_amount", { precision: 10, scale: 2 }),
  walletCreditedAt: timestamp("wallet_credited_at"),
}, (table) => ({
  operationKeyUniq: uniqueIndex("deposit_settlement_operations_operation_key_uniq").on(table.operationKey),
  requestIdx: index("deposit_settlement_operations_request_idx").on(table.requestId),
}));

/** The wallet ledger (0019): a signed row per change to users.rental_balance, written in the same transaction. */
export const walletTransactions = pgTable("wallet_transactions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  kind: text("kind").notNull(), // 'rental_payout' | 'claim_award' | 'withdrawal' | 'withdrawal_reversal'
  amountCents: integer("amount_cents").notNull(), // signed: + credit, - debit
  currency: text("currency").notNull().default("cad"),
  requestId: integer("request_id").references(() => itemRequests.id),
  claimId: integer("claim_id").references(() => securityClaims.id),
  rentalPayoutId: integer("rental_payout_id").references(() => rentalPayouts.id),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  idempotencyKeyUniq: uniqueIndex("wallet_transactions_idempotency_key_uniq").on(table.idempotencyKey),
  userIdx: index("wallet_transactions_user_idx").on(table.userId, table.createdAt),
}));

export type WalletTransaction = typeof walletTransactions.$inferSelect;

/** One row per Stripe dispute charged to a member's wallet (0021). Owed = principal + fee - collected while open or lost. */
export const walletChargebacks = pgTable("wallet_chargebacks", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  disputeId: text("dispute_id").notNull(),
  paymentIntentId: text("payment_intent_id"),
  requestId: integer("request_id").references(() => itemRequests.id),
  currency: text("currency").notNull(),
  principalCents: integer("principal_cents").notNull(),
  feeCents: integer("fee_cents").notNull().default(0),
  collectedCents: integer("collected_cents").notNull().default(0),
  status: text("status").notNull().default("open"), // 'open' | 'won' | 'lost'
  createdAt: timestamp("created_at").notNull().defaultNow(),
  closedAt: timestamp("closed_at"),
  // 'dispute': taken because of a Stripe dispute (only while CHARGEBACK_RECOVERY_FROM_OWNERS is on).
  // 'recovery': an admin recorded it against the member for proven fraud or misconduct (0022); reason and created_by say why and who.
  kind: text("kind").notNull().default("dispute"),
  reason: text("reason"),
  createdBy: integer("created_by").references(() => users.id),
}, (table) => ({
  disputeIdUniq: uniqueIndex("wallet_chargebacks_dispute_id_uniq").on(table.disputeId),
  userIdx: index("wallet_chargebacks_user_idx").on(table.userId, table.status),
}));

export type WalletChargeback = typeof walletChargebacks.$inferSelect;

/**
 * Every Stripe dispute, kept on the PLATFORM side (0022). ShareSwap absorbs the loss: loss_amount_cents and loss_fee_cents are what
 * the platform is out of pocket, and nothing here touches a member's wallet. review_status 'pending_admin' keeps the rental's deposit
 * hold in place (see claimDepositTerminalAction) until an admin has looked at the case.
 */
export const platformDisputes = pgTable("platform_disputes", {
  id: serial("id").primaryKey(),
  disputeId: text("dispute_id").notNull(),
  paymentIntentId: text("payment_intent_id"),
  requestId: integer("request_id").references(() => itemRequests.id),
  ownerId: integer("owner_id").references(() => users.id),
  borrowerId: integer("borrower_id").references(() => users.id),
  reason: text("reason"), // Stripe's reason code, e.g. fraudulent, product_not_received
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  feeCents: integer("fee_cents").notNull().default(0),
  outcome: text("outcome").notNull().default("open"), // 'open' | 'won' | 'lost'
  returnedCents: integer("returned_cents").notNull().default(0), // what Stripe gave back to the platform when it was won
  lossAmountCents: integer("loss_amount_cents").notNull().default(0), // the disputed amount the platform is out
  lossFeeCents: integer("loss_fee_cents").notNull().default(0), // Stripe's dispute fee the platform is out
  rentalWasOpen: boolean("rental_was_open").notNull().default(false),
  reviewStatus: text("review_status").notNull().default("pending_admin"), // 'pending_admin' | 'reviewed'
  reviewNote: text("review_note"),
  reviewedBy: integer("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at"),
  evidenceDueBy: timestamp("evidence_due_by"),
  evidenceRequestedAt: timestamp("evidence_requested_at"),
  evidenceSubmittedToStripeAt: timestamp("evidence_submitted_to_stripe_at"),
  // Set when the admins were alerted that Stripe's evidence deadline, or the deposit authorization, is within 48 hours (0023).
  evidenceDueAlertSentAt: timestamp("evidence_due_alert_sent_at"),
  authExpiryAlertSentAt: timestamp("auth_expiry_alert_sent_at"),
  // The deposit authorization expired while the dispute was unreviewed (0024): nothing can be collected through it any more.
  urgentManualReview: boolean("urgent_manual_review").notNull().default(false),
  depositUncollectibleAt: timestamp("deposit_uncollectible_at"),
  // An admin closed the rental operationally while the dispute stays open (0024). No money moves.
  rentalCompletedAt: timestamp("rental_completed_at"),
  rentalCompletedBy: integer("rental_completed_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  closedAt: timestamp("closed_at"),
}, (table) => ({
  disputeIdUniq: uniqueIndex("platform_disputes_dispute_id_uniq").on(table.disputeId),
  requestIdx: index("platform_disputes_request_idx").on(table.requestId, table.reviewStatus),
}));

export type PlatformDispute = typeof platformDisputes.$inferSelect;

/** A member's account flagged for an admin to look at (0022); for now only a dispute on their payment raises one. */
export const accountReviewFlags = pgTable("account_review_flags", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  source: text("source").notNull(), // 'dispute'
  disputeId: text("dispute_id").notNull(),
  requestId: integer("request_id").references(() => itemRequests.id),
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at"),
  resolvedBy: integer("resolved_by").references(() => users.id),
}, (table) => ({
  userDisputeUniq: uniqueIndex("account_review_flags_user_dispute_uniq").on(table.userId, table.disputeId),
}));

/** What the owner sent in answer to the request for evidence on a dispute (0022). */
// A private photo an owner uploaded as dispute evidence (0025). Only the uploader and admins can read it, through its token.
export const evidenceUploads = pgTable("evidence_uploads", {
  id: serial("id").primaryKey(),
  token: text("token").unique(),
  storageKey: text("storage_key"),
  contentType: text("content_type"),
  // What it is for (0026): dispute_evidence, claim_evidence or return_dispute. Each flow only accepts its own.
  purpose: text("purpose").notNull().default("dispute_evidence"),
  userId: integer("user_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const disputeEvidence = pgTable("dispute_evidence", {
  id: serial("id").primaryKey(),
  disputeId: text("dispute_id").notNull(),
  userId: integer("user_id").notNull().references(() => users.id),
  note: text("note"),
  photoUrls: text("photo_urls").array(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  disputeIdx: index("dispute_evidence_dispute_idx").on(table.disputeId),
}));

export const itemAvailabilitySubscribers = pgTable("item_availability_subscribers", {
  id: serial("id").primaryKey(),
  itemId: integer("item_id").notNull().references(() => items.id),
  userId: integer("user_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  notifiedAt: timestamp("notified_at"),
}, (table) => ({
  itemUserUniq: uniqueIndex("item_availability_subscribers_item_user_uniq").on(table.itemId, table.userId),
}));

export type InsertItemAvailabilitySubscriber = typeof itemAvailabilitySubscribers.$inferInsert;
export type SelectItemAvailabilitySubscriber = typeof itemAvailabilitySubscribers.$inferSelect;

// Push Tokens — one row per device; allows a single user to receive notifications
// on multiple devices. Tokens are upserted on registration and deleted when
// Expo reports DeviceNotRegistered.
export const userPushTokens = pgTable("user_push_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  token: text("token").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tokenUniq: uniqueIndex("user_push_tokens_token_uniq").on(table.token),
  userIdx: index("user_push_tokens_user_id_idx").on(table.userId),
}));

export type InsertUserPushToken = typeof userPushTokens.$inferInsert;
export type SelectUserPushToken = typeof userPushTokens.$inferSelect;

// Notification Preferences — per-category opt-outs for push notifications
export const userNotificationPrefs = pgTable("user_notification_prefs", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).notNull(),
  messages: boolean("messages").default(true).notNull(),
  requests: boolean("requests").default(true).notNull(),
  payments: boolean("payments").default(true).notNull(),
  achievements: boolean("achievements").default(true).notNull(),
  sharecoins: boolean("sharecoins").default(true).notNull(),
  returnDeadlines: boolean("return_deadlines").default(true).notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  userUniq: uniqueIndex("user_notification_prefs_user_uniq").on(table.userId),
}));

export type InsertUserNotificationPrefs = typeof userNotificationPrefs.$inferInsert;
export type SelectUserNotificationPrefs = typeof userNotificationPrefs.$inferSelect;


// What a BORROW/RENT cancel or expiry released or refunded, one row per Stripe object, with the
// Stripe processing fee the platform absorbed (read from Stripe's balance transaction, never assumed).
// Written in the same transaction that cancels or expires the request. See request-refunds.ts and
// lib/db/scripts/0009_cancellation_record.sql.
export const requestRefunds = pgTable("request_refunds", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").notNull(),
  trigger: text("trigger").notNull(), // 'cancel' | 'expiry'
  kind: text("kind").notNull(), // 'deposit_hold_release' | 'deposit_refund' | 'platform_fee_refund' | 'rental_refund'
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  stripeRefundId: text("stripe_refund_id"),
  amountCents: bigint("amount_cents", { mode: "number" }),
  currency: text("currency").default(LEGACY_PAYMENT_CURRENCY).notNull(),
  chargeFeeCents: bigint("charge_fee_cents", { mode: "number" }),
  feeReturnedCents: bigint("fee_returned_cents", { mode: "number" }),
  absorbedFeeCents: bigint("absorbed_fee_cents", { mode: "number" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  refundIdUniq: uniqueIndex("request_refunds_refund_id_uidx").on(table.stripeRefundId).where(sql`${table.stripeRefundId} IS NOT NULL`),
  requestIdx: index("request_refunds_request_idx").on(table.requestId),
  createdIdx: index("request_refunds_created_idx").on(table.createdAt),
}));

export type SelectRequestRefund = typeof requestRefunds.$inferSelect;

// The Return PIN of a borrow or rental (0049): shown to the owner, typed by the borrower to hand the item back. Its own table so the
// code is never part of a request row sent to the borrower. entered_at is when the borrower typed it (the return time for lateness and
// trust points); refund_due_at is 48 hours later for an in-app deposit (null for one handled in person).
export const returnPins = pgTable("return_pins", {
  requestId: integer("request_id").primaryKey().references(() => itemRequests.id, { onDelete: "cascade" }),
  pin: text("pin").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  wrongSinceLock: integer("wrong_since_lock").default(0).notNull(),
  wrongTotal: integer("wrong_total").default(0).notNull(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  supportLockedAt: timestamp("support_locked_at", { withTimezone: true }),
  enteredAt: timestamp("entered_at", { withTimezone: true }),
  refundDueAt: timestamp("refund_due_at", { withTimezone: true }),
});


// Canadian forward sortation areas (the first three characters of a postal code), seeded from GeoNames (CC-BY 4.0) by 0044.
// Location setup and listings look an area up here; there is no outside geocoder.
export const postalAreas = pgTable("postal_areas", {
  fsa: varchar("fsa", { length: 3 }).primaryKey(),
  name: text("name").notNull(),
  province: varchar("province", { length: 2 }).notNull(),
  latitude: numeric("latitude", { precision: 10, scale: 6 }).notNull(),
  longitude: numeric("longitude", { precision: 10, scale: 6 }).notNull(),
});
