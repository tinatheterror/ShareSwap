import { AI_MODELS, noteAiFailure } from "../ai-models.js";
import { ensureUsableCustomer } from "../stripe-customer.js";
import { createLazyStripe } from "../stripe-lazy-client";
import { createPersonaClient } from "../account-deletion/persona-redaction";
import { allUploadedBy, readPrivateUpload, savePrivateUpload, type PrivateFilePurpose } from "../private-files";
import { buildEvidenceBundle, ownerEvidenceRequests, submitOwnerEvidence } from "../dispute-evidence";
import { alertDisputeDeadlines, completeRentalOperationally, listOpenAccountFlags, listPlatformDisputes, markDisputeReviewed, noteDepositUncollectible } from "../platform-disputes";
import { createRecoveryDebt, RECOVERY_DEBT_WITHDRAWAL_CODE, RecoveryDebtBlocksWithdrawal } from "../wallet-chargebacks";
import { attachAsDefault, CardOwnershipError, dbCardStore, syncCardWithStripe, cardIsUsableBeforeCharge, READD_CARD_MESSAGE } from "../card-sync";
import sharp from 'sharp';
import type { Express } from "express";
import { createServer, type Server } from "http";
import * as uberDirect from "../uber-direct";
import { randomBytes } from "crypto";
import { setupAuth, hashPassword, comparePasswords, accountIsBlocked } from "../auth";
import { trustDepositDiscountPercent } from "../trust-deposit-discount";
import { ACTIVE_ITEM_REQUEST_STATUSES, activeRequestStatus, itemEditState, itemEditStates, ITEM_LOCKED_ACTIVE_REQUEST_CODE, ITEM_LOCKED_ACTIVE_REQUEST_MESSAGE, OWNER_EDIT_DECLINE_MESSAGE, PENDING_REQUEST_STATUS, PENDING_REQUESTS_DECLINE_CODE, pendingDeclineWarning, pendingRequestTriggers, VALUATION_CHANGED_CODE, ITEM_HAS_ACCEPTED_REQUEST_CODE, ITEM_HAS_ACCEPTED_REQUEST_MESSAGE, ITEM_HAS_ACCEPTED_REQUEST_OTHER_MESSAGE, ItemHasAcceptedRequestError, assertNoOtherAcceptedRequest, itemIdsBlockingAccept, requestBlockingAccept } from "../item-active-requests";
import { CANCELLATION_FLAG_THRESHOLD, CANCELLATION_FLAG_WINDOW_DAYS, listCancellationFlags } from "../cancellation-flags";
import { db, pool, PLATFORM_CURRENCY , walletTransactions} from "@workspace/db";
import { currencyForNewCharge, recordCurrency, stampPaymentCurrency } from "../payment-currency";
import { awardAchievementOnce } from "../achievement-awards";
import {
  verifications,
  messages,
  items,
  users,
  shareCoinHolds,
  shareCoinsTransactions,
  notifications,
} from "@workspace/db";
import { eq, and, or, desc, asc, sql, gte, lt, ne, isNull, isNotNull, inArray, notInArray, ilike } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { notifySwapMatches } from "../swap-match.js";
import { WebSocket, WebSocketServer } from "ws";
import { connectedClients } from "../ws-registry";
import { MAX_RADIUS_KM, MIN_RADIUS_KM, NOT_IN_CANADA_MESSAGE, areaFromPostalInput, normalizeRadius, resolveItemLocation } from "../postal-areas";
import { accountIsPubliclyVisible, accountVisibleSql, blockedBetweenSql, publiclyVisibleItem, reviewVisibleSql, usersAreBlocked } from "../content-visibility";
import { blockUser, listBlockedUsers, unblockUser } from "../blocks-service";
import { createReport, listReports, reportQueueStats, resolveReport } from "../reports-service";
import { reportLimiter } from "../report-limit";
import { moderationEmail } from "../moderation-config";
import { registerSupportContactRoutes } from "../support-contact";
import { announceReport, sweepAdminAlerts } from "../moderation-alerts";
import { MAX_MESSAGE_LENGTH, messageLimiter } from "../message-limit";
import { unverifiedWishlistLimiter } from "../wishlist-limit";
import { inviteLookupLimiter } from "../referral-invite-limit";
import { COUNTED_OUTCOMES, findReferrerByCode, inviterLabel } from "../referrals";
import { rejectDisallowedText } from "../content-policy";
import { TERMS_VERSION } from "../legal-config";
import { publicUserGuard } from "../public-user-guard";
import { banUser, removeItem, restoreItem, unbanUser } from "../moderation-service";
import { log } from "../vite";
import multer from "multer";
import { uploadToStorage, deleteFromStorage } from "../storage";
import { cleanupOrphanPhotos } from "../orphan-photo-cleanup";
import { bufferToCleanDataUrl, sniffImageType, stripDataUrl, UnsupportedImageError } from "../image-metadata";
import path from "path";
import * as express from "express";
import { connectCleanupFailures } from "@workspace/db";
import { matchCatalog } from "../lib/lib/baby-catalog";
import { sponsoredGames, gameSessions } from "@workspace/db";
import { communityChallenges, challengeParticipants } from "@workspace/db";
import { returnPins, itemRequests, deliveryArrangements, extensionRequests, securityClaims, requestLifecycleEvents, depositSettlementOperations } from "@workspace/db";
import { reputationActivities, userReviews } from "@workspace/db";
import { locationAlerts, swapMatches, swapCooldowns, farmingDetections, rentalReturns, platformCommissions, wishlists, wishlistOffers, referrals, rentalPayouts, achievements, userAchievements, itemAvailabilitySubscribers, userNotificationPrefs, userPushTokens } from "@workspace/db";
import session from "express-session";
import { sessionSettings, store } from "../auth";
import { computeActiveStatus, computeActiveStatusFromDb, computeResponseTime } from "../user-stats";
import type { InsertItem } from "@workspace/db";
import connectPgSimple from "connect-pg-simple";
import { recommendationEngine } from "../recommendation-engine";
import { addSimplifiedRoutes } from "../simplified-routes";
import { addConditionPhotoRoutes, conditionPhotosFor } from "../condition-photos";
import { installErrorHandlers } from "../friendly-errors";
import { requireCurrentTerms } from "../terms-enforcement";
import { AI_CONSENT_REQUIRED_CODE, AI_FEATURES, aiConsentRequiredMessage, hasAiConsent, registerAiConsentRoutes, requireAiConsent } from "../ai-consent";
import { BIOMETRIC_CONSENT_REQUIRED_CODE, BIOMETRIC_CONSENT_REQUIRED_MESSAGE, hasBiometricConsent, registerBiometricConsentRoutes } from "../biometric-consent";
import { refuseIfPersonaSandboxInProduction } from "../persona-key-guard";
import { computeAuthoritativeRentalPricing } from "../rental-pricing";
import { EXTENSION_EXPIRY_INTERVAL_MS, autoDeclineExpiredExtensions, extensionDeadline, extensionQuote, respondToExtension, retryExtensionPayment, type ExtensionDelivery } from "../rental-extensions";
import { platformConfig, calculateCommission } from "../platform-config";
import { AntiFarmingSystem } from "../anti-farming-system";
import { sendPushToUser, sendPushToUsers } from "../push-notifications";
import { sendVerificationEmail, sendEmailChangeVerificationEmail, sendEmailChangeAlertEmail } from "../mail";
import { fullVerificationRejection } from "../verification-gate";
import { computeVerification, getIdVerificationSummary, getVerificationForUser } from "../verification";
import { getDeletionEligibility } from "../account-deletion/eligibility";
import { classifyRequestLane, deriveCompletedAt, REVIEW_WINDOW_DAYS } from "../request-lanes";
import { pendingExtensionRequestIds, reviewedRequestIds } from "../request-lane-data";
import {
  DeletionError,
  cancelDeletion,
  finalizeDeletion,
  finalizeDueDeletions,
  requestDeletion,
  scheduledFor as deletionScheduledFor,
  type DeletionDeps,
  type DueSweepResult,
} from "../account-deletion/service";
import { createConnectDeleter, createStripeCleanup, type StripeCleanupClient } from "../account-deletion/stripe-cleanup";
import { createAppleCleanup } from "../account-deletion/apple-cleanup";
import { minimumWaiverApplies } from "../account-deletion/retention";
import { isEmailShaped, publicName, publicUsername } from "../public-identity";
import { normalizeWishlistName } from "../wishlist-names";
import { scrubEmailUsernames, usernameScrubMiddleware } from "../username-scrub";
import { e2eTestModeEnabled } from "../e2e-mode";
import { EARNINGS_RELEASE_INTERVAL_MS, MIN_PAYOUT, findRetryablePayout, runRentalEarningsRelease, releaseHeldRentalPayout, releaseStrandedRentalPayouts, reservePayout, sendPayout, type PayoutRow, type PayoutStripeClient } from "../rental-payout-service";
import {
  claimDepositTerminalAction,
  getPaymentIntentCaptureBefore,
  releaseDepositTerminalClaim,
  resolveClaimedDepositIntents,
} from "../deposit-renewal-service";
import { ensureClaimDepositCaptured, reconcileClaimDeadlines, reconcileSettlementOperation, finalizeDisputeReleaseToBorrower, releaseDisputedDepositToBorrower, releaseRejectedClaim, settleApprovedClaim } from "../security-claims-service";
import * as depositCopy from "../deposit-copy";
import {
  EXPIRABLE_REQUEST_TYPES,
  EXPIRABLE_STATUSES,
  expireDueRequestsForUser,
  guardHandoffWindow,
  isDueForExpiry,
  requestHandoffCutoff,
  runRequestExpirySweep,
  type RequestExpiryDeps,
  type RequestExpirySweepOptions,
  type RequestExpirySweepResult,
} from "../request-expiry-service";
import { SWEEP_WATCHDOG_EVERY_MS, SWEEP_WATCHDOG_JOB, checkSweepHeartbeats } from "../sweep-watchdog";
import { openClaimOnRequest, holdItemForOpenClaim, releaseItemAfterClaimClosed, setItemAvailableUnlessClaimOpen } from "../item-claim-availability";
import { giftedItemIds, isItemPassedOn, ITEM_PASSED_ON_CODE, ITEM_PASSED_ON_MESSAGE, notPassedOnItemSql } from "../passed-on-items";
import { findReservationConflict, heldItemIdSet, ITEM_ALREADY_COMMITTED_CODE, ITEM_ALREADY_COMMITTED_MESSAGE } from "../swap-reservation";
import { handoffDeadlineLabel, requestExpiredError, REQUEST_EXPIRED_CODE } from "../request-expiry-copy";
import { validateBorrowPeriod } from "../borrow-period";
import { DUPLICATE_PENDING_REQUEST_CODE, DUPLICATE_PENDING_REQUEST_MESSAGE, ITEM_NO_LONGER_AVAILABLE_CODE, ITEM_NO_LONGER_AVAILABLE_MESSAGE, declineRequestsForGoneItems, goneItemFor } from "../item-availability";
import { borrowAllowanceView, borrowLimitBody, monthlyAllowanceUsedUp, pendingBorrowCapReached, pendingBorrowLimitBody } from "../borrow-allowance";
import { acceptFailureResponse, acceptWithFunds, applyFundsGate, ensureFundsHeld, gateRequestFunds, notifyUnblockedRequests, quoteRequest, quoteSwap, releaseHold, releaseHoldsOfEndedRequests, settleRequestCoins } from "../sharecoin-funds";
import { exchangeExpiryDeadline } from "../exchange-expiry-service";
import { handoffOneCodeEnabled, handoffClientFlags, HANDOFF_CODE_MAX_TRIES, HANDOFF_CODE_LOCKOUT_MINUTES } from "../handoff-flags";
import { HANDOFF_PIN_REQUIRED_CODE, HANDOFF_PIN_REQUIRED_MESSAGE } from "../handoff-confirm-copy";
import {
  HANDOFF_SWEEP_INTERVAL_MS,
  HANDOFF_SWEEP_REQUEST_TYPES,
  calcBorrowShareCoinCost,
  processHandoffDeadlines,
  resolveHandoffSweepMode,
  runHandoffDeadlineSweep,
  type HandoffDeadlineResult,
} from "../handoff-deadline-service";
import { shouldRunBackgroundJobs } from "../background-jobs-gate";
import { backgroundJobs } from "../background-jobs-registry";
import { startRequestExpirySweepTimer } from "../request-expiry-timer";
import { guardedJob } from "../guarded-job";
import { ORPHAN_PHOTO_CLEANUP_JOB, resolveOrphanPhotoCleanupEnvMode, ACCOUNT_DELETION_JOB, HANDOFF_DEADLINES_JOB, REQUEST_EXPIRY_JOB, resolveAccountDeletionEnvMode, createReadRunRecorder, resolveJobSwitch, resolveReadExpiryPolicy, timerRunRecorder } from "../job-switches";
import { CANCELLABLE_REQUEST_TYPES, cancelBorrowRentRequest, requestCancelledNotice } from "../cancel-service";
import { depositMethodRejection } from "../deposit-method-rules";
import {
  REQUEST_DATES_PASSED_MESSAGE,
  addCalendarDays,
  calendarDayInZone,
  calendarDaysLate,
  calendarDaysUntil,
  endOfLocalDay,
  isStartDatePassed,
  isStartDateUpcoming,
  requestCalendarDay,
  returnDeadlineInstant,
  returnTiming,
  returnDueDay,
  startOfLocalDay,
  timezoneForRequest,
  validateStartDateNotPast,
} from "../request-dates";
import { compactNotificationCopy } from "../notification-copy";
import {
  confirmApprovedReturn,
  recoverPendingApprovedReturns,
  type ReturnRecoveryContext,
} from "../return-recovery-service";
import {
  applyRequiredLowReviewPenalty,
  isDuplicateReviewSubmission,
  persistReviewAtomically,
  runNonCriticalReviewSideEffect,
} from "../review-persistence";

import {
  availabilitySubscribeCheck,
  currentlyOutRequest,
  notifyAvailabilitySubscribers,
  notifyAvailabilitySubscribersIfFree,
  sendMissedAvailabilityNotices,
} from "../availability-subscribers";
import { CooldownChecker } from "../cooldown-checker";
import { csrfProtection, setCsrfToken } from "../csrf";
import OpenAI from "openai";
import Stripe from "stripe";
import { prepareDepositAuthorization, depositHoldIdempotencyKey } from "../deposit-authorization";
import { publicPaymentFailure } from "../public-payment-error";
import { 
  awardBorrowReturnPoints, 
  awardSwapCompletionPoints, 
  awardRentalCompletionPoints, 
  awardGiftingPoints, 
  awardFeedbackPoints, 
  TRUST_POINTS,
  applySeriousOverduePenalty,
  applyDepositClaimedPenalty,
  applyLowReviewPenalty,
  formatReputationActivityDescription,
  trustLevelForScore,
  trustLevelForSqlScore,
  grantLevelUpRewards,
} from "../trust-score-service";
import { getTierBand, shareCoinsByTierPayload, shareCoinsForTier } from "../tier-bands";
import { isOriginalValueRange, ORIGINAL_VALUE_RANGES, shareCoinTierForRange, shareCoinTiersPayload } from "../replacement-value";
import { rentalPlatformFeeRate } from "../platform-fee";
import { courierBlocked, COURIER_AVAILABLE } from "../courier-availability";
import { proPlanBlocked, freePlanRentalFeeNote, PRO_PLAN_AVAILABLE } from "../plan-availability";
import { DEPOSIT_OPEN_EVERY_MS, sendDepositOpenNotifications } from "../deposit-open-reminders";
import { DEPOSIT_PAYMENT_REMINDER_EVERY_MS, sendDepositPaymentReminders } from "../deposit-payment-reminders";
import { holdClaimDeadline, holdClaimDeadlinePassedMessage, releasedHoldNoClaimMessage, holdClaimState, ownerEscalationMessage, ownerStageMessage } from "../hold-claim-deadline";
import { ensureNonReturnTerms, needsNonReturnTerms } from "../non-return-terms";
import { CARD_VERIFICATION_MESSAGE, CARD_VERIFICATION_REQUIRED_CODE, isCardVerificationRequired } from "../card-verification";
import { DEPOSIT_NOT_OPEN_CODE, HANDOFF_NOT_OPEN_CODE, depositNotOpenMessage, depositNotYetOpen, handoffNotOpenMessage, handoffNotYetOpen, handoffOpensAt, holdDepositOpensAt, isHoldBorrow, OWNER_CODE_WAITING_FOR_HOLD, OWNER_CODE_WAITING_FOR_PAYMENT } from "../deposit-timing";
import { atLeastRentalDepositMinimum, RENTAL_DEPOSIT_TOO_LOW_CODE, rentalDepositSaveRejection, borrowDays, borrowDepositBase, borrowDepositMode, capDepositAtValue, defaultRentalDeposit, defaultWeeklyRate, depositProcessingFee, pricingBandsPayload, processingFeeFor, rentalDepositMode, type DepositMode } from "../deposit-bands";
import {
  BORROW_RENT_CAP_MESSAGE, borrowRentAvailableIn, CANADA_ONLY_CODE, CANADA_ONLY_MESSAGE, exceedsBorrowRentCap, marketForCountry, valuationConfig, VALUATION_CONSENT_FEATURE, verifyValuationSnapshot,
  ValuationUnavailableError, type ValuationInput,
} from "../item-valuation";
import {
  confirmPendingValuation, inputFromItem, pendingValuationColumns, photosForAi, runPendingValuationSweep, storedValuation, valueForListing,
  valuationColumns, ValuationBudgetError, valueItemCached,
} from "../valuation-service";
import { conditionRatingForCondition, normalizeListingCondition } from "../listing-condition";
import { notifyReturnDisputeResolved } from "../dispute-resolved-notice";
import { completeRequestsWithResolvedClaims } from "../request-claim-completion";
import { notifyEarningsOnHold } from "../rental-earnings-held-notice";
import { CLAIM_RESPONSE_REMINDER_EVERY_MS, pushClaimOpenedToBorrower, sendClaimResponseReminders } from "../claim-response-reminders";
import { addReturnPinRoutes } from "../return-pin-routes";
import { createReturnPin, returnPinEnteredRequestIds, usesReturnPin, getReturnPin, formatReportBy, runReturnPinRelease, RETURN_PIN_JOB, type ReleaseOutcome } from "../return-pin";
import { RETURN_AUTO_CONFIRM_EVERY_MS, RETURN_AUTO_CONFIRM_JOB, resolveReturnAutoConfirmEnvMode, runReturnAutoConfirmSweep } from "../return-auto-confirm";
import { claimCeiling, retryAdditionalCharges } from "../non-return-recovery";
import {
  OVERDUE_POLICY,
  claimAllowedAtStage,
  daysOverdueAgainstDueDate,
  isBorrowingRestricted,
  isSeriousOverdue,
  overdueStageAt,
} from "../overdue-policy";

const ACTIVE_OVERDUE_BORROW_STATUSES = ["IN_PROGRESS", "RETURN_REQUESTED"];
// The overdue sweep (stage changes, reminders, penalties) only runs on items the borrower still has. Once the borrower
// marks the item returned (RETURN_REQUESTED) it waits on the owner, so the overdue stage and reminders stop until the
// owner confirms, or says it was not received and the request goes back to IN_PROGRESS.
const OVERDUE_SWEEP_BORROW_STATUSES = ["IN_PROGRESS"];

/** The overdue stage a request is in right now, read off its return deadline (the same rule the sweep uses). */
function currentOverdueStage(request: typeof itemRequests.$inferSelect, now: Date) {
  const deadline = returnDeadlineInstant(request);
  if (!deadline) return "ACTIVE" as const;
  return overdueStageAt(deadline, now, {
    requestType: request.requestType,
    durationDays: request.startDate && request.endDate ? Math.ceil((new Date(request.endDate).getTime() - new Date(request.startDate).getTime()) / 86_400_000) : undefined,
  });
}

export async function getBlockingOverdueBorrow(borrowerId: number, now = new Date()) {
  const activeBorrows = await db
    .select({
      requestId: itemRequests.id,
      endDate: itemRequests.endDate,
      itemName: items.name,
      ownerId: items.ownerId,
    })
    .from(itemRequests)
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .where(
      and(
        eq(itemRequests.requesterId, borrowerId),
        eq(itemRequests.requestType, "BORROW"),
        inArray(itemRequests.status, ACTIVE_OVERDUE_BORROW_STATUSES),
        isNotNull(itemRequests.endDate),
      ),
    );

  return activeBorrows
    .map((borrow) => ({
      ...borrow,
      daysOverdue: daysOverdueAgainstDueDate(now, borrow.endDate, timezoneForRequest(borrow)),
    }))
    .find((borrow) => isBorrowingRestricted(borrow.daysOverdue));
}

function overdueBorrowRestrictionResponse(
  blockedBorrow: Awaited<ReturnType<typeof getBlockingOverdueBorrow>>,
) {
  return {
    code: "OVERDUE_BORROW_RESTRICTED",
    error: `You can’t start another borrow until you return "${blockedBorrow!.itemName}", which is ${blockedBorrow!.daysOverdue} days overdue.`,
    requestId: blockedBorrow!.requestId,
    itemName: blockedBorrow!.itemName,
    partnerId: blockedBorrow!.ownerId,
    daysOverdue: blockedBorrow!.daysOverdue,
  };
}

// Helper function to award ShareCoins with first-time bonus handling
async function awardShareCoinsWithFirstTimeBonus(
  userId: number,
  actionType: 'RENT' | 'LEND' | 'SWAP' | 'GIFT' | 'BORROW',
  itemName: string,
  baseReward: number = 1
): Promise<{ totalAwarded: number; isFirstTime: boolean }> {
  // Map action type to user field
  const fieldMap: Record<string, keyof typeof users> = {
    'RENT': 'hasCompletedFirstRent',
    'LEND': 'hasCompletedFirstLend', 
    'SWAP': 'hasCompletedFirstSwap',
    'GIFT': 'hasCompletedFirstGift',
    'BORROW': 'hasCompletedFirstBorrow',
  };
  
  const field = fieldMap[actionType];
  
  // Check if user has completed this action before
  const [user] = await db
    .select({ hasCompleted: users[field] as any })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  
  const isFirstTime = !user?.hasCompleted;
  let totalAwarded = 0;
  
  // Award first-time bonus only — no recurring completion reward
  if (isFirstTime) {
    await db.insert(shareCoinsTransactions).values({
      userId,
      amount: "1",
      description: `First Time ${actionType.charAt(0) + actionType.slice(1).toLowerCase()} Bonus`,
      transactionType: "EARNED",
    });
    totalAwarded += 1;
    
    // Mark user as having completed first action
    await db
      .update(users)
      .set({ [field]: true })
      .where(eq(users.id, userId));

    // Update ShareCoins balance
    await db
      .update(users)
      .set({ shareCoins: sql`share_coins + 1` })
      .where(eq(users.id, userId));
  }

  // Only notify if something was actually awarded (first-time only)
  if (isFirstTime) {
    const actionLabels: Record<string, string> = {
      'RENT': 'first rental',
      'LEND': 'first lend',
      'SWAP': 'first swap',
      'GIFT': 'first gift given',
      'BORROW': 'first borrow',
    };
    await db.insert(notifications).values({
      userId,
      type: "sharecoin_earned",
      title: `+1 ShareCoin Earned`,
      message: `You earned 1 ShareCoin for your ${actionLabels[actionType] || 'first action'} on ShareSwap!`,
      isRead: false,
    });
  }

  return { totalAwarded, isFirstTime };
}

// What a completed gift earns and says, once its status is COMPLETED and the item is unavailable. Shared by the
// gift's own confirmation (both people confirmed) and the handoff sweep (one confirmed, the other stayed silent).
async function finishCompletedGift(gift: {
  requestId: number;
  giverId: number;
  receiverId: number;
  itemId: number;
  itemName: string;
}): Promise<{ isFirstTime: boolean }> {
  const { requestId, giverId, receiverId, itemId, itemName } = gift;

  // The gift is gone: every other pending request for the item is declined ("This item is no longer available.").
  await declineRequestsForGoneItems(requestId).catch((error) => console.error("Error declining the other requests for a gifted item:", error));

  // Award first-time bonus to giver only (no recurring reward; receiver gets nothing)
  const giftBonusResult = await awardShareCoinsWithFirstTimeBonus(giverId, 'GIFT', itemName, 0);

  // Update trust scores — with anti-farming guards
  try {
    // Guard 1: only award gift trust points once per giver→receiver pair (lifetime)
    const [priorGiftBetweenPair] = await db
      .select({ cnt: sql<number>`count(*)` })
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(
        and(
          eq(itemRequests.requestType, "GIFT"),
          eq(itemRequests.status, "COMPLETED"),
          eq(items.ownerId, giverId),
          eq(itemRequests.requesterId, receiverId),
          ne(itemRequests.id, requestId),
        ),
      );

    // Guard 2: receiver account must be at least 14 days old
    const [receiverUser] = await db
      .select({ createdAt: users.createdAt })
      .from(users)
      .where(eq(users.id, receiverId))
      .limit(1);
    const receiverAgeDays = receiverUser
      ? (Date.now() - new Date(receiverUser.createdAt!).getTime()) / 86_400_000
      : 0;

    if (Number(priorGiftBetweenPair?.cnt ?? 1) > 0) {
      console.log(`⚠️ Gift trust points skipped — giver ${giverId} has already gifted receiver ${receiverId} before (pair cap).`);
    } else if (receiverAgeDays < 14) {
      console.log(`⚠️ Gift trust points skipped — receiver ${receiverId} account is only ${receiverAgeDays.toFixed(1)} days old (minimum 14).`);
    } else {
      const giftPoints = await awardGiftingPoints(giverId, receiverId, requestId, itemId);
      console.log(`✅ Awarded trust points for completed gift`);
      // The points actually recorded (scaled down at higher scores); nothing is said when none were given.
      if (giftPoints > 0) {
        await db.insert(notifications).values({
          userId: giverId,
          type: "trust_score_changed",
          title: `Trust Score +${giftPoints}`,
          message: `Gift completed +${giftPoints}`,
          itemId,
          requestId,
          isRead: false,
        });
      }
    }
  } catch (trustError) {
    console.error("Error awarding gift trust points:", trustError);
  }

  // Check and award any newly unlocked badges
  await checkAndAwardAchievements(giverId);
  await checkAndAwardAchievements(receiverId);

  // Send chat completion stamp
  await db.insert(messages).values({
    content: `🎁 Gift has been handed over. Thank you for caring!`,
    senderId: giverId,
    receiverId,
    messageType: "system",
    requestId,
  });

  // Send completion notification to both parties
  await db.insert(notifications).values([
    {
      userId: giverId,
      type: "gift_completed",
      title: "Gift Completed! 🎁",
      message: giftBonusResult.isFirstTime
        ? `"${itemName.length > 20 ? itemName.slice(0, 20) + "…" : itemName}" gifted — first-time bonus: +1 SC.`
        : `"${itemName.length > 20 ? itemName.slice(0, 20) + "…" : itemName}" gifted successfully.`,
      itemId,
      requestId: requestId,
    },
    {
      userId: receiverId,
      type: "gift_completed",
      title: "Gift Received! 🎁",
      message: `"${itemName.length > 22 ? itemName.slice(0, 22) + "…" : itemName}" is yours — enjoy!`,
      itemId,
      requestId: requestId,
    },
  ]);

  return { isFirstTime: giftBonusResult.isFirstTime };
}

/**
 * What a completed swap earns and says, once its status is COMPLETED and its items are marked swapped: the other pending
 * requests for those items are declined, both people get the first-swap bonus, the coin offset settles (from the hold, or the
 * quote), both get the swap trust points and badges. Shared by the manual confirmation, the code, the
 * sweep and an admin's decision for the owner. Failures are logged and never undo the completion. `settleCoins: false` when
 * the caller has already settled the hold (the admin decision does it in the same transaction as the status change).
 */
async function finishCompletedSwap(
  swap: {
    requestId: number; ownerId: number; requesterId: number; itemId: number; itemName: string;
    swapOfferedItemIds: number[] | null; counterSwapOwnerItemIds: number[] | null; counterSwapRequesterItemIds: number[] | null;
  },
  options: { reason: "handoff_manual" | "handoff_pin"; settleCoins?: boolean },
): Promise<void> {
  // The items are gone: every other pending request for them is declined ("This item is no longer available.").
  await declineRequestsForGoneItems(swap.requestId).catch((error) => console.error("Error declining the other requests for swapped items:", error));
  try {
    await awardShareCoinsWithFirstTimeBonus(swap.ownerId, 'SWAP', swap.itemName, 1);
    await awardShareCoinsWithFirstTimeBonus(swap.requesterId, 'SWAP', swap.itemName, 1);

    // Apply tier-based coin offset between the two parties
    if (options.settleCoins !== false) {
      await applySwapCoinOffset(
        swap.ownerId, swap.requesterId, swap.requestId, swap.itemId,
        swap.swapOfferedItemIds, swap.counterSwapOwnerItemIds, swap.counterSwapRequesterItemIds,
        swap.itemName, options.reason,
      );
    }

    // Each person is told the points actually recorded (scaled down at higher scores); nobody is told +0.
    const swapPoints = await awardSwapCompletionPoints(swap.ownerId, swap.requesterId, swap.requestId, swap.itemId, swap.itemId);
    const swapNotices = [
      { userId: swap.ownerId, points: swapPoints.user1Points },
      { userId: swap.requesterId, points: swapPoints.user2Points },
    ].filter((n) => n.points > 0);
    if (swapNotices.length) {
      await db.insert(notifications).values(swapNotices.map((n) => (
        { userId: n.userId, type: "trust_score_changed", title: "Trust Score", message: `Swap completed +${n.points}`, itemId: swap.itemId, requestId: swap.requestId, isRead: false }
      )));
    }
    await checkAndAwardAchievements(swap.ownerId);
    await checkAndAwardAchievements(swap.requesterId);
  } catch (swapRewardError) {
    console.error("Error awarding swap rewards:", swapRewardError);
  }
}

/**
 * A borrow's handoff has happened: move the coins the request holds (exactly the amount reserved at accept; a request from
 * before holds falls back to the quote, limited to what the borrower can spend). Then the lender's first-lend bonus and
 * the "+N SC" notice, for what actually moved. Returns what moved.
 */
async function settleBorrowAtHandoff(args: {
  requestId: number; borrowerId: number; ownerId: number | null; itemId: number; itemName: string; amount: number;
  reason: "handoff_manual" | "handoff_pin";
}): Promise<number> {
  const settled = await db.transaction((tx) => settleRequestCoins(tx, {
    requestId: args.requestId, reason: args.reason, itemName: args.itemName,
    fallbackQuote: args.ownerId ? { kind: "BORROW", payerId: args.borrowerId, receiverId: args.ownerId, amount: args.amount } : null,
  }));
  const charged = settled.paid;
  if (args.ownerId && charged > 0) {
    // First-time lend bonus (only fires on their very first lend)
    await awardShareCoinsWithFirstTimeBonus(args.ownerId, 'LEND', args.itemName, 1);

    // Notify lender so their client refreshes balance and shows coin animation at handoff
    await db.insert(notifications).values({
      userId: args.ownerId,
      type: "sharecoin_earned",
      title: `+${charged} ShareCoin${charged !== 1 ? "s" : ""} Earned`,
      message: `+${charged} SC earned for lending "${args.itemName.length > 20 ? args.itemName.slice(0, 20) + "…" : args.itemName}".`,
      requestId: args.requestId,
      itemId: args.itemId,
      isRead: false,
    });
  }
  return charged;
}

// Server-side swap coin offset application. The amount and who pays come from what the request holds (reserved at accept,
// from the same quote the funds gates use); a request from before holds falls back to the quote. Settled in one
// transaction, the receiver credited exactly what the payer paid, so a swap never creates coins.
async function applySwapCoinOffset(
  ownerId: number,
  requesterId: number,
  requestId: number,
  itemId: number,                        // the listing item (owner's primary item)
  swapOfferedItemIds: number[] | null,   // requester's original offered items
  counterSwapOwnerItemIds: number[] | null,
  counterSwapRequesterItemIds: number[] | null,
  itemName: string,
  reason: "handoff_manual" | "handoff_pin" = "handoff_manual",
): Promise<void> {
  const [requested] = await db.select({ swapRequestedItemIds: itemRequests.swapRequestedItemIds }).from(itemRequests).where(eq(itemRequests.id, requestId)).limit(1);
  const quote = await quoteSwap({
    requestType: "SWAP", requesterId, ownerId, itemId,
    swapOfferedItemIds, swapRequestedItemIds: (requested?.swapRequestedItemIds as number[] | null) ?? null,
    counterSwapOwnerItemIds, counterSwapRequesterItemIds,
  });

  const settled = await db.transaction((tx) => settleRequestCoins(tx, { requestId, reason, itemName, fallbackQuote: quote }));
  if (!settled.settled || settled.paid <= 0 || settled.payerId === null || settled.receiverId === null) {
    if (quote) console.log(`⚠️ Swap offset of ${quote.amount} SC on "${itemName}" not collected: nothing was held and user ${quote.payerId} has no ShareCoins to pay it with`);
    return; // fair swap (or a side with no items), nothing to transfer
  }
  const paid = settled.paid;
  const payerId = settled.payerId;
  const receiverId = settled.receiverId;

  // Notify both parties (of what actually moved)
  await db.insert(notifications).values([
    { userId: payerId,    type: "sharecoin_earned", title: `-${paid} ShareCoins`, message: `-${paid} ShareCoins swap offset for "${itemName.length > 20 ? itemName.slice(0, 20) + "…" : itemName}".`,    requestId, isRead: false },
    { userId: receiverId, type: "sharecoin_earned", title: `+${paid} ShareCoins`, message: `+${paid} ShareCoins swap offset for "${itemName.length > 20 ? itemName.slice(0, 20) + "…" : itemName}".`, requestId, isRead: false },
  ]);

  console.log(`✅ Swap offset: ${paid} SC from user ${payerId} to user ${receiverId} for swap on "${itemName}"`);
}

// ── Achievement / Badge System ─────────────────────────────────────────────────
const ACHIEVEMENT_DEFS = [
  // Existing badges
  { name: 'first_transaction',   title: 'First Share',           description: 'You completed your first transaction on ShareSwap!',            icon: '🌱', color: '#22c55e', category: 'milestone' },
  { name: 'five_transactions',   title: 'Community Sharer',      description: 'Completed 5 transactions — you\'re an active member!',          icon: '⭐', color: '#f59e0b', category: 'milestone' },
  { name: 'ten_transactions',    title: 'Power Sharer',          description: 'Completed 10 transactions — you\'re a ShareSwap regular!',      icon: '🏆', color: '#ef4444', category: 'milestone' },
  { name: 'five_lends',          title: 'Generous Lender',       description: 'Lent items 5 times — your neighbours appreciate you!',          icon: '💫', color: '#3b82f6', category: 'lending'  },
  { name: 'first_gift',          title: 'Gift Giver',            description: 'Gave your first gift on ShareSwap.',                            icon: '🎁', color: '#ec4899', category: 'social'   },
  { name: 'three_gifts',         title: 'Generous Gifter',       description: 'Gave 3 gifts — a true spirit of generosity.',                    icon: '🎀', color: '#db2777', category: 'social'   },
  { name: 'first_swap',          title: 'Swap Starter',          description: 'Completed your first item swap.',                               icon: '🔄', color: '#8b5cf6', category: 'social'   },
  { name: 'verified_member',     title: 'Verified Member',       description: 'Completed identity verification on ShareSwap.',                 icon: '✅', color: '#06b6d4', category: 'milestone' },
  // New milestone badges
  { name: 'five_swaps',          title: 'Swap Champion',         description: 'Completed 5 swaps — you\'re a trading pro!',                   icon: '🔁', color: '#7c3aed', category: 'social'   },
  { name: 'ten_gifts',           title: 'Generous Soul',         description: 'Gave away 10 items — your generosity inspires the community!',  icon: '💝', color: '#db2777', category: 'social'   },
  { name: 'five_borrows',        title: 'Active Borrower',       description: 'Borrowed 5 items — making the most of your community!',         icon: '🛍️', color: '#0891b2', category: 'milestone' },
  { name: 'five_listed',         title: 'ShareChest Curator',    description: 'Listed 5 items — your ShareChest is open for business!',        icon: '🗝️', color: '#059669', category: 'lending'  },
  { name: 'five_reviews_left',   title: 'Community Voice',       description: 'Left 5 reviews — helping neighbours make great decisions!',     icon: '💬', color: '#d97706', category: 'social'   },
  { name: 'referral_5',          title: 'Neighbour Connector',   description: 'Referred 5 friends to ShareSwap — spreading the word!',        icon: '🤝', color: '#2563eb', category: 'milestone' },
  { name: 'fast_responder',      title: 'Fast Responder',        description: 'Completed 5+ exchanges quickly — neighbours count on your speed!', icon: '⚡', color: '#f59e0b', category: 'milestone' },
  { name: 'five_star_neighbour', title: 'Five-Star Neighbour',   description: 'Maintained a 4.8+ star rating across 5+ reviews.',               icon: '⭐', color: '#eab308', category: 'social'   },
  { name: 'early_member',        title: 'Early Member',          description: 'One of the founding members of the ShareSwap community.',          icon: '🚀', color: '#7c3aed', category: 'milestone' },
  { name: 'three_in_week',          title: 'Weekly Warrior',      description: 'Completed 3 transactions in a single week — on a roll!',             icon: '⚡', color: '#ea580c', category: 'milestone' },
  { name: 'five_reviews_received',  title: 'Highly Rated',        description: 'Received 5 reviews — your neighbours love working with you!',         icon: '⭐', color: '#ca8a04', category: 'milestone' },
  // Badges converted from milestones
  { name: 'reliable_borrower',      title: 'Reliable Borrower',   description: 'Completed 5 exchanges — you return items on time.',                    icon: '🤝', color: '#3b82f6', category: 'milestone' },
  { name: 'trusted_exchanger',      title: 'Trusted Exchanger',   description: 'Completed 10 exchanges — neighbours know they can count on you.',      icon: '🤝', color: '#0e7490', category: 'milestone' },
  { name: 'super_lender',           title: 'Super Lender',        description: 'Lent out 10 items — your ShareChest is a community staple.',           icon: '📦', color: '#7c3aed', category: 'lending'  },
  { name: 'rising_star',            title: 'Rising Star',         description: 'Completed 20 exchanges — an exchange veteran neighbours rely on.',      icon: '📈', color: '#ea580c', category: 'milestone' },
  { name: 'exchange_veteran',       title: 'Exchange Veteran',    description: 'Completed 25 exchanges — you\'ve built something extraordinary.',       icon: '🏆', color: '#d97706', category: 'milestone' },
  { name: 'urgent_helper',          title: 'Urgent Helper',       description: 'Stepped up when a neighbour needed something urgently.',                icon: '⚡', color: '#f59e0b', category: 'social'   },
  { name: 'well_loved',             title: 'Well Loved',          description: 'Received 10 reviews — a well-known face in the community.',             icon: '👑', color: '#7c3aed', category: 'social'   },
  { name: 'neighbourhood_hero',     title: 'Neighbourhood Hero',  description: 'Reached a trust score of 300 — a pillar of the sharing community.',    icon: '🥇', color: '#ca8a04', category: 'milestone' },
  { name: 'shareswap_legend',       title: 'ShareSwap Legend',    description: 'Reached 500 trust score and lent 20+ items — the rarest badge.',       icon: '💎', color: '#b45309', category: 'milestone' },
  { name: 'courier_rider',          title: 'Courier Rider',       description: 'Used courier delivery for a transaction — going the extra distance.',   icon: '🚚', color: '#0891b2', category: 'milestone' },
  { name: 'community_builder',      title: 'Community Builder',   description: 'Referred your first friend to ShareSwap — the community grows!',          icon: '🤝', color: '#2563eb', category: 'social'   },
  { name: 'shareswap_ambassador',   title: 'ShareSwap Ambassador', description: 'Referred 20 friends — a true ambassador of the sharing community.',         icon: '🌟', color: '#4338ca', category: 'milestone' },
  { name: 'coin_collector',         title: 'Coin Collector',       description: 'Accumulated 50 ShareCoins — a true sharing economy regular.',              icon: '🪙', color: '#d97706', category: 'milestone' },
  { name: 'power_lister',           title: 'Power Lister',        description: 'Listed 10 items — your ShareChest is stocked for the neighbourhood!',    icon: '📚', color: '#059669', category: 'lending'  },
  { name: 'wish_maker',             title: 'Wish Maker',           description: 'Added 3 items to your wishlist — you know what your community can offer.', icon: '🔖', color: '#e11d48', category: 'social'   },
  { name: 'good_neighbour',         title: 'Good Neighbour',        description: 'Lent the same item to 3 different people — sharing efficiency at its best.', icon: '🏠', color: '#16a34a', category: 'lending'  },
  { name: 'photo_pro',              title: 'Photo Pro',             description: 'Listed an item with 5 or more photos — making it irresistible to borrow.',   icon: '📷', color: '#7c3aed', category: 'lending'  },
  { name: 'welcome_wagon',          title: 'Welcome Wagon',         description: 'Completed a transaction with a user who joined in the last 30 days.',         icon: '👋', color: '#0891b2', category: 'social'   },
];

async function awardAchievementKeys(
  userId: number,
  metKeys: string[],
  executor: any,
  reviewId?: number,
) {
  for (const key of metKeys) {
    const def = ACHIEVEMENT_DEFS.find(d => d.name === key);
    if (!def) continue;

    let [achievement] = await executor.select({ id: achievements.id }).from(achievements).where(eq(achievements.name, key)).limit(1);
    if (!achievement) {
      const [created] = await executor.insert(achievements).values({
        name: key,
        description: def.description,
        badgeIcon: def.icon,
        badgeColor: def.color,
        category: def.category,
      }).onConflictDoNothing({ target: achievements.name }).returning({ id: achievements.id });
      [achievement] = created
        ? [created]
        : await executor.select({ id: achievements.id }).from(achievements).where(eq(achievements.name, key)).limit(1);
    }

    await awardAchievementOnce({
      userId,
      achievementId: achievement.id,
      title: def.title,
      description: def.description,
      reviewId,
    }, reviewId === undefined ? undefined : executor);
  }
}

// A review can change only review counts, the recipient's trust score, and earned coins.
// Keep these checks on the review transaction so badges and their rewards roll back with it.
async function checkReviewAchievements(
  userId: number,
  role: "reviewer" | "recipient",
  reviewId: number,
  tx: any,
) {
  const metKeys: string[] = [];
  if (role === "reviewer") {
    const [left] = await tx.select({ cnt: sql<number>`count(*)` })
      .from(userReviews).where(eq(userReviews.reviewerId, userId));
    if (Number(left?.cnt ?? 0) >= 5) metKeys.push("five_reviews_left");
  } else {
    const [received] = await tx.select({
      cnt: sql<number>`count(*)`,
      avg: sql<number>`avg(${userReviews.rating})`,
    }).from(userReviews).where(eq(userReviews.reviewedUserId, userId));
    const receivedCount = Number(received?.cnt ?? 0);
    if (receivedCount >= 5) metKeys.push("five_reviews_received");
    if (receivedCount >= 10) metKeys.push("well_loved");
    if (receivedCount >= 5 && Number(received?.avg ?? 0) >= 4.8) metKeys.push("five_star_neighbour");

    const [user] = await tx.select({ trustScore: users.trustScore })
      .from(users).where(eq(users.id, userId)).limit(1);
    const score = Number(user?.trustScore ?? 0);
    if (score >= 300) metKeys.push("neighbourhood_hero");
    if (score >= 500) {
      const [lent] = await tx.select({ cnt: sql<number>`count(*)` })
        .from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(and(eq(items.ownerId, userId), or(
          eq(itemRequests.status, "COMPLETED"),
          eq(itemRequests.status, "COMPLETED_EARLY"),
        )));
      if (Number(lent?.cnt ?? 0) >= 20) metKeys.push("shareswap_legend");
    }
  }

  const [earned] = await tx.select({ total: sql<number>`coalesce(sum(amount), 0)` })
    .from(shareCoinsTransactions)
    .where(and(eq(shareCoinsTransactions.userId, userId), sql`amount > 0`));
  if (Number(earned?.total ?? 0) >= 50) metKeys.push("coin_collector");

  await awardAchievementKeys(userId, metKeys, tx, reviewId);
}

export async function checkAndAwardAchievements(userId: number) {
  const executor = db;
  try {
    const completedWhere = or(eq(itemRequests.status, "COMPLETED"), eq(itemRequests.status, "COMPLETED_EARLY"));
    const ownerItemsSub = sql`${itemRequests.itemId} IN (SELECT id FROM items WHERE owner_id = ${userId})`;
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const [
      [user],
      [totalRow], [lentRow], [giftRow], [swapRow],
      [borrowRow], [itemsRow], [reviewsLeftRow], [referralRow], [weeklyRow], [reviewsReceivedRow],
      [urgentRow], [courierRow],
    ] = await Promise.all([
      executor.select({ isVerified: users.isVerified, trustScore: users.trustScore, shareCoins: users.shareCoins }).from(users).where(eq(users.id, userId)).limit(1),
      // Total completed transactions (any side)
      executor.select({ cnt: sql<number>`count(*)` }).from(itemRequests).where(and(or(eq(itemRequests.requesterId, userId), ownerItemsSub), completedWhere)),
      // Items lent (as owner)
      executor.select({ cnt: sql<number>`count(*)` }).from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(and(eq(items.ownerId, userId), completedWhere)),
      // Gifts given (as owner)
      executor.select({ cnt: sql<number>`count(*)` }).from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(and(eq(items.ownerId, userId), eq(itemRequests.requestType, "GIFT"), completedWhere)),
      // Swaps (any side)
      executor.select({ cnt: sql<number>`count(*)` }).from(itemRequests).where(and(or(eq(itemRequests.requesterId, userId), ownerItemsSub), eq(itemRequests.requestType, "SWAP"), completedWhere)),
      // Borrows (as requester)
      executor.select({ cnt: sql<number>`count(*)` }).from(itemRequests).where(and(eq(itemRequests.requesterId, userId), eq(itemRequests.requestType, "BORROW"), completedWhere)),
      // Items listed by user
      executor.select({ cnt: sql<number>`count(*)` }).from(items).where(eq(items.ownerId, userId)),
      // Reviews left by user
      executor.select({ cnt: sql<number>`count(*)` }).from(userReviews).where(eq(userReviews.reviewerId, userId)),
      // Successful referrals (completed and rewarded)
      executor.select({ cnt: sql<number>`count(*)` }).from(referrals).where(and(eq(referrals.referrerId, userId), inArray(referrals.rewardOutcome, COUNTED_OUTCOMES))),
      // Completed transactions in the past 7 days
      executor.select({ cnt: sql<number>`count(*)` }).from(itemRequests).where(and(
        or(eq(itemRequests.requesterId, userId), ownerItemsSub),
        completedWhere,
        sql`item_requests.created_at >= ${sevenDaysAgo}`,
      )),
      // Reviews received
      executor.select({ cnt: sql<number>`count(*)` }).from(userReviews).where(and(eq(userReviews.reviewedUserId, userId), isNull(userReviews.hiddenAt))),
      // Urgent wishlist requests helped
      executor.select({ cnt: sql<number>`count(*)` }).from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .innerJoin(wishlists, sql`${wishlists.itemName} ILIKE '%' || ${items.name} || '%'`)
        .where(and(eq(items.ownerId, userId), completedWhere, eq(wishlists.urgency, "urgent"))),
      // Courier deliveries (any side)
      executor.select({ cnt: sql<number>`count(*)` }).from(itemRequests).where(and(or(eq(itemRequests.requesterId, userId), ownerItemsSub), completedWhere, eq(itemRequests.deliveryMethod, "courier"))),
    ]);

    const total          = Number(totalRow?.cnt ?? 0);
    const lent           = Number(lentRow?.cnt ?? 0);
    const gifts          = Number(giftRow?.cnt ?? 0);
    const swaps          = Number(swapRow?.cnt ?? 0);
    const borrows        = Number(borrowRow?.cnt ?? 0);
    const listed         = Number(itemsRow?.cnt ?? 0);
    const reviewsLeft    = Number(reviewsLeftRow?.cnt ?? 0);
    const refs           = Number(referralRow?.cnt ?? 0);
    const weekly         = Number(weeklyRow?.cnt ?? 0);
    const reviewsRx      = Number(reviewsReceivedRow?.cnt ?? 0);
    const urgent         = Number(urgentRow?.cnt ?? 0);
    const courier        = Number(courierRow?.cnt ?? 0);
    const repScore       = Number(user?.trustScore ?? 0);

    const metKeys: string[] = [];
    if (total >= 1)       metKeys.push('first_transaction');
    if (total >= 5)       metKeys.push('five_transactions');
    if (total >= 10)      metKeys.push('ten_transactions');
    if (lent >= 5)        metKeys.push('five_lends');
    if (gifts >= 1)       metKeys.push('first_gift');
    if (gifts >= 3)       metKeys.push('three_gifts');
    if (swaps >= 1)       metKeys.push('first_swap');
    if (user?.isVerified) metKeys.push('verified_member');
    // Milestone-origin badges
    if (swaps >= 5)       metKeys.push('five_swaps');
    if (gifts >= 10)      metKeys.push('ten_gifts');
    if (borrows >= 5)     metKeys.push('five_borrows');
    if (listed >= 5)      metKeys.push('five_listed');
    if (listed >= 10)     metKeys.push('power_lister');
    if (reviewsLeft >= 5) metKeys.push('five_reviews_left');
    if (refs >= 1)        metKeys.push('community_builder');
    if (refs >= 5)        metKeys.push('referral_5');
    if (refs >= 20)       metKeys.push('shareswap_ambassador');
    if (weekly >= 3)      metKeys.push('three_in_week');
    // Newly added badges
    if (total >= 5)       metKeys.push('reliable_borrower');
    if (total >= 10)      metKeys.push('trusted_exchanger');
    if (lent >= 10)       metKeys.push('super_lender');
    if (total >= 20)      metKeys.push('rising_star');
    if (total >= 25)      metKeys.push('exchange_veteran');
    if (urgent >= 1)      metKeys.push('urgent_helper');
    if (courier >= 1)     metKeys.push('courier_rider');
    {
      const [earnedRow] = await executor.select({ total: sql<number>`coalesce(sum(amount), 0)` }).from(shareCoinsTransactions).where(and(eq(shareCoinsTransactions.userId, userId), sql`amount > 0`));
      if (Number(earnedRow?.total ?? 0) >= 50) metKeys.push('coin_collector');
    }
    {
      const [wlRow] = await executor.select({ cnt: sql<number>`count(*)` }).from(wishlists).where(eq(wishlists.userId, userId));
      if (Number(wlRow?.cnt ?? 0) >= 3) metKeys.push('wish_maker');
    }
    {
      const [ppRow] = await executor.select({ cnt: sql<number>`count(*)` }).from(items).where(and(eq(items.ownerId, userId), sql`array_length(items.photos, 1) >= 5`));
      if (Number(ppRow?.cnt ?? 0) >= 1) metKeys.push('photo_pro');
    }
    {
      const gnRes = await executor.execute(sql`SELECT COUNT(*) AS cnt FROM (SELECT item_requests.item_id FROM item_requests INNER JOIN items ON items.id = item_requests.item_id WHERE items.owner_id = ${userId} AND item_requests.status IN ('COMPLETED','COMPLETED_EARLY') GROUP BY item_requests.item_id HAVING COUNT(DISTINCT item_requests.requester_id) >= 3) AS subq`);
      if (Number((gnRes.rows?.[0] as any)?.cnt ?? 0) >= 1) metKeys.push('good_neighbour');
    }
    {
      const wwRes = await executor.execute(sql`SELECT COUNT(*) AS cnt FROM item_requests ir INNER JOIN items i ON i.id = ir.item_id WHERE ir.status IN ('COMPLETED','COMPLETED_EARLY') AND ((i.owner_id = ${userId} AND EXISTS (SELECT 1 FROM users u WHERE u.id = ir.requester_id AND ir.created_at >= u.created_at AND ir.created_at - u.created_at < INTERVAL '30 days')) OR (ir.requester_id = ${userId} AND EXISTS (SELECT 1 FROM users u WHERE u.id = i.owner_id AND ir.created_at >= u.created_at AND ir.created_at - u.created_at < INTERVAL '30 days')))`);
      if (Number((wwRes.rows?.[0] as any)?.cnt ?? 0) >= 1) metKeys.push('welcome_wagon');
    }
    if (reviewsRx >= 10)  metKeys.push('well_loved');
    if (repScore >= 300)  metKeys.push('neighbourhood_hero');
    if (repScore >= 500 && lent >= 20) metKeys.push('shareswap_legend');
    // Fast Responder: 5+ completed exchanges (as owner) resolved within 48 hours
    {
      const [frCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(and(
          eq(items.ownerId, userId),
          or(eq(itemRequests.status, "COMPLETED"), eq(itemRequests.status, "COMPLETED_EARLY")),
          sql`item_requests.accepted_at < item_requests.created_at + interval '48 hours'`
        ));
      if (Number(frCount?.count || 0) >= 5) metKeys.push('fast_responder');
    }
    // Five-Star Neighbour: 5+ reviews with avg >= 4.8
    {
      const [rRow] = await executor
        .select({ cnt: sql<number>`count(*)`, avg: sql<number>`avg(${userReviews.rating})` })
        .from(userReviews).where(eq(userReviews.reviewedUserId, userId));
      if (Number(rRow?.cnt || 0) >= 5 && Number(rRow?.avg || 0) >= 4.8) metKeys.push('five_star_neighbour');
    }
    // Early Member: joined before Sept 1, 2026
    {
      const [u] = await executor.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, userId)).limit(1);
      if (u?.createdAt && new Date(u.createdAt) < new Date('2026-09-01')) metKeys.push('early_member');
    }
    if (reviewsRx >= 5)   metKeys.push('five_reviews_received');

    await awardAchievementKeys(userId, metKeys, executor);
  } catch (err) {
    console.error('Error checking/awarding achievements:', err);
  }
}
// ─────────────────────────────────────────────────────────────────────────────

// Initialize Stripe - will be loaded from connector
import { getUncachableStripeClient, getStripePublishableKey } from "../stripe.server";
import { completeVerificationIfReady } from "../verification-completion";
import { cardIsExpired, cardIsUsable } from "../card-usable";
import { CARD_EXPIRY_EVERY_MS, CARD_EXPIRY_JOB, sweepCardExpiry } from "../card-expiry-service";
import { subscriptionWebhookHandler, type SubscriptionWebhookDeps } from "../subscription-webhook";
import { DISPUTE_WEBHOOK_PATH, REVENUECAT_WEBHOOK_PATH, SUBSCRIPTION_WEBHOOK_PATH, isServerToServerPath } from "../server-to-server-routes";
import { createRevenueCatCleanup, refreshStoreSubscription, revenueCatWebhookHandler, syncMemberFromRevenueCat, RevenueCatNotConfiguredError, type RevenueCatDeps } from "../revenuecat.js";
import { disputeWebhookHandler } from "../dispute-webhook";
import { getWalletSummary, parseCursor, parsePageLimit } from "../wallet-summary";
import { handoffSweepLimiter } from "../handoff-sweep-limit";
import { stripeErrorDetails } from "../stripe-period";
import { subscribeWithSavedCard, confirmSubscriptionPayment, previewPlanChange, syncSubscriptionWithStripe, keepCurrentPlan, dbUpgradeStore } from "../subscription-upgrade";
import { reconcileMember } from "../member-reconcile.js";
import { stripeBlockedByStore } from "../member-entitlements.js";
import { connectPendingVerification, connectRequirementsDue } from "../connect-status";
import { connectLinkUrls, connectReturnHandler, connectRefreshHandler, CONNECT_RETURN_PATH, CONNECT_REFRESH_PATH } from "../stripe-connect-return";
import { subscriptionReturnHandler, stripeReturnUrl, confirmCheckoutSession, dbConfirmStore } from "../subscription-return";

// Helper to get stripe client (lazy loaded from connector)
let stripeClient: Stripe | null = null;
async function getStripe(): Promise<Stripe> {
  if (!stripeClient) {
    stripeClient = await getUncachableStripeClient();
  }
  return stripeClient;
}

// Legacy alias for existing code - proxy to async stripe client
const stripe = createLazyStripe(getStripe);

// Type extension for Passport.js session data
declare module 'express-session' {
  interface SessionData {
    passport?: {
      user: number;
    };
  }
}

function calculateDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371; // Earth's radius in kilometers
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function calculateBoundingBox(lat: number, lon: number, radiusKm: number) {
  const R = 6371; // Earth's radius in kilometers
  const latRad = (lat * Math.PI) / 180;
  
  // Calculate latitude bounds
  const latDelta = (radiusKm / R) * (180 / Math.PI);
  let minLat = Math.max(-90, lat - latDelta);  // Clamp to valid latitude range
  let maxLat = Math.min(90, lat + latDelta);
  
  // Calculate longitude bounds (adjusted for latitude)
  // Handle extreme latitudes where cos(lat) approaches 0
  const cosLat = Math.cos(latRad);
  const lonDelta = cosLat > 0.001 
    ? (radiusKm / (R * cosLat)) * (180 / Math.PI) 
    : 180; // At poles, search all longitudes
  
  let minLon = lon - lonDelta;
  let maxLon = lon + lonDelta;
  
  // Handle antimeridian crossing (longitude wrap around ±180)
  let crossesAntimeridian = false;
  if (minLon < -180) {
    minLon += 360;
    crossesAntimeridian = true;
  }
  if (maxLon > 180) {
    maxLon -= 360;
    crossesAntimeridian = true;
  }
  
  return { minLat, maxLat, minLon, maxLon, crossesAntimeridian };
}

// Security: Configure multer with memory storage for object storage uploads
const memoryStorage = multer.memoryStorage();

/** An item keeps at most this many photos (the apps allow five). */
const MAX_ITEM_PHOTOS = 5;

// Security: File upload validation and limits
const upload = multer({
  storage: memoryStorage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB max file size
    files: 10, // Max 10 files per request
  },
  fileFilter: function (req, file, cb) {
    // Only allow image files
    const allowedMimeTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];
    const allowedExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
    
    const ext = path.extname(file.originalname).toLowerCase();
    const mimeType = file.mimetype.toLowerCase();
    
    if (allowedMimeTypes.includes(mimeType) && allowedExtensions.includes(ext)) {
      cb(null, true);
    } else {
      // A refusal of the file, not a server fault: the person is told what was wrong (a 400), not "something went wrong on our side".
      const refusal = new Error(`That photo can't be used (${mimeType || "unknown type"}). Use a JPEG, PNG, GIF or WebP image.`) as Error & { status: number; code: string };
      refusal.status = 400;
      refusal.code = "INVALID_IMAGE_TYPE";
      cb(refusal);
    }
  },
});

// Verification level: the rule lives in ../verification.ts so every route and /api/user agree.
// Middleware to require email verification for most actions
async function requireEmailVerified(req: any, res: any, next: any) {
  if (!req.isAuthenticated() || !req.user) {
    return res.status(401).json({ error: "Please sign in to continue" });
  }

  const verification = await getVerificationForUser(req.user.id);
  if (!verification.emailVerified) {
    return res.status(403).json({ 
      error: "Please verify your email address to access this feature",
      code: "EMAIL_NOT_VERIFIED"
    });
  }

  req.verificationLevel = verification;
  next();
}

/** A signed-in member, verified or not. For the few actions an unverified email may still do (see requireEmailVerified for the rest). */
function requireSignedInAnyEmail(req: any, res: any, next: any) {
  if (!req.isAuthenticated() || !req.user) {
    return res.status(401).json({ error: "Please sign in to continue" });
  }
  next();
}

// ─────────────────────────────────────────────────────────────────────────────

type RentalPaymentHoldStripeClient = {
  customers: { create: typeof stripe.customers.create };
  paymentIntents: {
    create: typeof stripe.paymentIntents.create;
    retrieve: typeof stripe.paymentIntents.retrieve;
    cancel: typeof stripe.paymentIntents.cancel;
  };
};

// The hold covers the scheduled return date plus one day of return processing, plus one day in which the owner can still open a claim: a
// claim captures the deposit when it is opened, and a claim can only be opened until 24 hours before the hold expires (hold-claim-deadline.ts).
// A card whose hold would expire sooner than that falls back to the refundable charge. Both values stay deployment-configurable.
const RETURN_PROCESSING_BUFFER_HOURS = Math.max(0, Number(process.env.DEPOSIT_RETURN_PROCESSING_BUFFER_HOURS ?? 24));
const CLAIM_REVIEW_BUFFER_HOURS = Math.max(0, Number(process.env.DEPOSIT_CLAIM_REVIEW_BUFFER_HOURS ?? 24));
// Extended authorization is opt-in.  Without an explicit provider configuration
// we only use the ordinary, conservative authorization window for preselection.
const configuredAuthorizationHours = Number(process.env.STRIPE_EXTENDED_AUTHORIZATION_WINDOW_HOURS);
const PRECHECK_AUTHORIZATION_WINDOW_HOURS =
  Number.isFinite(configuredAuthorizationHours) && configuredAuthorizationHours > 0
    ? configuredAuthorizationHours
    : 7 * 24;

function requiredDepositProtectionEnd(endDate: Date | null): Date | null {
  // The hold has to cover the whole due day, so the buffers start at its end, not at UTC midnight.
  const endOfDueDay = endOfLocalDay(endDate, timezoneForRequest());
  if (!endOfDueDay) return null;
  return new Date(endOfDueDay.getTime() + (RETURN_PROCESSING_BUFFER_HOURS + CLAIM_REVIEW_BUFFER_HOURS) * 60 * 60 * 1000);
}

/** What an inbox row says when its last message is an event the app has no wording for, or one whose text is an internal code. */
const INBOX_EVENT_FALLBACK = "New update on your request";
/** An internal event code ("request_cancelled", "deposit_released") rather than words. */
const isRawEventCode = (text: string | null | undefined) => !text || /^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(text.trim());
/** The few event details an inbox row needs to word the event like its chat stamp. */
function inboxEventMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ["mode", "depositMode", "amount", "processingFeeRefunded", "rentalFeeRefunded", "refundable", "requestedEndDate", "days", "returnDeposit"]) {
    if (meta[key] !== undefined) out[key] = meta[key];
  }
  return out;
}

/** Chat stamp for a placed deposit. depositMode lets clients choose "Temporary hold placed" vs "Refundable deposit charged". */
function depositConfirmedMessage(args: { senderId: number; receiverId: number; requestId: number; mode: string | null | undefined; amount: number | string | null | undefined }) {
  const refundable = args.mode === "refundable_charge";
  const amount = Number(args.amount ?? 0);
  return {
    senderId: args.senderId, receiverId: args.receiverId, requestId: args.requestId, messageType: "event" as const,
    content: refundable ? depositCopy.refundableChargedChat(amount) : depositCopy.holdPlacedChat(amount),
    metadata: { eventType: "deposit_confirmed", depositMode: refundable ? "refundable_charge" : "authorization", mode: refundable ? "refundable_charge" : "authorization", amount },
  };
}

function depositReleasedMessage(args: { senderId: number; receiverId: number; requestId: number; amount: number | string | null | undefined; mode?: string | null }) {
  const amount = Number(args.amount ?? 0);
  const refundable = args.mode === "refundable_charge";
  return {
    senderId: args.senderId, receiverId: args.receiverId, requestId: args.requestId, messageType: "event" as const,
    content: refundable ? depositCopy.refundableRefundedChat(amount) : depositCopy.holdReleasedChat(amount),
    metadata: { eventType: "deposit_released", depositMode: refundable ? "refundable_charge" : "authorization", amount },
  };
}

/**
 * The processing fee a borrower pays on a refundable-charge deposit: Stripe's cost plus the markup (deposit-bands.ts). A held deposit has
 * no fee and a charged one always does: it is never waived, whatever the borrower's history, and it follows the FINAL dates (a counter
 * that lengthens a borrow into a charge carries the fee). `waived` stays in the answer, always false, for the apps that read it.
 */
function borrowProcessingFee(depositAmount: number, mode: DepositMode): { standard: number; waived: boolean; amount: number } {
  const standard = depositProcessingFee(depositAmount, mode);
  return { standard, waived: false, amount: standard };
}

/** A rental's processing fee when its deposit becomes a refundable charge: on the rental plus the deposit, charged with the rental payment (never waived). */
function rentalChargedModeFee(rentalAmount: number, depositAmount: number) {
  const amount = processingFeeFor(rentalAmount + depositAmount);
  return { standard: amount, waived: false, amount };
}

function refundableConsentBody(requestId: number, depositAmount: number, requiredProtectionEnd: Date | null, reason: string, kind: "rental" | "borrow" = "rental", fee?: { standard: number; waived: boolean; amount: number }) {
  return {
    depositMode: "refundable_charge",
    selectionState: "consent_required",
    selectionReason: reason,
    depositAmount,
    // A borrow's refundable charge carries a non-refundable processing fee (0 when waived); the card is charged deposit + fee.
    ...(fee ? { processingFee: fee.amount, processingFeeStandard: fee.standard, processingFeeWaived: fee.waived } : {}),
    requiredProtectionEnd: requiredProtectionEnd?.toISOString() ?? null,
    consentRequired: true,
    consentMessage: depositCopy.refundableConsentMessage(depositAmount, kind, { processingFee: fee?.amount ?? null, longBorrow: reason === "borrow_exceeds_hold_length" || reason === "rental_exceeds_hold_length" }),
    consentEndpoint: `/api/requests/${requestId}/confirm-refundable-deposit`,
  };
}

export function computeAuthoritativeBorrowDeposit(item: any, trustScore: number | null) {
  // The deposit comes from the item's replacement value (the AI's value, or the fallback) and its deposit band, never from the owner's
  // price range or the ShareCoin tier. An item with no value cannot be borrowed (requests are refused before this is reached).
  const value = Number(item.replacementValue);
  if (!(value > 0)) throw new Error(`Item ${item.id ?? ""} has no replacement value, so it has no borrow deposit`);
  const base = borrowDepositBase(value);
  // The discount follows the borrower's trust level (Newcomer 0% ... ShareSwap Champion 60%).
  const trust = trustScore || 0;
  const discount = trustDepositDiscountPercent(trust);
  const amount = base <= 5 ? 5 : Math.max(5, Math.round(base * (1 - discount / 100)));
  return { amount, base, discount: amount === 5 && base * (1 - discount / 100) < 5 ? 0 : discount, trust };
}

/**
 * The agreed deposit of an in-person borrow, worked out the same way as an in-app one (item value band, less the borrower's trust discount),
 * so the owner's and borrower's "get / give the deposit" reminders can name the amount. Nothing is paid in the app. Empty when the item has no value.
 */
async function inPersonDepositFields(requestId: number) {
  const [row] = await db
    .select({ item: items, trustScore: users.trustScore })
    .from(itemRequests)
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .innerJoin(users, eq(users.id, itemRequests.requesterId))
    .where(eq(itemRequests.id, requestId))
    .limit(1);
  if (!row || !(Number(row.item.replacementValue) > 0)) return {};
  const calc = computeAuthoritativeBorrowDeposit(row.item, row.trustScore ?? null);
  return {
    trustDepositAmount: calc.amount.toString(),
    trustDepositBaseAmount: calc.base.toString(),
    trustDiscountPercentage: calc.discount,
    requesterTrustScoreSnapshot: calc.trust,
  };
}

/**
 * Core logic behind POST /api/rentals/create-payment-hold, pulled out of the route
 * handler so it can be exercised directly in tests with an injected Stripe client
 * instead of a live network call. Returns an HTTP-shaped { status, body } pair —
 * the route handler is a thin wrapper mapping this onto res.status(...).json(...).
 *
 * Creates a manual-capture ("hold") PaymentIntent for the deposit amount ONLY. The
 * rental amount + processing fee are charged later, as a separate PaymentIntent,
 * once the deposit hold is confirmed (see confirmRentalDeposit below) — this keeps
 * the deposit an authorization the borrower's card can be released from without
 * ever having been charged.
 */
export async function createRentalPaymentHold({
  requestId,
  userId,
  confirmIfSaved,
  stripeClient = stripe,
  depositMode = rentalDepositMode(),
}: {
  requestId: number;
  userId: number;
  confirmIfSaved?: boolean;
  stripeClient?: RentalPaymentHoldStripeClient;
  /** Always a refundable charge in production (rentalDepositMode); "authorization" only lets the tests exercise the old hold mechanics. */
  depositMode?: DepositMode;
}): Promise<{ status: number; body: any }> {
  // A stored card Stripe no longer has (or that sits on another customer) is cleared here, before any lock or charge.
  if (!(await cardIsUsableBeforeCharge(stripeClient as any, dbCardStore, userId))) {
    return { status: 400, body: { error: READD_CARD_MESSAGE, code: "CARD_STALE" } };
  }
  // Lock the request row for the whole read-check-record sequence so two concurrent
  // create-payment-hold calls for the same request can't race on the attempt counter
  // below and each think they need a fresh PaymentIntent.
  const attemptInfo = await db.transaction(async (tx) => {
    await tx.execute(sql`
      SELECT 1 FROM ${itemRequests}
      WHERE ${itemRequests.id} = ${requestId}
      FOR UPDATE
    `);

    const [requestRow] = await tx
      .select()
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(eq(itemRequests.id, requestId))
      .limit(1);

    if (!requestRow || requestRow.item_requests.requesterId !== userId) {
      return { status: 403 as const, error: "Unauthorized" };
    }
    const request = requestRow.item_requests;

    if (request.status !== "ACCEPTED") {
      return { status: 400 as const, error: "Request is not in accepted state" };
    }

    // Never trust client-submitted dollar amounts for what gets charged — a caller could
    // otherwise create a valid-looking deposit hold with a falsified (e.g. zero) rental
    // amount from the very start. Compute the authoritative deposit/rental/processing-fee
    // figures server-side from the item's own pricing fields and the request's finalized
    // date range; these are the only values ever used for PaymentIntent amounts, metadata,
    // and downstream bookkeeping.
    const pricing = computeAuthoritativeRentalPricing(requestRow.items, request.startDate, request.endDate);
    if (!pricing) {
      console.error("Could not compute valid rental pricing for request", requestId);
      return { status: 400 as const, error: "Could not determine rental pricing for this request" };
    }
    const requiredProtectionEnd = requiredDepositProtectionEnd(request.endDate);
    // A request beyond even our configured authorization capability must not
    // create a speculative hold. The UI must obtain explicit refundable-charge
    // consent instead.
    // Every rental, of any length, takes the deposit as a refundable charge in the same payment as the rental and fee (rentalDepositMode),
    // decided before any card is touched. Only borrows of 3 days or less are held. The hold branch below is kept only as the old path.
    const longRental = depositMode === "refundable_charge";
    if (longRental || (requiredProtectionEnd && requiredProtectionEnd.getTime() > Date.now() + PRECHECK_AUTHORIZATION_WINDOW_HOURS * 60 * 60 * 1000)) {
      const reason = longRental ? "rental_exceeds_hold_length" : "request_exceeds_authorization_window";
      await tx.update(itemRequests).set({
        depositMode: "refundable_charge",
        depositSelectionState: "consent_required",
        depositSelectionReason: reason,
        depositRequiredProtectionEnd: requiredProtectionEnd,
      }).where(eq(itemRequests.id, requestId));
      return {
        status: 409 as const,
        consent: refundableConsentBody(requestId, pricing.depositAmount, requiredProtectionEnd, reason, "rental", rentalChargedModeFee(pricing.rentalAmount, pricing.depositAmount)),
      };
    }

    // The deterministic idempotency key used to create the deposit PI must change once a
    // prior attempt is terminally dead (cancelled — e.g. because the rental/fee charge
    // failed after this hold was authorized), or Stripe would forever hand back that same
    // dead PaymentIntent and the borrower could never actually pay for this request again.
    // Reuse the same attempt number (and thus the same PI) while a prior attempt is still
    // open, so an accidental resubmission (refresh, double-tap) doesn't open a second hold.
    let attemptNum = request.depositHoldAttemptNum || 0;
    let reuseExistingPI: string | null = null;
    if (request.depositHoldAttemptId) {
      // A failed lookup is not proof of cancellation. Propagate it rather than
      // advancing the attempt key and potentially authorizing a second hold.
      const priorPI = await stripeClient.paymentIntents.retrieve(request.depositHoldAttemptId);
      if (priorPI.status === "canceled") {
        attemptNum += 1;
      } else {
        reuseExistingPI = priorPI.id;
      }
    }

    // Stamp the currency before any PaymentIntent exists. A request that already has one keeps its own.
    const currency = currencyForNewCharge(request);
    await stampPaymentCurrency(tx, requestId, request, currency);

    return { status: 200 as const, request, pricing, attemptNum, reuseExistingPI, requiredProtectionEnd, currency };
  });

  if (attemptInfo.status !== 200) {
    return { status: attemptInfo.status, body: attemptInfo.consent ?? { error: attemptInfo.error } };
  }
  const { request, pricing, attemptNum, reuseExistingPI, requiredProtectionEnd, currency } = attemptInfo;
  const { depositAmount, rentalAmount, processingFee } = pricing;
  const platformFee = 0;

  // If a still-open PaymentIntent already exists for this exact attempt, just return it
  // instead of calling Stripe again — avoids any ambiguity about which idempotency key
  // to reuse and guarantees the borrower keeps paying against the same authorization.
  if (reuseExistingPI) {
    const existing = await stripeClient.paymentIntents.retrieve(reuseExistingPI);
    const hasSavedCardExisting = !!existing.payment_method;
    return {
      status: 200,
      body: {
        clientSecret: existing.client_secret,
        paymentIntentId: existing.id,
        hasSavedCard: hasSavedCardExisting,
        alreadyConfirmed: existing.status === "succeeded" || existing.status === "requires_capture",
        depositAmount,
        rentalAmount,
        totalHoldAmount: rentalAmount + depositAmount + processingFee,
      },
    };
  }

  // Only the deposit is authorized (held) here — it is captured later via the same
  // release/dispute flow used by the dedicated deposit-hold endpoint. The rental amount
  // and processing fee are captured immediately, but as a SEPARATE PaymentIntent created
  // right after this hold is confirmed (see /confirm-rental-deposit), so a declined
  // authorization never results in a charge, and the deposit hold stays open independent
  // of the rental charge.
  const totalChargeAmount = rentalAmount + depositAmount + processingFee;

  // Look up user's saved payment method from verification
  const [userRecord] = await db
    .select({
      stripeCustomerId: users.stripeCustomerId,
      stripePaymentMethodId: users.stripePaymentMethodId,
      email: users.email,
      fullName: users.fullName,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const hasSavedCard = !!(userRecord?.stripeCustomerId && userRecord?.stripePaymentMethodId);

  // Ensure a Stripe customer exists so a freshly-entered card can be reused off-session
  // for the rental+fee charge immediately after this deposit hold is confirmed.
  let customerId = userRecord?.stripeCustomerId;
  if (!customerId) {
    const customer = await stripeClient.customers.create({
      email: userRecord?.email || undefined,
      name: userRecord?.fullName || undefined,
      metadata: { userId: userId.toString() },
    });
    customerId = customer.id;
    await db.update(users).set({ stripeCustomerId: customerId }).where(eq(users.id, userId));
  }

  const paymentIntentParams: any = {
    amount: Math.round(depositAmount * 100),
    currency,
    capture_method: "manual",
    customer: customerId,
    metadata: {
      type: "rental_payment_deposit",
      requestId: requestId.toString(),
      userId: userId.toString(),
      depositAmount: depositAmount.toString(),
      rentalAmount: (rentalAmount || 0).toString(),
      processingFee: (processingFee || 0).toString(),
      platformFee: (platformFee || 0).toString(),
    },
  };

  if (hasSavedCard) {
    // Attach saved card — user won't need to enter card details
    paymentIntentParams.payment_method = userRecord!.stripePaymentMethodId;
    // Native app path: confirm immediately off-session so no Stripe UI is needed.
    if (confirmIfSaved) {
      paymentIntentParams.confirm = true;
      paymentIntentParams.off_session = true;
    }
  } else {
    // Card is being entered fresh via Stripe Elements — mark it reusable off-session so
    // the rental+fee PaymentIntent can be charged immediately after this hold is confirmed.
    paymentIntentParams.setup_future_usage = "off_session";
  }

  const { paymentIntent } = await prepareDepositAuthorization({
    stripeClient,
    parameters: paymentIntentParams,
    attemptNumber: attemptNum,
    // Hash the full payload (card, metadata, fees) so a changed payload never reuses a key Stripe bound to different parameters.
    keyForAttempt: (number) => depositHoldIdempotencyKey(`deposit-hold-${requestId}-${Math.round(depositAmount * 100)}-${Math.round((rentalAmount || 0) * 100)}-${Math.round((processingFee || 0) * 100)}`, paymentIntentParams, number),
    onAttempt: async ({ attemptNumber, paymentIntentId }) => {
      await db.update(itemRequests).set({
        depositHoldAttemptId: paymentIntentId,
        depositHoldAttemptNum: attemptNumber,
        depositMode: "authorization",
        depositSelectionState: "hold_attempted",
        depositSelectionReason: null,
        depositRequiredProtectionEnd: requiredProtectionEnd,
      }).where(eq(itemRequests.id, requestId));
    },
  });

  const alreadyConfirmed =
    hasSavedCard &&
    !!confirmIfSaved &&
    (paymentIntent.status === "succeeded" || paymentIntent.status === "requires_capture");

  // A confirmed hold exposes the card network's actual deadline immediately.
  // Never guess it: cancel an insufficient hold and require visible consent.
  if (paymentIntent.status === "requires_capture") {
    const captureBefore = getPaymentIntentCaptureBefore(paymentIntent);
    if (!captureBefore || (requiredProtectionEnd && captureBefore < requiredProtectionEnd)) {
      await stripeClient.paymentIntents.cancel(paymentIntent.id);
      await db.update(itemRequests).set({
        depositHoldAttemptId: paymentIntent.id,
        depositMode: "refundable_charge",
        depositSelectionState: "consent_required",
        depositSelectionReason: "authorization_window_insufficient",
        depositRequiredProtectionEnd: requiredProtectionEnd,
      }).where(eq(itemRequests.id, requestId));
      return { status: 409, body: refundableConsentBody(requestId, depositAmount, requiredProtectionEnd, "authorization_window_insufficient", "rental", rentalChargedModeFee(rentalAmount, depositAmount)) };
    }
  }

  return {
    status: 200,
    body: {
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
      hasSavedCard,
      alreadyConfirmed,
      depositAmount,
      rentalAmount,
      totalHoldAmount: totalChargeAmount,
    },
  };
}

/** A card failure on the refundable deposit charge, for the server log (no card details). */
function req_log_card_failure(requestId: number, userId: number, error: any) {
  console.warn("refundable deposit charge refused by the card", { requestId, userId, code: error?.code ?? error?.raw?.code, declineCode: error?.decline_code ?? error?.raw?.decline_code });
}

/**
 * This is deliberately separate from hold creation: callers reach it only
 * after displaying refundableConsentBody.consentMessage and collecting an
 * affirmative UI action. Amount and dates are recomputed on the server.
 */
export async function confirmRefundableDeposit({
  requestId, userId, stripeClient = stripe,
}: { requestId: number; userId: number; stripeClient?: any }): Promise<{ status: number; body: any }> {
  if (!(await cardIsUsableBeforeCharge(stripeClient, dbCardStore, userId))) {
    return { status: 400, body: { error: READD_CARD_MESSAGE, code: "CARD_STALE" } };
  }
  const outcome = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${requestId} FOR UPDATE`);
    const [row] = await tx.select({ item_requests: itemRequests, items, trustScore: users.trustScore }).from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).innerJoin(users, eq(users.id, itemRequests.requesterId))
      .where(eq(itemRequests.id, requestId)).limit(1);
    if (!row) return { status: 404, body: { error: "Request not found" } };
    const request = row.item_requests;
    if (request.requesterId !== userId) return { status: 403, body: { error: "Unauthorized" } };
    if (request.status !== "ACCEPTED") return { status: 400, body: { error: "Request is not in accepted state" } };
    const pricing = request.requestType === "BORROW"
      ? (() => { const borrow = computeAuthoritativeBorrowDeposit(row.items, row.trustScore); return { depositAmount: borrow.amount, borrow }; })()
      : computeAuthoritativeRentalPricing(row.items, request.startDate, request.endDate);
    if (!pricing) return { status: 400, body: { error: "Could not determine deposit for this request" } };
    const requiredProtectionEnd = requiredDepositProtectionEnd(request.endDate);
    if (request.depositSelectionState !== "consent_required" && request.depositMode !== "refundable_charge") {
      return { status: 409, body: { error: "Refundable deposit consent is not required for this request" } };
    }
    if (request.depositPaymentIntentId) {
      const existing = await stripeClient.paymentIntents.retrieve(request.depositPaymentIntentId);
      if (existing.status !== "succeeded") return {
        status: existing.status === "succeeded" ? 200 : 402,
        body: {
          depositMode: "refundable_charge", selectionState: existing.status === "succeeded" ? "confirmed" : "payment_pending",
          paymentIntentId: existing.id, clientSecret: existing.client_secret,
          stripeStatus: existing.status, requiresAction: existing.status === "requires_action",
        },
      };
      // Continue below so a timeout after deposit collection finishes ancillary
      // charges/finalization instead of treating the PI alone as completion.
      return { status: 200, body: { paymentIntentId: existing.id, depositAmount: pricing.depositAmount, resume: true } };
    }
    const [payer] = await tx.select({ customerId: users.stripeCustomerId, paymentMethodId: users.stripePaymentMethodId })
      .from(users).where(eq(users.id, userId)).limit(1);
    if (!payer?.customerId || !payer.paymentMethodId) {
      return { status: 400, body: { error: "No payment method on file. Please add a card in Settings." } };
    }
    // A borrow's ShareCoins are reserved for it (normally at accept), by the funds module's quote and rounding.
    let borrowShareCoins: number | null = null;
    if (request.requestType === "BORROW") {
      const funds = await ensureFundsHeld({ actorId: userId, request, item: row.items }, tx);
      if (funds.block) return { status: funds.block.status, body: funds.block.body };
      borrowShareCoins = funds.amount > 0 ? funds.amount : null;
    }
    const chargeCurrency = currencyForNewCharge(request);
    // A borrow's deposit is charged together with its processing fee, as ONE payment (one Stripe fixed fee); only the deposit is refunded
    // later (deposit-charge.ts). The fee is the server's: nothing for a waived borrower, and a rental's fee is charged with its rental.
    const borrowFee = request.requestType === "BORROW" ? borrowProcessingFee(pricing.depositAmount, "refundable_charge") : null;
    // A rental whose deposit is charged takes rental + deposit + processing fee as ONE payment, like a borrow's deposit + fee; only the
    // deposit is refunded after a safe return (deposit-charge.ts), and the owner's held rental payout points at this same payment.
    const rentalPricing = request.requestType === "RENT" ? (pricing as { rentalAmount: number; processingFeeCharged: number }) : null;
    const rentalCents = Math.round((rentalPricing?.rentalAmount ?? 0) * 100);
    const feeCents = Math.round((borrowFee?.amount ?? rentalPricing?.processingFeeCharged ?? 0) * 100);
    const depositCents = Math.round(pricing.depositAmount * 100);
    const chargeCents = depositCents + rentalCents + feeCents;
    // The idempotency key names the card and the attempt: Stripe replays the first answer for a key, so a key that did not change would hand a
    // borrower who failed with one card the same failure when they try another (or the same card again after a decline). Every card failure
    // below moves the attempt on, and a retry of the SAME attempt (a timeout, a double tap) still finds the same payment.
    const depositAttempt = request.depositHoldAttemptNum || 0;
    let intent: any;
    try {
      intent = await stripeClient.paymentIntents.create({
      amount: chargeCents, currency: chargeCurrency,
      customer: payer.customerId, payment_method: payer.paymentMethodId, confirm: true, off_session: true,
      metadata: {
        type: "refundable_security_deposit", requestId: String(requestId), userId: String(userId),
        depositAmount: String(pricing.depositAmount), requiredProtectionEnd: requiredProtectionEnd?.toISOString() ?? "",
        rentalAmount: String((pricing as any).rentalAmount || 0),
        // Set only when the rental is IN this payment (a rental whose deposit is charged): a cancelling requester gets deposit + rental back.
        ...(rentalCents > 0 ? { rentalAmountCharged: String(rentalPricing!.rentalAmount) } : {}),
        // ONE processing fee per request, and it is in THIS payment: a borrow's (deposit + fee) and a rental's (rental + deposit + fee,
        // on the amount actually charged). One card payment, so Stripe's fixed fee is paid once, as the fee formula assumes.
        processingFee: String(borrowFee ? borrowFee.amount : (rentalPricing?.processingFeeCharged ?? 0)),
      },
      description: depositCopy.stripeRefundableChargeDescription(requestId),
    }, { idempotencyKey: `refundable-deposit-${requestId}-${chargeCents}-${payer.paymentMethodId}-${depositAttempt}` });
    } catch (error: any) {
      // A card the bank or the issuer refuses is the borrower's to fix, not a server fault: answer 402 with the card error, and leave the request
      // exactly as it was (still ACCEPTED, nothing recorded) so they can pay with another card. Anything else is still an error.
      const cardError = isCardVerificationRequired(error) || error?.type === "StripeCardError" || error?.raw?.type === "card_error";
      if (!cardError) throw error;
      await tx.update(itemRequests).set({ depositHoldAttemptNum: depositAttempt + 1 }).where(eq(itemRequests.id, requestId));
      req_log_card_failure(requestId, userId, error);
      return {
        status: 402,
        body: isCardVerificationRequired(error)
          ? { code: CARD_VERIFICATION_REQUIRED_CODE, error: CARD_VERIFICATION_MESSAGE, depositMode: "refundable_charge" }
          : { ...publicPaymentFailure(error), depositMode: "refundable_charge" },
      };
    }
    if (intent.status !== "succeeded") {
      return {
        status: 402,
        body: { depositMode: "refundable_charge", selectionState: "payment_pending", paymentIntentId: intent.id,
          clientSecret: intent.client_secret, stripeStatus: intent.status, requiresAction: intent.status === "requires_action",
          error: intent.status === "requires_action" ? "Your card requires additional authentication." : "The refundable deposit payment was not completed." },
      };
    }
    await tx.update(itemRequests).set({
      depositPaymentIntentId: intent.id, trustDepositAmount: String(pricing.depositAmount),
      paymentCurrency: chargeCurrency,
      depositMode: "refundable_charge", depositSelectionState: "confirmed",
      depositSelectionReason: request.depositSelectionReason, depositRequiredProtectionEnd: requiredProtectionEnd,
      depositConsentAt: new Date(), depositStatus: "held", depositAuthorizedAt: new Date(),
      shareCoinAmount: borrowShareCoins?.toString() ?? request.shareCoinAmount,
    }).where(and(eq(itemRequests.id, requestId), isNull(itemRequests.depositPaymentIntentId)));
    return { status: 200, body: { paymentIntentId: intent.id, depositAmount: pricing.depositAmount, resume: true } };
  });
  if (outcome.status !== 200 || !outcome.body?.resume) return outcome;
  if (requestId && outcome.body.paymentIntentId) {
    // Reuse the battle-tested split confirmation path. It treats the refundable
    // PI as the deposit and creates the rental charge with deterministic keys.
    if ((await db.select({ type: itemRequests.requestType }).from(itemRequests).where(eq(itemRequests.id, requestId)).limit(1))[0]?.type === "RENT") {
      const finalized = await confirmRentalDeposit({ requestId, userId, paymentIntentId: outcome.body.paymentIntentId, stripeClient });
      if (finalized.status !== 200) {
        if (stripeClient.refunds) await stripeClient.refunds.create({ payment_intent: outcome.body.paymentIntentId }, { idempotencyKey: `refundable-deposit-ancillary-failure-${requestId}-${outcome.body.paymentIntentId}` });
        return { status: finalized.status, body: { error: finalized.error ?? "Rental payment failed; refundable deposit was refunded.", selectionState: "payment_failed" } };
      }
    } else {
      const [confirmed] = await db.update(itemRequests).set({ status: "DEPOSIT_CONFIRMED", depositSelectionState: "confirmed" })
        .where(and(eq(itemRequests.id, requestId), eq(itemRequests.status, "ACCEPTED")))
        .returning({ itemId: itemRequests.itemId, amount: itemRequests.trustDepositAmount });
      // The chat stamp for a borrow whose deposit was charged, like the hold's (pay-deposit) and a rental's (confirmRentalDeposit). Only the call that
      // moved the request on stamps it, so a retried confirmation does not repeat it.
      if (confirmed?.itemId) {
        const [owner] = await db.select({ ownerId: items.ownerId }).from(items).where(eq(items.id, confirmed.itemId)).limit(1);
        if (owner?.ownerId) {
          await db.insert(messages).values(depositConfirmedMessage({
            senderId: owner.ownerId, receiverId: userId, requestId, mode: "refundable_charge", amount: confirmed.amount,
          }));
        }
      }
    }
  }
  return { status: 200, body: { success: true, nextStep: "await_handoff", depositMode: "refundable_charge", selectionState: "confirmed", paymentIntentId: outcome.body.paymentIntentId, depositAmount: outcome.body.depositAmount } };
}

type ConfirmRentalDepositStripeClient = {
  paymentIntents: {
    retrieve: typeof stripe.paymentIntents.retrieve;
    create: typeof stripe.paymentIntents.create;
    cancel: typeof stripe.paymentIntents.cancel;
  };
};

/**
 * Core logic behind POST /api/requests/:requestId/confirm-rental-deposit, pulled out
 * of the route handler so it can be exercised directly in tests with an injected
 * Stripe client. Verifies the deposit hold PaymentIntent, then charges the rental
 * amount + processing fee as a SEPARATE automatic-capture PaymentIntent using the
 * same payment method. If that second charge fails, the deposit hold is released
 * (cancelled) and the request is never marked DEPOSIT_CONFIRMED — a failed rental
 * charge must never leave the borrower's card authorized for an unpaid booking.
 */
export async function confirmRentalDeposit({
  requestId,
  userId,
  paymentIntentId,
  stripeClient = stripe,
}: {
  requestId: number;
  userId: number;
  paymentIntentId: string;
  stripeClient?: ConfirmRentalDepositStripeClient;
}): Promise<{ status: number; body: any }> {
  // The whole verify-charge-and-record sequence runs under the request row's lock so a
  // duplicate submission (client retry, double-tap, two tabs) cannot charge the rental
  // fee or create the escrow payout more than once for the same request.
  let heldNetForOwner = 0;
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`
      SELECT 1 FROM ${itemRequests}
      WHERE ${itemRequests.id} = ${requestId}
      FOR UPDATE
    `);

    const [request] = await tx
      .select()
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(eq(itemRequests.id, requestId))
      .limit(1);

    if (!request) {
      return { status: 404, error: "Request not found" };
    }

    if (request.item_requests.requesterId !== userId) {
      return { status: 403, error: "Unauthorized" };
    }

    if (request.item_requests.status !== "ACCEPTED") {
      // A previous call already confirmed this exact deposit — treat a same-PI retry as
      // already handled instead of erroring, so a slow response or client retry after a
      // timeout doesn't look broken (and, crucially, can never re-charge the renter).
      if (request.item_requests.status === "DEPOSIT_CONFIRMED" && request.item_requests.depositPaymentIntentId === paymentIntentId) {
        return { status: 200, request: request.item_requests, alreadyConfirmed: true };
      }
      return { status: 400, error: "Request is not in accepted state" };
    }

    // Verify the PaymentIntent with Stripe
    const paymentIntent = await stripeClient.paymentIntents.retrieve(paymentIntentId, {
      expand: ["latest_charge"],
    });

    // Verify payment intent is in the correct state (succeeded = charged, or requires_capture = manual hold)
    if (paymentIntent.status !== "succeeded" && paymentIntent.status !== "requires_capture") {
      return { status: 400, error: "Payment has not been completed correctly", stripeStatus: paymentIntent.status };
    }

    // Verify the payment intent belongs to this request
    if (paymentIntent.metadata.requestId !== requestId.toString()) {
      return { status: 400, error: "Payment intent does not match this request" };
    }

    // Verify the payment intent belongs to this user
    if (paymentIntent.metadata.userId !== userId.toString()) {
      return { status: 403, error: "Payment intent does not belong to this user" };
    }

    // Never trust amounts from this request's body for money movement or bookkeeping —
    // a client could submit a different rentalAmount/processingFee/depositAmount here than
    // what was actually authorized when the hold was created (e.g. rentalAmount: 0 to skip
    // the rental charge while still confirming the booking). Instead, derive every dollar
    // figure from the PI's metadata, which create-payment-hold set once at creation time
    // and which a client has no way to rewrite afterward.
    const depositAmount = parseFloat(paymentIntent.metadata.depositAmount || "0") || 0;
    const rentalAmount = parseFloat(paymentIntent.metadata.rentalAmount || "0") || 0;
    const processingFee = parseFloat(paymentIntent.metadata.processingFee || "0") || 0;
    const platformFee = parseFloat(paymentIntent.metadata.platformFee || "0") || 0;
    const requiredProtectionEnd = requiredDepositProtectionEnd(request.item_requests.endDate);
    if (paymentIntent.status === "requires_capture") {
      const captureBefore = getPaymentIntentCaptureBefore(paymentIntent);
      if (!captureBefore || (requiredProtectionEnd && captureBefore < requiredProtectionEnd)) {
        await stripeClient.paymentIntents.cancel(paymentIntentId);
        await tx.update(itemRequests).set({
          depositMode: "refundable_charge",
          depositSelectionState: "consent_required",
          depositSelectionReason: "authorization_window_insufficient",
          depositRequiredProtectionEnd: requiredProtectionEnd,
          depositHoldAttemptId: paymentIntentId,
        }).where(eq(itemRequests.id, requestId));
        return { status: 409, ...refundableConsentBody(requestId, depositAmount, requiredProtectionEnd, "authorization_window_insufficient", "rental", rentalChargedModeFee(rentalAmount, depositAmount)) };
      }
    }

    // Belt-and-suspenders: for a live manual-capture hold (the new split flow), the PI's
    // own authorized `amount` must equal the deposit metadata exactly — Stripe itself
    // enforces this, so any mismatch means the metadata was tampered with or corrupted.
    if (paymentIntent.status === "requires_capture" && paymentIntent.amount !== Math.round(depositAmount * 100)) {
      console.error("Deposit PaymentIntent amount does not match its own metadata", paymentIntentId, paymentIntent.amount, depositAmount);
      return { status: 400, error: "Deposit amount could not be verified" };
    }

    // The deposit is only authorized (requires_capture) at this point — it is charged later
    // via the same release/dispute flow as the dedicated deposit-hold endpoint. Charge the
    // rental amount + processing fee now, as a separate PaymentIntent, using the payment
    // method that was just attached to the deposit hold. ("succeeded" means this payment
    // intent predates this split and already charged everything in one go — nothing more to do.)
    let rentalPaymentIntentId: string | null = null;
    const rentalChargeAmount = rentalAmount + processingFee;
    // A rental whose deposit is CHARGED is ONE payment of deposit + rental + processing fee (confirmRefundableDeposit): the rental is
    // already paid in it, so there is no second charge, and the owner's held payout points at this same payment.
    const rentalAmountInPayment = parseFloat(paymentIntent.metadata.rentalAmountCharged || "0") || 0;
    const combinedPayment = paymentIntent.metadata.type === "refundable_security_deposit" && rentalAmountInPayment > 0;
    if (combinedPayment) {
      const expectedCents = Math.round((depositAmount + rentalAmountInPayment + processingFee) * 100);
      if (paymentIntent.status !== "succeeded" || paymentIntent.amount !== expectedCents) {
        console.error("Combined rental payment does not match its own metadata", paymentIntentId, paymentIntent.status, paymentIntent.amount, expectedCents);
        return { status: 400, error: "Payment amount could not be verified" };
      }
      rentalPaymentIntentId = paymentIntentId;
    }
    if (!combinedPayment && (paymentIntent.status === "requires_capture" || paymentIntent.metadata.type === "refundable_security_deposit") && rentalChargeAmount > 0) {
      const depositCustomer = typeof paymentIntent.customer === "string" ? paymentIntent.customer : paymentIntent.customer?.id;
      const depositPaymentMethod = typeof paymentIntent.payment_method === "string" ? paymentIntent.payment_method : paymentIntent.payment_method?.id;

      if (!depositCustomer || !depositPaymentMethod) {
        console.error("Deposit PaymentIntent is missing customer/payment_method", paymentIntentId);
        return { status: 500, error: "Payment method could not be verified. Please try again." };
      }

      try {
        const rentalPI = await stripeClient.paymentIntents.create({
          amount: Math.round(rentalChargeAmount * 100),
          currency: recordCurrency(request.item_requests),
          customer: depositCustomer,
          payment_method: depositPaymentMethod,
          confirm: true,
          off_session: true,
          metadata: {
            type: "rental_payment",
            requestId: requestId.toString(),
            userId: userId.toString(),
            depositPaymentIntentId: paymentIntentId,
            rentalAmount: (rentalAmount || 0).toString(),
            processingFee: (processingFee || 0).toString(),
          },
          description: `Rental payment for ShareSwap request #${requestId}`,
        }, {
          // Deterministic key: retrying this exact confirmation (same deposit hold, same
          // request) must never create a second rental charge — even if our own
          // transaction fails to commit after Stripe has already accepted the charge.
          idempotencyKey: `rental-charge-${requestId}-${paymentIntentId}`,
        });

        // An off-session confirmation can come back without throwing yet still not have
        // actually collected the money — e.g. `requires_action` when the card requires
        // SCA/3DS authentication that off-session can't complete. Only "succeeded" means
        // the rental fee was actually charged; anything else must not be treated as paid.
        if (rentalPI.status !== "succeeded") {
          console.error("Rental PaymentIntent did not succeed after off-session confirmation:", paymentIntentId, rentalPI.id, rentalPI.status);
          try { await stripeClient.paymentIntents.cancel(rentalPI.id); } catch (_) {}
          try { await stripeClient.paymentIntents.cancel(paymentIntentId); } catch (_) {}
          return {
            status: 402,
            error: rentalPI.status === "requires_action"
              ? "Your card requires additional authentication to complete this payment. Please try again from the app so you can confirm it."
              : "Failed to charge the rental fee: payment was not completed.",
            stripeStatus: rentalPI.status,
            depositReleased: true,
          };
        }

        rentalPaymentIntentId = rentalPI.id;
      } catch (chargeError: any) {
        console.error("Error charging rental fee after deposit hold:", chargeError);
        // Release the deposit hold since the rental charge failed — don't leave the
        // borrower's card authorized for a booking that was never actually paid for.
        try { await stripeClient.paymentIntents.cancel(paymentIntentId); } catch (_) {}
        return { status: 402, ...publicPaymentFailure(chargeError), depositReleased: true };
      }
    }

    // Atomically claim the confirmation. The row lock above already serializes concurrent
    // callers, so this WHERE clause is a belt-and-suspenders guard against acting twice.
    const [updated] = await tx
      .update(itemRequests)
      .set({
        status: "DEPOSIT_CONFIRMED",
        depositPaymentIntentId: paymentIntentId,
        trustDepositAmount: depositAmount?.toString(),
        depositStatus: "authorized",
        depositAuthorizedAt: new Date(),
        depositAuthorizationExpiresAt: getPaymentIntentCaptureBefore(paymentIntent),
        depositMode: paymentIntent.metadata.type === "refundable_security_deposit" ? "refundable_charge" : "authorization",
        depositSelectionState: "confirmed",
        depositRequiredProtectionEnd: requiredProtectionEnd,
        rentalAmount: rentalAmount?.toString(),
        rentalProcessingFee: processingFee?.toString(),
        rentalPlatformFee: platformFee?.toString(),
      })
      .where(and(eq(itemRequests.id, requestId), eq(itemRequests.status, "ACCEPTED")))
      .returning();

    if (!updated) {
      throw Object.assign(new Error("Request was already confirmed."), { status: 409 });
    }

    // Create escrow record for rental earnings (held until return confirmed).
    // Commission split: the platform fee (platform-fee.ts: none until June 1, 2027, then 5%, 4% when the renter is Pro) to the platform,
    // the rest to the owner's pending balance. The same for everyone: there is no free first-transactions period.
    // The Stripe processing fee (~2.9% + $0.30) is absorbed by the platform from its 5% cut,
    // so it is never deducted from the owner's share.
    if (rentalAmount && rentalAmount > 0) {
      const actualRentalAmount = rentalAmount;
      // Check renter's subscription tier — Pro gets the reduced platform fee
      const [renterSubRecord] = await tx
        .select({ subscriptionTier: users.subscriptionTier })
        .from(users)
        .where(eq(users.id, request.item_requests.requesterId))
        .limit(1);
      const renterTier = (renterSubRecord as any)?.subscriptionTier || 'free';
      const commissionRate = rentalPlatformFeeRate(renterTier);

      const actualPlatformFee = parseFloat((actualRentalAmount * commissionRate).toFixed(2));
      const netAmount = parseFloat((actualRentalAmount - actualPlatformFee).toFixed(2));

      console.log(`💰 Platform fee $${actualPlatformFee.toFixed(2)} (${(commissionRate * 100).toFixed(0)}%) — owner receives $${netAmount.toFixed(2)}`);

      heldNetForOwner = netAmount;
      // Create held payout record for the owner
      await tx.insert(rentalPayouts).values({
        userId: request.items.ownerId!,
        requestId: requestId,
        amount: actualRentalAmount.toString(),
        rentalAmount: actualRentalAmount.toString(),
        platformFee: actualPlatformFee.toFixed(2),
        processingFee: "0.00",
        netAmount: netAmount.toFixed(2),
        status: 'held',
        stripePaymentIntentId: rentalPaymentIntentId ?? paymentIntentId,
      });

      // Add to owner's pending balance
      await tx
        .update(users)
        .set({
          pendingRentalBalance: sql`COALESCE(${users.pendingRentalBalance}, 0) + ${netAmount.toFixed(2)}`,
        })
        .where(eq(users.id, request.items.ownerId!));

      console.log(`Created escrow for $${netAmount.toFixed(2)} rental earnings (held until the handoff is confirmed) for owner ${request.items.ownerId}`);
    }

    // Notify both parties that the deposit authorization is in place
    await tx.insert(messages).values(depositConfirmedMessage({
      senderId: request.items.ownerId!, receiverId: request.item_requests.requesterId, requestId,
      mode: updated.depositMode, amount: updated.trustDepositAmount,
    }));

    return { status: 200, request: updated, heldNet: heldNetForOwner, ownerId: request.items.ownerId, itemId: request.items.id, itemName: request.items.name };
  });

  if (result.status === 200 && "heldNet" in result && result.heldNet && result.ownerId) {
    await notifyEarningsOnHold({ ownerId: result.ownerId, itemId: result.itemId, itemName: result.itemName, requestId, netAmount: result.heldNet });
  }

  if (result.status !== 200) {
    return {
      status: result.status,
      body: {
        error: result.error,
        ...(result.stripeStatus ? { status: result.stripeStatus } : {}),
        ...(result.depositReleased ? { depositReleased: true } : {}),
      },
    };
  }

  return {
    status: 200,
    body: {
      success: true,
      request: result.request,
      nextStep: "await_handoff",
      message: result.alreadyConfirmed
        ? "Rental deposit was already confirmed."
        : "Rental deposit authorized successfully. Payment secured.",
    },
  };
}

async function runConfirmedReturnPostEffects(context: ReturnRecoveryContext) {
  const request = context.request;
  const item = context.item;
  if (item.ownerId) {
    await notifyAvailabilitySubscribers(item.id, item.name);
  }

  // Keep existing trust, coin, referral, and achievement behavior on the
  // winning finalization path for both HTTP confirmations and recovery workers.
  const physicalReturnAt = request.actualReturnAt
    ? new Date(request.actualReturnAt)
    : new Date();
  const daysLate = calendarDaysLate(request.endDate, physicalReturnAt, timezoneForRequest(request));
  try {
    const hadCommunication = !!request.returnDelayNotifiedAt;
    const returnResult = await awardBorrowReturnPoints(
      request.requesterId!,
      item.ownerId!,
      request.id,
      item.id,
      // An unrated PIN return (nobody answered within 48 hours) is counted as an ordinary good return: never a 5-star one.
      request.returnConditionRating || (request.returnConditionRating === null ? 4 : 5),
      daysLate,
      hadCommunication,
    );
    const borrowerPts = returnResult.borrowerPoints;
    let borrowerMsg: string;
    if (returnResult.penaltyAlreadyApplied) {
      borrowerMsg = "Serious overdue penalty was already applied when this item reached 15 days overdue.";
    } else {
      switch (returnResult.activityType) {
        // Positive awards are scaled down at higher scores, so the text carries the points actually given.
        case "borrow_return_perfect": borrowerMsg = `On-time return, great condition +${borrowerPts}`; break;
        case "borrow_return_good": borrowerMsg = `On-time return +${borrowerPts}`; break;
        case "borrow_return_late_minor": borrowerMsg = daysLate <= 2 ? `1-2 day late return +${borrowerPts}` : `Late return +${borrowerPts}`; break;
        case "borrow_return_late_moderate": borrowerMsg = "Late return −20"; break;
        case "borrow_return_late_severe": borrowerMsg = "Late return −40"; break;
        case "borrow_return_late_critical": borrowerMsg = "Late return −60"; break;
        case "borrow_return_damaged": borrowerMsg = "Damage confirmed −45"; break;
        default: borrowerMsg = "Return processed";
      }
    }
    const lenderPts = returnResult.lenderPoints;
    await db.insert(notifications).values([
      {
        userId: request.requesterId!,
        type: "trust_score_changed",
        title: returnResult.penaltyAlreadyApplied
          ? "Trust score update"
          : borrowerPts > 0
            ? `Trust score +${borrowerPts}`
            : `Trust score −${Math.abs(borrowerPts)}`,
        message: borrowerMsg,
        itemId: item.id,
        requestId: request.id,
        isRead: false,
      },
      ...(lenderPts > 0 ? [{
        userId: item.ownerId!,
        type: "trust_score_changed",
        title: `Trust score +${lenderPts}`,
        message: `Lending completed +${lenderPts}`,
        itemId: item.id,
        requestId: request.id,
        isRead: false,
      }] : []),
    ]);
  } catch (trustError) {
    console.error("Error awarding trust points:", trustError);
  }

  try {
    const borrowerCoins = await awardShareCoinsWithFirstTimeBonus(
      request.requesterId!,
      "BORROW",
      item.name,
      1,
    );
    console.log(`✅ ShareCoins awarded on confirm-return: borrower=${borrowerCoins.totalAwarded}`);
  } catch (coinError) {
    console.error("Error awarding ShareCoins on return:", coinError);
  }

  await checkAndAwardAchievements(request.requesterId!);
  if (item.ownerId) await checkAndAwardAchievements(item.ownerId);
}

/**
 * The background passes that live inside registerRoutes (they close over the Stripe
 * client, push and reward hooks). The scheduled-jobs script receives them through
 * `onScheduledJobs` so it runs exactly the code the API process would, without a
 * second copy. Unlike the in-process timers, these let errors propagate so a run can
 * record a failure.
 */
export interface ScheduledJobRunners {
  runReturnRecovery(): Promise<{ checked: number; completed: number; pending: number }>;
  runOverdueReminders(): Promise<{ remindersCreated: number }>;
  runHandoffSweep(
    mode: "dry-run" | "live",
    log: (line: string) => void,
    /** Tests only: act on just these requests, so a run never touches other rows in a shared database. */
    scope?: { onlyRequestIds?: number[] },
  ): Promise<HandoffDeadlineResult>;
  runExpirySweep(options: RequestExpirySweepOptions): Promise<RequestExpirySweepResult>;
  /** Deletes the accounts whose 14-day grace period is over (dry-run only counts them). Shares its per-account lock with the server's timer. */
  runAccountDeletionSweep(mode: "dry-run" | "live"): Promise<DueSweepResult>;
  /** Completes borrows and rentals whose claims are all decided, then releases the rental earnings that are due. Throws when it fails. */
  runEarningsRelease(): Promise<{ found: number; released: number }>;
  /** The four message jobs. Each message is claimed in the database (a lifecycle event's idempotency key, or a conditional UPDATE), so the server's timer and the script cannot both send it. They throw when they fail. */
  runDepositPaymentReminders(): Promise<number>;
  runClaimResponseReminders(): Promise<number>;
  runDepositOpenNotifications(): Promise<number>;
  runExtensionExpiry(): Promise<{ declined: number }>;
  /** The Return PIN's 48-hour timer: refunds the deposits of returns whose owner did not answer. Throws when a refund failed (the job alerts watch it). */
  runReturnPinRelease(mode: "dry-run" | "live", log: (line: string) => void, scope?: { onlyRequestIds?: number[] }): Promise<{ checked: number; released: number; skipped: number; failed: number }>;
}

export function registerRoutes(
  app: Express,
  options: {
    startBackgroundJobs?: boolean;
    /** Clock for calendar-date checks; tests inject a fixed time near midnight. */
    now?: () => Date;
    /** Receives the background-pass runners once they are defined (see ScheduledJobRunners). */
    onScheduledJobs?: (jobs: ScheduledJobRunners) => void;
    /** Stripe client for request expiry and cancellation; tests inject a fake. Defaults to the real one. */
    stripe?: unknown;
    /** Stripe client, signing secret and store for the subscription webhook; tests inject fakes. */
    subscriptionWebhook?: SubscriptionWebhookDeps;
    /** RevenueCat client, rows and secret for the store-subscription webhook and sync; tests inject fakes. */
    revenueCat?: RevenueCatDeps & { getSecret?: () => string | undefined };
    /** Stripe cleanup, emails and clock for account deletion; tests inject fakes. */
    accountDeletion?: DeletionDeps;
  } = {},
): Server {
  const currentTime = () => (options.now ? options.now() : new Date());

  // Request expiry (see request-expiry-service.ts). Used by read/redeem-time checks;
  // no scheduled expiry sweep is started from here. Whether a read expires anything is the
  // "request-expiry-on-read" switch (job-switches.ts): off outside a deployment unless set.
  const recordReadRun = createReadRunRecorder({ now: currentTime });
  const requestExpiryDeps: RequestExpiryDeps = {
    stripe: (options.stripe ?? stripe) as any,
    readPolicy: () => resolveReadExpiryPolicy(process.env),
    onReadCheck: (summary) => recordReadRun(summary),
    onItemFreed: async (itemId, itemName) => { await notifyAvailabilitySubscribers(itemId, itemName); },
    push: (userId, payload) => sendPushToUser(userId, payload, "requests"),
  };

  /**
   * A deposit hold the borrower authorized just before the request expired would
   * otherwise sit on their card until Stripe's own release. Only a live,
   * uncaptured authorization that belongs to this request and user is cancelled.
   */
  const releaseOrphanedHold = async (requestId: number, userId: number, paymentIntentId: unknown) => {
    if (typeof paymentIntentId !== "string" || !paymentIntentId.startsWith("pi_")) return;
    try {
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
      if (
        intent.status === "requires_capture" &&
        intent.metadata?.requestId === String(requestId) &&
        intent.metadata?.userId === String(userId)
      ) {
        await stripe.paymentIntents.cancel(paymentIntentId, undefined, {
          idempotencyKey: `expire-orphan-${requestId}-${paymentIntentId}`,
        } as any);
      }
    } catch (error) {
      console.error(`[request-expiry] could not release hold ${paymentIntentId} for expired request ${requestId}:`, error);
    }
  };

  /**
   * Responds 410 and returns true when this request is past its handoff window.
   * Only the request's own two people are told anything (and can trigger the
   * expiry check); anyone else falls through to the route's normal 403/404.
   */
  const rejectIfHandoffWindowClosed = async (
    requestId: number,
    res: any,
    userId: number,
    paymentIntentId?: unknown,
  ): Promise<boolean> => {
    if (!Number.isInteger(requestId)) return false;
    const [party] = await db
      .select({ requesterId: itemRequests.requesterId, ownerId: items.ownerId })
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(eq(itemRequests.id, requestId))
      .limit(1);
    if (!party || (party.requesterId !== userId && party.ownerId !== userId)) return false;
    const guard = await guardHandoffWindow(requestId, requestExpiryDeps, currentTime());
    if (!guard.blocked) return false;
    if (paymentIntentId) await releaseOrphanedHold(requestId, userId, paymentIntentId);
    res.status(410).json({
      error: guard.error,
      code: guard.code,
      expired: true,
      handoffCutoffAt: guard.cutoff?.toISOString() ?? null,
    });
    return true;
  };

  setupAuth(app);
  // Write actions wait on acceptance of the current Terms (see terms-enforcement.ts).
  app.use("/api", requireCurrentTerms);
  registerSupportContactRoutes(app);
  registerAiConsentRoutes(app);
  registerBiometricConsentRoutes(app);
  app.use(usernameScrubMiddleware);

  if (e2eTestModeEnabled()) {
    const ownerReturnFixtures = new Map<
      string,
      { requestId: number; itemId: number; userIds: number[] }
    >();
    // Reserve names before the first await, through commit and registration.
    // Scans must consult this live set after reading users, not snapshot it.
    const creatingOwnerReturnUsernames = new Set<string>();
    const ownerReturnSetupBarriers = new Map<string, {
      fixture: { requestId: number; itemId: number; userIds: number[] };
      release: () => void;
    }>();

    const deleteOwnerReturnFixtureRequests = async (
      tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
      requestIds: number[],
    ) => {
      if (requestIds.length === 0) return;
      await tx
        .delete(depositSettlementOperations)
        .where(inArray(depositSettlementOperations.requestId, requestIds));
      await tx
        .delete(requestLifecycleEvents)
        .where(inArray(requestLifecycleEvents.requestId, requestIds));
      await tx
        .delete(securityClaims)
        .where(inArray(securityClaims.requestId, requestIds));
      await tx
        .delete(extensionRequests)
        .where(inArray(extensionRequests.requestId, requestIds));
      await tx
        .delete(deliveryArrangements)
        .where(inArray(deliveryArrangements.requestId, requestIds));
      await tx
        .delete(rentalReturns)
        .where(inArray(rentalReturns.requestId, requestIds));
      await tx
        .delete(walletTransactions)
        .where(inArray(walletTransactions.requestId, requestIds));
      await tx
        .delete(rentalPayouts)
        .where(inArray(rentalPayouts.requestId, requestIds));
      await tx
        .delete(platformCommissions)
        .where(inArray(platformCommissions.transactionId, requestIds));
      await tx
        .delete(reputationActivities)
        .where(inArray(reputationActivities.requestId, requestIds));
      await tx
        .delete(userReviews)
        .where(inArray(userReviews.transactionId, requestIds));
      await tx
        .delete(swapMatches)
        .where(inArray(swapMatches.requestId, requestIds));
      await tx
        .delete(notifications)
        .where(inArray(notifications.requestId, requestIds));
      await tx
        .delete(messages)
        .where(inArray(messages.requestId, requestIds));
      await tx
        .delete(shareCoinHolds)
        .where(inArray(shareCoinHolds.requestId, requestIds));
      await tx
        .delete(itemRequests)
        .where(inArray(itemRequests.id, requestIds));
    };

    const deleteOwnerReturnFixtureUserActivity = async (
      tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
      userIds: number[],
    ) => {
      // A person who is the payer or receiver of a ShareCoin hold cannot be deleted while the hold exists.
      await tx.delete(shareCoinHolds).where(or(inArray(shareCoinHolds.payerId, userIds), inArray(shareCoinHolds.receiverId, userIds)));
      if (userIds.length === 0) return;
      await tx
        .delete(userAchievements)
        .where(inArray(userAchievements.userId, userIds));
      await tx
        .delete(shareCoinsTransactions)
        .where(inArray(shareCoinsTransactions.userId, userIds));
      await tx
        .delete(notifications)
        .where(inArray(notifications.userId, userIds));
    };

    const countOwnerReturnFixtureRecords = async (
      tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
      fixture: { requestId: number; itemId: number; userIds: number[] },
    ) => {
      const userReviewFilter = or(
        eq(userReviews.transactionId, fixture.requestId),
        inArray(userReviews.reviewerId, fixture.userIds),
        inArray(userReviews.reviewedUserId, fixture.userIds),
      );
      const notificationFilter = or(
        eq(notifications.requestId, fixture.requestId),
        inArray(notifications.userId, fixture.userIds),
      );
      const fixtureUsers = await tx
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.id, fixture.userIds));
      const fixtureRequests = await tx
        .select({ id: itemRequests.id })
        .from(itemRequests)
        .where(eq(itemRequests.id, fixture.requestId));
      const fixtureItems = await tx
        .select({ id: items.id })
        .from(items)
        .where(eq(items.id, fixture.itemId));
      const shareCoinRewards = await tx
        .select({ id: shareCoinsTransactions.id })
        .from(shareCoinsTransactions)
        .where(inArray(shareCoinsTransactions.userId, fixture.userIds));
      const reputationRewards = await tx
        .select({ id: reputationActivities.id })
        .from(reputationActivities)
        .where(or(
          eq(reputationActivities.requestId, fixture.requestId),
          inArray(reputationActivities.userId, fixture.userIds),
        ));
      const fixtureAchievements = await tx
        .select({ id: userAchievements.id })
        .from(userAchievements)
        .where(inArray(userAchievements.userId, fixture.userIds));
      const fixtureReviews = await tx
        .select({ id: userReviews.id })
        .from(userReviews)
        .where(userReviewFilter);
      const fixtureNotifications = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(notificationFilter);

      return {
        users: fixtureUsers.length,
        items: fixtureItems.length,
        requests: fixtureRequests.length,
        shareCoinRewards: shareCoinRewards.length,
        reputationRewards: reputationRewards.length,
        achievements: fixtureAchievements.length,
        reviews: fixtureReviews.length,
        notifications: fixtureNotifications.length,
      };
    };

    const cleanupOrphanedOwnerReturnFixtures = async (simulateFailure = false) => {
      const staleUsers = await db
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(
          or(
            ilike(users.username, "e2e-owner-%@example.test"),
            ilike(users.username, "e2e-borrower-%@example.test"),
          ),
        );
      const activeUserIds = new Set(
        [...ownerReturnFixtures.values()].flatMap((fixture) => fixture.userIds),
      );
      const staleUserIds = staleUsers
        .filter((user) =>
          !activeUserIds.has(user.id) &&
          !creatingOwnerReturnUsernames.has(user.username),
        )
        .map((user) => user.id);
      if (staleUserIds.length === 0 && !simulateFailure) return;

      const staleItems = staleUserIds.length > 0
        ? await db
            .select({ id: items.id })
            .from(items)
            .where(inArray(items.ownerId, staleUserIds))
        : [];
      const staleItemIds = staleItems.map((item) => item.id);
      const staleRequests = staleUserIds.length > 0
        ? await db
            .select({ id: itemRequests.id })
            .from(itemRequests)
            .where(
              or(
                inArray(itemRequests.requesterId, staleUserIds),
                ...(staleItemIds.length > 0
                  ? [inArray(itemRequests.itemId, staleItemIds)]
                  : []),
              ),
            )
        : [];
      const staleRequestIds = staleRequests.map((request) => request.id);

      await db.transaction(async (tx) => {
        await deleteOwnerReturnFixtureRequests(tx, staleRequestIds);
        await deleteOwnerReturnFixtureUserActivity(tx, staleUserIds);
        if (staleItemIds.length > 0) {
          await tx.delete(items).where(inArray(items.id, staleItemIds));
        }
        if (simulateFailure) {
          throw new Error("Simulated owner return orphan cleanup failure");
        }
        if (staleUserIds.length > 0) {
          await tx.delete(users).where(inArray(users.id, staleUserIds));
        }
      });
    };

    let ownerReturnFixtureOrphanCleanup: Promise<void> | undefined;
    const ensureOwnerReturnFixtureOrphansCleaned = (simulateFailure: boolean) => {
      // Retry on every setup: an earlier run can be interrupted after this
      // server's first cleanup. Share an in-flight scan across concurrent setups.
      if (!ownerReturnFixtureOrphanCleanup) {
        const attempt = cleanupOrphanedOwnerReturnFixtures(simulateFailure);
        ownerReturnFixtureOrphanCleanup = attempt;
        void attempt.then(
          () => {
            if (ownerReturnFixtureOrphanCleanup === attempt) {
              ownerReturnFixtureOrphanCleanup = undefined;
            }
          },
          () => {
            if (ownerReturnFixtureOrphanCleanup === attempt) {
              ownerReturnFixtureOrphanCleanup = undefined;
            }
          },
        );
      }
      return ownerReturnFixtureOrphanCleanup;
    };

    app.post("/api/e2e/owner-return-fixture", async (req, res) => {
      const fixtureId = randomBytes(8).toString("hex");
      const ownerUsername = `e2e-owner-${fixtureId}@example.test`;
      const borrowerUsername = `e2e-borrower-${fixtureId}@example.test`;
      creatingOwnerReturnUsernames.add(ownerUsername);
      creatingOwnerReturnUsernames.add(borrowerUsername);
      try {
      await ensureOwnerReturnFixtureOrphansCleaned(
        req.get("x-e2e-simulate-failure") === "owner-return-orphan-cleanup",
      );
      const password = `OwnerReturn-${fixtureId}`;
      const passwordHash = await hashPassword(password);
      const borrowerReturn = req.body?.flow === "borrower-return";
      const simulateSetupFailure =
        req.get("x-e2e-simulate-failure") === "owner-return-fixture-setup";
      let attemptedFixture:
        | { requestId: number; itemId: number; userIds: number[] }
        | undefined;

      let fixtureRecords: {
        owner: { id: number; username: string };
        borrower: { id: number; username: string };
        item: { id: number };
        request: { id: number };
      };
      try {
        fixtureRecords = await db.transaction(async (tx) => {
          const [owner, borrower] = await tx
            .insert(users)
            .values([
              {
                username: ownerUsername,
                displayName: "Olivia Owner",
                password: passwordHash,
                emailVerified: true,
                isVerified: true,
                hasCompletedLocationSetup: true,
                // Already seen the first-run tour, so it does not cover the page under test.
                onboardingTutorialCompletedAt: new Date(),
                defaultPostalCode: "V6B", defaultCity: "Vancouver", defaultLatitude: "49.278800", defaultLongitude: "-123.113900",
                shareCoins: "20",
                // Already agreed to the current Terms, so the acceptance screen does not cover the page under test.
                termsAcceptedAt: new Date(),
                termsVersion: TERMS_VERSION,
                // And already confirmed their age, or every write is refused with AGE_CONFIRMATION_REQUIRED.
                ageConfirmedAt: new Date(),
                ageRegion: "CA-BC",
              },
              {
                username: borrowerUsername,
                displayName: "Ben Borrower",
                password: passwordHash,
                emailVerified: true,
                isVerified: true,
                hasCompletedLocationSetup: true,
                // Already seen the first-run tour, so it does not cover the page under test.
                onboardingTutorialCompletedAt: new Date(),
                defaultPostalCode: "V6B", defaultCity: "Vancouver", defaultLatitude: "49.278800", defaultLongitude: "-123.113900",
                shareCoins: "20",
                // Already agreed to the current Terms, so the acceptance screen does not cover the page under test.
                termsAcceptedAt: new Date(),
                termsVersion: TERMS_VERSION,
                // And already confirmed their age, or every write is refused with AGE_CONFIRMATION_REQUIRED.
                ageConfirmedAt: new Date(),
                ageRegion: "CA-BC",
              },
            ])
            .returning({ id: users.id, username: users.username });

          const [item] = await tx
            .insert(items)
            .values({
              ownerId: owner.id,
              name: "Camping stove",
              description: "Two burner stove",
              conditionRating: 5,
              photos: [],
              isLendable: true,
              isAvailable: false,
              replacementValue: 100,
              securityDeposit: "20",
              shareCoinsReward: "1",
              shareCoinPrice: "1",
            })
            .returning({ id: items.id });

          const [request] = await tx
            .insert(itemRequests)
            .values({
              itemId: item.id,
              requesterId: borrower.id,
              requestType: "BORROW",
              status: borrowerReturn ? "IN_PROGRESS" : "RETURN_REQUESTED",
              message: "Could I borrow this?",
              startDate: new Date("2026-07-20T00:00:00.000Z"),
              endDate: new Date("2026-08-01T00:00:00.000Z"),
              deliveryMethod: "in_person",
              depositMethod: "in_app",
              depositPaymentIntentId: req.body?.depositHeld === true
                ? `simulated-e2e-return-${item.id}`
                : null,
              trustDepositAmount: "20",
              trustDepositBaseAmount: "20",
              shareCoinAmount: "1",
              depositStatus: "authorized",
              // A held deposit is a card hold, and says so, as every hold the app places does.
              depositMode: req.body?.depositHeld === true ? "authorization" : null,
              ownerConfirmedHandoff: true,
              borrowerConfirmedHandoff: true,
              borrowerConfirmedReturn: borrowerReturn ? false : true,
              returnRequestedAt: borrowerReturn ? null : new Date(),
              overdueStage: "OVERDUE",
            })
            .returning({ id: itemRequests.id });

          attemptedFixture = {
            requestId: request.id,
            itemId: item.id,
            userIds: [owner.id, borrower.id],
          };
          if (simulateSetupFailure) {
            throw new Error("Simulated owner return fixture setup failure");
          }

          return { owner, borrower, item, request };
        });
      } catch (error) {
        if (!simulateSetupFailure || !attemptedFixture) throw error;

        const remaining = await db.transaction((tx) =>
          countOwnerReturnFixtureRecords(tx, attemptedFixture!),
        );
        // `code` lets the body through the 5xx error shield (friendly-errors.ts), which otherwise replaces it.
          res.status(500).json({ code: "E2E_FIXTURE_SETUP_FAILED", fixtureId, remaining });
        return;
      }

      const { owner, borrower, item, request } = fixtureRecords;

      // Deterministically expose the committed-but-unregistered window to tests.
      const barrierId = req.get("x-e2e-setup-barrier");
      if (barrierId) {
        if (!/^[a-f0-9]{16}$/.test(barrierId) || ownerReturnSetupBarriers.has(barrierId)) {
          throw new Error("Invalid or duplicate owner return setup barrier");
        }
        try {
          await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => {
              reject(new Error("Owner return setup barrier timed out"));
            }, 15_000);
            ownerReturnSetupBarriers.set(barrierId, {
              fixture: {
                requestId: request.id,
                itemId: item.id,
                userIds: [owner.id, borrower.id],
              },
              release: () => {
                clearTimeout(timeout);
                resolve();
              },
            });
          });
        } finally {
          ownerReturnSetupBarriers.delete(barrierId);
        }
      }

      if (req.get("x-e2e-simulate-failure") !== "owner-return-fixture-orphan") {
        ownerReturnFixtures.set(fixtureId, {
          requestId: request.id,
          itemId: item.id,
          userIds: [owner.id, borrower.id],
        });
      }

      res.json({
        fixtureId,
        owner: { username: owner.username, password },
        borrower: { username: borrower.username, password },
        requestId: request.id,
        itemId: item.id,
        userIds: [owner.id, borrower.id],
      });
      } finally {
        creatingOwnerReturnUsernames.delete(ownerUsername);
        creatingOwnerReturnUsernames.delete(borrowerUsername);
      }
    });

    app.post("/api/e2e/owner-return-fixture/setup-barrier", (req, res) => {
      const barrier = ownerReturnSetupBarriers.get(req.body?.barrierId);
      if (!barrier) {
        res.sendStatus(404);
        return;
      }
      if (req.body?.action === "release") barrier.release();
      res.json(barrier.fixture);
    });

    app.post("/api/e2e/owner-return-fixture/cleanup", async (req, res) => {
      const fixture = ownerReturnFixtures.get(req.body?.fixtureId);
      if (!fixture) return res.sendStatus(204);

      const simulateCleanupFailure =
        req.get("x-e2e-simulate-failure") === "owner-return-fixture-cleanup";
      const injectedFailure = new Error("Simulated owner return fixture cleanup failure");
      let generatedBeforeFailure: Awaited<ReturnType<typeof countOwnerReturnFixtureRecords>> | undefined;
      let cleanupVerification: {
        generated: Awaited<ReturnType<typeof countOwnerReturnFixtureRecords>>;
        remaining: Awaited<ReturnType<typeof countOwnerReturnFixtureRecords>>;
      };
      try {
        cleanupVerification = await db.transaction(async (tx) => {
          const generated = await countOwnerReturnFixtureRecords(tx, fixture);
          generatedBeforeFailure = generated;
          await deleteOwnerReturnFixtureRequests(tx, [fixture.requestId]);
          await deleteOwnerReturnFixtureUserActivity(tx, fixture.userIds);
          await tx.delete(items).where(eq(items.id, fixture.itemId));
          if (simulateCleanupFailure) throw injectedFailure;
          await tx.delete(users).where(inArray(users.id, fixture.userIds));
          const remaining = await countOwnerReturnFixtureRecords(tx, fixture);
          return { generated, remaining };
        });
      } catch (error) {
        if (error !== injectedFailure) throw error;
        const remaining = await db.transaction((tx) =>
          countOwnerReturnFixtureRecords(tx, fixture),
        );
        res.status(500).json({ code: "E2E_FIXTURE_CLEANUP_FAILED", generated: generatedBeforeFailure, remaining });
        return;
      }
      ownerReturnFixtures.delete(req.body.fixtureId);
      res.json(cleanupVerification);
    });

    // Inspect by IDs captured at setup, including after an orphan's users are gone.
    // This is only mounted in E2E_TEST_MODE and never mutates fixture state.
    app.post("/api/e2e/owner-return-fixture/records", async (req, res) => {
      const { requestId, itemId, userIds } = req.body ?? {};
      if (
        !Number.isSafeInteger(requestId) || requestId <= 0 ||
        !Number.isSafeInteger(itemId) || itemId <= 0 ||
        !Array.isArray(userIds) || userIds.length !== 2 ||
        !userIds.every((id: unknown) => Number.isSafeInteger(id) && (id as number) > 0)
      ) {
        res.sendStatus(400);
        return;
      }
      res.json(await db.transaction((tx) =>
        countOwnerReturnFixtureRecords(tx, { requestId, itemId, userIds }),
      ));
    });
  }

  // Map of userId → WebSocket connection — shared by REST routes and the WS handler
  /** Sends one frame to a connected user, scrubbed the way a response to that user would be. */
  const sendFrame = (userId: number | null, frame: Record<string, unknown>) => {
    const ws = userId === null ? undefined : connectedClients.get(userId);
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(scrubEmailUsernames(frame, { id: userId, username: null })));
  };

  // Serve uploaded files
  app.use("/uploads", express.static("uploads"));

  // Security: CSRF token endpoint - call this before making mutating requests
  // This endpoint generates and sets the CSRF token cookie
  app.get("/api/csrf-token", async (req, res, next) => {
    // Never cache — every call must return a fresh signed token so retries work
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    res.set("Pragma", "no-cache");

    try {
      // A CSRF token is tied to the session ID. Persist newly-created sessions
      // (including replacements for expired sessions) so the next request is
      // validated against the same ID.
      (req.session as any).csrfInitializedAt = Date.now();
      await new Promise<void>((resolve, reject) => {
        req.session.save((error) => error ? reject(error) : resolve());
      });

      const token = setCsrfToken(req, res);
      console.log('[CSRF Token Endpoint] Token generated and set');

      res.json({
        message: "CSRF token set in cookie and ready for use",
        // Also returned in the body: native clients (e.g. React Native/Expo)
        // cannot read Set-Cookie headers or document.cookie, so they need the
        // token value directly to send back in the x-csrf-token header.
        csrfToken: token,
      });
    } catch (error) {
      next(error);
    }
  });

  // Get Stripe publishable key for frontend
  app.get("/api/stripe/publishable-key", async (req, res) => {
    try {
      const publishableKey = await getStripePublishableKey();
      res.json({ publishableKey });
    } catch (error) {
      console.error("Error fetching Stripe publishable key:", error);
      res.status(500).json({ error: "Failed to get Stripe configuration" });
    }
  });

  // Security: Apply CSRF protection to all routes except login/register/csrf-token/referrals
  // CSRF protection automatically applies to POST, PUT, DELETE, PATCH (not GET, HEAD, OPTIONS)
  app.use((req, res, next) => {
    // Skip CSRF for login, register and csrf-token, and for routes only another
    // server calls (Stripe's webhook has no cookie or token; it is authenticated by its signature).
    const skipPaths = ['/api/login', '/api/register', '/api/csrf-token', '/api/auth/google-reactivate', '/api/auth/email-exists'];
    if (skipPaths.includes(req.path) || isServerToServerPath(req.path)) {
      return next();
    }
    // Apply CSRF protection to all other routes
    csrfProtection(req, res, (error?: unknown) => {
      if (!error) return next();

      const csrfError = error as { code?: string; message?: string; status?: number };
      if (
        csrfError.status === 403 ||
        csrfError.code === "EBADCSRFTOKEN" ||
        csrfError.message?.toLowerCase().includes("csrf")
      ) {
        return res.status(403).json({
          code: "CSRF_INVALID",
          error: "Your request could not be verified. Please try again.",
        });
      }

      next(error);
    });
  });

  // Track last active timestamp for authenticated users (rate-limited to once per minute)
  const lastActiveUpdateCache = new Map<number, number>();
  app.use((req, res, next) => {
    if (req.isAuthenticated() && req.user) {
      const userId = req.user.id;
      const now = Date.now();
      const lastUpdate = lastActiveUpdateCache.get(userId) || 0;
      if (now - lastUpdate > 60_000) {
        lastActiveUpdateCache.set(userId, now);
        db.update(users).set({ lastActiveAt: new Date() }).where(eq(users.id, userId)).catch(() => {});
      }
    }
    next();
  });

  app.get("/api/verification-status", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }
    // The same rule as getVerificationForUser (verification.ts): an approved ID wins over any later row.
    return res.json(await getIdVerificationSummary(req.user.id));
  });

  app.post("/api/persona/create-inquiry", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    // A sandbox key in production simulates every check: no inquiry is created (persona-key-guard.ts).
    if (refuseIfPersonaSandboxInProduction(res, "/api/persona/create-inquiry")) return;

    try {
      const userId = req.user.id;
      // Persona collects ID images and a selfie for face matching: no inquiry, new or existing, without the member's explicit consent.
      if (!(await hasBiometricConsent(userId))) {
        return res.status(403).json({ code: BIOMETRIC_CONSENT_REQUIRED_CODE, message: BIOMETRIC_CONSENT_REQUIRED_MESSAGE });
      }
      const personaApiKey = process.env.PERSONA_API_KEY;
      const templateId = process.env.PERSONA_TEMPLATE_ID;

      if (!personaApiKey || !templateId) {
        return res.status(500).json({ error: "Persona is not configured" });
      }

      const [existingPending] = await db
        .select()
        .from(verifications)
        .where(and(
          eq(verifications.userId, userId),
          eq(verifications.status, "pending")
        ))
        .limit(1);

      if (existingPending && existingPending.personaInquiryId) {
        // Verify the existing inquiry is still in a resumable state
        const checkRes = await fetch(`https://api.withpersona.com/api/v1/inquiries/${existingPending.personaInquiryId}`, {
          headers: {
            "Authorization": `Bearer ${personaApiKey}`,
            "Persona-Version": "2023-01-05",
            "Key-Inflection": "camel",
          },
        });
        if (checkRes.ok) {
          const checkData = await checkRes.json();
          const inquiryStatus = checkData.data?.attributes?.status;
          // Only reuse if the inquiry is still in a resumable state
          if (inquiryStatus === "created" || inquiryStatus === "pending") {
            return res.json({ inquiryId: existingPending.personaInquiryId, status: "existing" });
          }
          console.log(`[Persona] Existing inquiry ${existingPending.personaInquiryId} is in state '${inquiryStatus}' — creating a new one`);
        } else {
          console.log(`[Persona] Could not verify existing inquiry ${existingPending.personaInquiryId} (${checkRes.status}) — creating a new one`);
        }
        // Fall through: create a fresh inquiry and update the DB record
      }

      const [currentUser] = await db
        .select({ username: users.username, fullName: users.fullName })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      const response = await fetch("https://api.withpersona.com/api/v1/inquiries", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${personaApiKey}`,
          "Content-Type": "application/json",
          "Persona-Version": "2023-01-05",
          "Key-Inflection": "camel",
        },
        body: JSON.stringify({
          data: {
            type: "inquiry",
            attributes: {
              "inquiry-template-id": templateId,
              "reference-id": `user_${userId}`,
              fields: {
                nameFirst: currentUser?.fullName?.split(" ")[0] || "",
                nameLast: currentUser?.fullName?.split(" ").slice(1).join(" ") || "",
              },
            },
          },
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error("Persona API error:", errorText);
        return res.status(500).json({ error: "Failed to create verification inquiry" });
      }

      const result = await response.json();
      const inquiryId = result.data?.id;

      if (!inquiryId) {
        return res.status(500).json({ error: "Invalid response from verification service" });
      }

      if (existingPending) {
        await db
          .update(verifications)
          .set({ personaInquiryId: inquiryId, personaStatus: "created" })
          .where(eq(verifications.id, existingPending.id));
      } else {
        await db
          .insert(verifications)
          .values({
            userId,
            personaInquiryId: inquiryId,
            personaStatus: "created",
            status: "pending",
          });
      }

      res.json({ inquiryId });
    } catch (error) {
      console.error("Error creating Persona inquiry:", error);
      res.status(500).json({ error: "Failed to start verification" });
    }
  });

  app.post("/api/persona/inquiry-complete", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    // Never approve from a sandbox inquiry: with a sandbox key in production nothing here runs, so nothing is approved (persona-key-guard.ts).
    if (refuseIfPersonaSandboxInProduction(res, "/api/persona/inquiry-complete")) return;

    try {
      const { inquiryId, status } = req.body;
      const userId = req.user.id;

      if (!inquiryId) {
        return res.status(400).json({ error: "Inquiry ID is required" });
      }

      const personaApiKey = process.env.PERSONA_API_KEY;
      if (!personaApiKey) {
        return res.status(500).json({ error: "Persona is not configured" });
      }

      const checkResponse = await fetch(`https://api.withpersona.com/api/v1/inquiries/${inquiryId}`, {
        headers: {
          "Authorization": `Bearer ${personaApiKey}`,
          "Persona-Version": "2023-01-05",
          "Key-Inflection": "camel",
        },
      });

      if (!checkResponse.ok) {
        return res.status(500).json({ error: "Failed to verify inquiry status" });
      }

      const inquiryData = await checkResponse.json();
      const personaStatus = inquiryData.data?.attributes?.status;
      const nameFirst = inquiryData.data?.attributes?.nameFirst || "";
      const nameLast = inquiryData.data?.attributes?.nameLast || "";
      const fullName = `${nameFirst} ${nameLast}`.trim();

      const [verification] = await db
        .select()
        .from(verifications)
        .where(and(
          eq(verifications.userId, userId),
          eq(verifications.personaInquiryId, inquiryId)
        ))
        .limit(1);

      if (!verification) {
        return res.status(404).json({ error: "Verification record not found" });
      }

      if (verification.status === "approved") {
        return res.json({
          success: true,
          status: "approved",
          message: "Identity already verified.",
        });
      }

      if (personaStatus === "approved") {
        await db
          .update(verifications)
          .set({
            status: "approved",
            personaStatus,
            fullName: fullName || verification.fullName,
            idNumber: "PERSONA_VERIFIED",
          })
          .where(eq(verifications.id, verification.id));

        // Approving the ID earns nothing by itself: the badge and the reward come when a saved card is also on file (verification-completion.ts).
        if (fullName) await db.update(users).set({ fullName }).where(eq(users.id, userId));
        const completion = await completeVerificationIfReady(userId);
        if (completion.rewarded) await checkAndAwardAchievements(userId);
        console.log(`✅ Persona verification approved for user ${userId}${completion.verified ? " (fully verified)" : " (waiting for a saved card)"}`);

        res.json({
          success: true,
          status: "approved",
          fullyVerified: completion.verified,
          message: completion.rewarded
            ? "Verified! Trust score boost and 5 ShareCoins awarded."
            : completion.verified
              ? "Identity verified."
              : "ID approved. Add a card to finish verification and earn your reward.",
        });
      } else if (personaStatus === "completed") {
        await db
          .update(verifications)
          .set({ personaStatus: "completed" })
          .where(eq(verifications.id, verification.id));

        res.json({
          success: true,
          status: "pending",
          message: "Verification is being reviewed. You'll be notified when complete.",
        });
      } else if (personaStatus === "declined" || personaStatus === "failed") {
        await db
          .update(verifications)
          .set({
            status: "rejected",
            personaStatus,
          })
          .where(eq(verifications.id, verification.id));

        await db.insert(notifications).values({
          userId,
          type: "verification_failed",
          title: "Verification Failed",
          message: "Verification unsuccessful. Check your documents and try again.",
          isRead: false,
        });

        res.json({
          success: true,
          status: "failed",
          message: "Verification could not be completed. Please try again.",
        });
      } else {
        await db
          .update(verifications)
          .set({ personaStatus })
          .where(eq(verifications.id, verification.id));

        res.json({
          success: true,
          status: "pending",
          message: "Verification is being processed.",
        });
      }
    } catch (error) {
      console.error("Error processing Persona inquiry:", error);
      res.status(500).json({ error: "Failed to process verification" });
    }
  });

  // The first three characters of a Canadian postal code, looked up in our own table (no outside geocoder, no IP lookup).
  // Returns the area's name so the member can confirm it is theirs.
  app.get("/api/geo/postal/:code", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const area = await areaFromPostalInput(req.params.code);
    if (!area) return res.status(404).json({ code: "NOT_IN_CANADA", error: NOT_IN_CANADA_MESSAGE });
    res.json({ fsa: area.fsa, name: area.name, province: area.province });
  });

  // Save the member's location: a Canadian postal area and a search radius. The area's centre point is saved with it,
  // looked up here; coordinates sent by the client are never used.
  app.post("/api/user/location", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const { postalCode, radius } = req.body ?? {};
      const area = await areaFromPostalInput(postalCode);
      if (!area) return res.status(422).json({ code: "NOT_IN_CANADA", error: NOT_IN_CANADA_MESSAGE });
      const radiusKm = normalizeRadius(radius);
      if (radiusKm === null) return res.status(400).json({ error: `Choose a radius between ${MIN_RADIUS_KM} and ${MAX_RADIUS_KM} km.` });
      const userId = req.user.id;

      await db
        .update(users)
        .set({
          defaultCity: area.name,
          defaultPostalCode: area.fsa,
          defaultLatitude: area.latitude.toString(),
          defaultLongitude: area.longitude.toString(),
          locationRadius: radiusKm,
          hasCompletedLocationSetup: true,
        })
        .where(eq(users.id, userId));

      console.log(`[Location] User ${userId} saved location: ${area.fsa}, radius: ${radiusKm}km`);

      res.json({ success: true, fsa: area.fsa, name: area.name, province: area.province, radius: radiusKm });
    } catch (error) {
      console.error("Error saving location:", error);
      res.status(500).json({ error: "Failed to save location" });
    }
  });

  // The first-run tour: finished or skipped (completed: true), or asked for again from Help & FAQ (completed: false). One flag on the
  // account, so the web and the mobile app agree.
  app.post("/api/user/onboarding-tutorial", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const completed = req.body?.completed;
    if (typeof completed !== "boolean") return res.status(400).json({ error: "completed must be true or false" });
    const completedAt = completed ? new Date() : null;
    await db.update(users).set({ onboardingTutorialCompletedAt: completedAt }).where(eq(users.id, req.user.id));
    return res.json({ success: true, onboardingTutorialCompletedAt: completedAt });
  });

  // ── Notification Preferences ─────────────────────────────────────────────
  // GET  /api/user/notification-prefs  — fetch current preferences
  // PATCH /api/user/notification-prefs — update one or more category flags
  app.get("/api/user/notification-prefs", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const [row] = await db
        .select()
        .from(userNotificationPrefs)
        .where(eq(userNotificationPrefs.userId, req.user.id))
        .limit(1);
      if (!row) {
        // Return defaults — no row means all opted in
        return res.json({
          messages: true,
          requests: true,
          payments: true,
          achievements: true,
          sharecoins: true,
          return_deadlines: true,
        });
      }
      res.json({
        messages: row.messages,
        requests: row.requests,
        payments: row.payments,
        achievements: row.achievements,
        sharecoins: row.sharecoins,
        return_deadlines: row.returnDeadlines,
      });
    } catch (err) {
      console.error("[notification-prefs] GET error:", err);
      res.status(500).json({ error: "Failed to fetch notification preferences" });
    }
  });

  app.patch("/api/user/notification-prefs", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const allowed = ["messages", "requests", "payments", "achievements", "sharecoins", "return_deadlines"] as const;
    type PrefKey = typeof allowed[number];
    const updates: Partial<Record<string, boolean>> = {};
    for (const key of allowed) {
      if (typeof req.body[key] === "boolean") {
        // Map snake_case API key to camelCase DB column
        const dbKey = key === "return_deadlines" ? "returnDeadlines" : key;
        updates[dbKey] = req.body[key];
      }
    }
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: "No valid preference fields provided" });
    }
    try {
      // Native upsert — eliminates any concurrent first-write race
      await db
        .insert(userNotificationPrefs)
        .values({
          userId: req.user.id,
          messages: true,
          requests: true,
          payments: true,
          achievements: true,
          sharecoins: true,
          returnDeadlines: true,
          ...updates,
        })
        .onConflictDoUpdate({
          target: userNotificationPrefs.userId,
          set: { ...updates, updatedAt: new Date() },
        });
      res.json({ success: true, updated: updates });
    } catch (err) {
      console.error("[notification-prefs] PATCH error:", err);
      res.status(500).json({ error: "Failed to update notification preferences" });
    }
  });

  // ── Expo Push Token ─────────────────────────────────────────────────────────
  // The mobile app calls this after login to register its Expo push token so
  // the server can send native push notifications.
  //
  // Tokens are stored in user_push_tokens (one row per device) so a user on
  // multiple devices receives all notifications.  When a device token is
  // re-assigned (user reinstalls, factory-resets, or switches accounts), the
  // row is updated so the token belongs to the current authenticated user.
  app.patch("/api/user/push-token", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const { token } = req.body;
    if (!token || typeof token !== "string") {
      return res.status(400).json({ error: "token is required" });
    }
    try {
      // Upsert on the unique token column.  If the token already exists for
      // a different user (device transferred / account switched), we reassign
      // it to the current user.  If it already belongs to this user, we just
      // touch updated_at so we know the device is still alive.
      await db
        .insert(userPushTokens)
        .values({ userId: req.user.id, token, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: userPushTokens.token,
          set: { userId: req.user.id, updatedAt: new Date() },
        });
      res.json({ success: true });
    } catch (err) {
      console.error("[push-token] error:", err);
      res.status(500).json({ error: "Failed to save push token" });
    }
  });

  // Profile photo upload endpoint. Any photo is accepted; the first one earns 1 ShareCoin.
  // Accepts both multipart/form-data (web) and JSON base64 (mobile native/web)
  app.post("/api/users/profile-photo", upload.single("profilePhoto"), async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      // Resolve file buffer + name from either multipart upload or base64 JSON body
      let fileBuffer: Buffer;
      let originalname: string;
      let mimetype: string;

      if (req.file) {
        // Standard multipart upload (web)
        fileBuffer = req.file.buffer;
        originalname = req.file.originalname;
        mimetype = req.file.mimetype;
      } else if (req.body?.imageBase64) {
        // Base64 JSON upload (mobile) — avoids multipart/FormData boundary issues in RN
        const { imageBase64, mimeType, filename } = req.body;
        if (!imageBase64 || typeof imageBase64 !== "string") {
          return res.status(400).json({ error: "Profile photo is required" });
        }
        fileBuffer = Buffer.from(imageBase64, "base64");
        originalname = filename ?? "photo.jpg";
        mimetype = mimeType ?? "image/jpeg";
      } else {
        return res.status(400).json({ error: "Profile photo is required" });
      }

      // Upload photo to object storage
      const photoUrl = await uploadToStorage(fileBuffer, originalname);
      console.log(`[Profile Photo] Uploaded: ${originalname} -> ${photoUrl}`);
      
      const userId = req.user.id;

      // The first profile photo earns 1 ShareCoin, once. The flag is flipped in the same statement that checks it, so two uploads
      // arriving together cannot both be paid. Any photo is accepted: metadata is stripped on upload (uploadToStorage), and an offensive
      // photo is dealt with through the Report user flow, not by a check at upload.
      const [firstPhoto] = await db
        .update(users)
        .set({ profilePhoto: photoUrl, hasUploadedProfilePhoto: true, shareCoins: sql`share_coins + 1` })
        .where(and(eq(users.id, userId), or(eq(users.hasUploadedProfilePhoto, false), isNull(users.hasUploadedProfilePhoto))))
        .returning({ id: users.id });

      const hasAlreadyEarnedBonus = !firstPhoto;
      let shareCoinsAwarded = 0;

      if (firstPhoto) {
        shareCoinsAwarded = 1;
        await db.insert(shareCoinsTransactions).values({
          userId,
          amount: "1",
          description: "Profile Photo Upload Bonus",
          transactionType: "EARNED",
        });
        console.log(`✅ Awarded 1 ShareCoin to user ${userId} for uploading profile photo`);

        await db.insert(notifications).values({
          userId,
          type: "sharecoin_earned",
          title: "+1 ShareCoin Earned",
          message: "You earned 1 ShareCoin for adding a profile photo.",
          isRead: false,
        });
      } else {
        await db.update(users).set({ profilePhoto: photoUrl }).where(eq(users.id, userId));
      }

      // Determine response message
      let message: string;
      if (hasAlreadyEarnedBonus) {
        message = "Profile photo updated!";
      } else {
        message = "Profile photo uploaded! You earned 1 ShareCoin.";
      }

      res.json({
        success: true,
        profilePhoto: photoUrl,
        shareCoinsAwarded,
        hasAlreadyEarnedBonus,
        message,
      });

    } catch (error) {
      console.error("Error uploading profile photo:", error);
      res.status(500).json({ error: "Failed to upload profile photo" });
    }
  });

  // ShareScan endpoints
  app.get("/api/smartscan/usage", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      // Check if we need to reset monthly usage
      const now = new Date();
      const resetDate = user.smartScansResetDate ? new Date(user.smartScansResetDate) : new Date();
      
      // Reset on the 1st of each month
      if (resetDate.getMonth() !== now.getMonth() || resetDate.getFullYear() !== now.getFullYear()) {
        await db
          .update(users)
          .set({
            smartScansUsed: 0,
            smartScansResetDate: now,
          })
          .where(eq(users.id, req.user.id));

        return res.json({
          scansUsed: 0,
          scansRemaining: user.isPremium ? "unlimited" : 3,
          isPremium: user.isPremium,
          resetDate: now.toISOString(),
        });
      }

      const scansUsed = user.smartScansUsed || 0;
      const scansRemaining = user.isPremium ? "unlimited" : Math.max(0, 3 - scansUsed);

      res.json({
        scansUsed,
        scansRemaining,
        isPremium: user.isPremium,
        resetDate: resetDate.toISOString(),
      });
    } catch (error) {
      console.error("Error fetching ShareScan usage:", error);
      res.status(500).json({ error: "Failed to fetch usage data" });
    }
  });

  app.post("/api/smartscan/analyze", requireAiConsent("ai_listings"), upload.array("photos", 10), async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    let photoUrls: string[] = [];
    try {
      // Get user data
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      // Check usage limits (unless premium)
      if (!user.isPremium) {
        const now = new Date();
        const resetDate = user.smartScansResetDate ? new Date(user.smartScansResetDate) : new Date();
        
        let scansUsed = user.smartScansUsed || 0;

        // Reset if needed
        if (resetDate.getMonth() !== now.getMonth() || resetDate.getFullYear() !== now.getFullYear()) {
          scansUsed = 0;
          await db
            .update(users)
            .set({
              smartScansUsed: 0,
              smartScansResetDate: now,
            })
            .where(eq(users.id, req.user.id));
        }

        if (scansUsed >= 3) {
          return res.status(403).json({ 
            error: "ShareScan limit reached",
            message: "ShareScan limit reached. Upgrade to Premium for unlimited scans.",
          });
        }
      }

      // Validate images
      if (!req.files || !Array.isArray(req.files) || req.files.length === 0) {
        return res.status(400).json({ error: "At least one image is required" });
      }

      const files = req.files as Express.Multer.File[];
      // Uploads are held in memory (no file.path): store them (metadata removed on the way in) and return their URLs.
      try {
        photoUrls = await Promise.all(files.map((f) => uploadToStorage(f.buffer, f.originalname)));
      } catch (storeError) {
        if (storeError instanceof UnsupportedImageError) {
          return res.status(400).json({ error: "The photos could not be read. Use JPEG, PNG, WebP or GIF images." });
        }
        console.error("ShareScan: could not store photos:", storeError);
        return res.status(500).json({ error: "Failed to save photos" });
      }

      // Initialize OpenAI client with Replit AI Integrations
      const openai = new OpenAI({
        apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
        baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
      });

      // Prepare images for OpenAI Vision API
      // Uploads are held in memory (multer.memoryStorage), and go to OpenAI without their metadata (EXIF, GPS location).
      const imageContents = files
        .map((file) => bufferToCleanDataUrl(file.buffer))
        .filter((url): url is string => !!url)
        .map((url) => ({ type: "image_url" as const, image_url: { url } }));
      if (imageContents.length === 0) return res.status(400).json({ error: "The photos could not be read. Use JPEG, PNG, WebP or GIF images." });

      // Call GPT-4 Vision API
      const completion = await openai.chat.completions.create({
        model: AI_MODELS.photos,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `You are an expert at identifying and analyzing items from photos for a peer-to-peer sharing marketplace. Pay special attention to LUXURY BRANDS (Chanel, Louis Vuitton, Hermès, Gucci, Prada, Rolex, Cartier, Dior, Balenciaga, etc.) - these items often have market values in the thousands or tens of thousands of dollars.

STRICT NAME RULE — READ THIS FIRST:
The "name" field must be 2–4 words maximum. It is a plain noun phrase identifying what the object IS. Strip ALL adjectives, adverbs, descriptors, and qualifiers.
BAD: "Modern baby stroller with adjustable canopy" → GOOD: "baby stroller"
BAD: "Elegant floral table centerpiece arrangement" → GOOD: "floral centerpiece"
BAD: "Elegant place cards with cursive names" → GOOD: "place cards"
BAD: "High-performance cordless drill set" → GOOD: "cordless drill"
BAD: "Beautiful vintage wooden coffee table" → GOOD: "coffee table"
Rule: noun only, no adjectives, max 4 words, lowercase.

Analyze these images and extract the following information in JSON format:

{
  "name": "2–4 word noun phrase ONLY. No adjectives. See STRICT NAME RULE above.",
  "description": "Detailed description including notable features, condition details, and any visible wear or damage (100-300 chars)",
  "category": "One of: Electronics, Tools, Sports, Home & Garden, Books & Media, Clothing, Toys & Games, Kitchen, Outdoor, Other",
  "brand": "Brand name if visible, otherwise 'Unknown'",
  "isLuxuryBrand": "Boolean - true if this is a recognized luxury/designer brand",
  "condition": "One of exactly: New / Like New, Good, Fair, Well Loved. New / Like New only if it looks unused or like new; Good for clean and lightly used; Fair for visible wear; Well Loved for heavy wear or damage.",
  ${user.isPremium ? '"estimatedValue": "Estimated CURRENT MARKET value in USD. For luxury items, research typical resale values (e.g., authentic Chanel bags: $3,000-$15,000+, Hermès Birkin: $10,000-$100,000+). Just the number, e.g., \'8500.00\'",' : ''}
  "suggestedValueRange": "One of: Under $50, $50–$150, $150–$300, $300–$1,000, $1,000–$5,000, $5,000+",
  "confidence": "Float 0-1 indicating how confident you are in this analysis"
}

IMPORTANT: For luxury designer items, do NOT undervalue. A genuine Chanel purse is worth $3,000-$15,000+. Look for authenticity markers like logo quality, stitching, hardware, serial numbers. Be specific and honest about condition.`,
              },
              ...imageContents,
            ],
          },
        ],
        max_completion_tokens: 4000,
      });

      // Parse AI response
      const aiResponse = completion.choices[0]?.message?.content;
      if (!aiResponse) {
        throw new Error("No response from AI");
      }

      // Extract JSON from response (handle markdown code blocks)
      let analysisData;
      try {
        const jsonMatch = aiResponse.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
          throw new Error("No JSON found in response");
        }
        analysisData = JSON.parse(jsonMatch[0]);
      } catch (parseError) {
        console.error("Failed to parse AI response:", aiResponse);
        throw new Error("Invalid AI response format");
      }

      // Update usage tracking
      if (!user.isPremium) {
        await db
          .update(users)
          .set({
            smartScansUsed: sql`${users.smartScansUsed} + 1`,
          })
          .where(eq(users.id, req.user.id));
      }

      // Strip adjectives / prepositional phrases from AI-generated name
      const rawName: string = (analysisData.name || "").trim();
      const cleanedName = rawName
        .replace(/\s+(with|for|of|and|featuring|including)\s+.*/i, "") // drop "with X", "for Y" etc.
        .split(/\s+/)
        .slice(0, 4)
        .join(" ")
        .toLowerCase() || "item";

      res.json({
        success: true,
        analysis: {
          name: cleanedName || "Unidentified Item",
          description: analysisData.description || "AI analysis completed.",
          category: analysisData.category || "Other",
          brand: analysisData.brand || "Unknown",
          isLuxuryBrand: analysisData.isLuxuryBrand === true,
          condition: normalizeListingCondition(analysisData.condition) ?? "Good",
          estimatedValue: user.isPremium && analysisData.estimatedValue ? analysisData.estimatedValue : null,
          suggestedValueRange: analysisData.suggestedValueRange || null,
          confidence: parseFloat(analysisData.confidence) || 0.5,
        },
        photos: photoUrls,
        scansRemaining: user.isPremium ? "unlimited" : (2 - (user.smartScansUsed || 0)),
      });
    } catch (error) {
      noteAiFailure("photos", AI_MODELS.photos, error);
      console.error("Error analyzing images:", error);
      
      // Fallback to basic response if AI fails (don't charge the user)
      res.json({
        success: true,
        analysis: {
          name: "Item",
          description: "AI analysis temporarily unavailable. Please fill in details manually.",
          category: "Other",
          brand: "Unknown",
          condition: "Good",
          estimatedValue: null,
          confidence: 0.1,
        },
        photos: photoUrls,
      });
    }
  });

  // AI-powered listing autofill from uploaded photos
  app.post("/api/listings/ai-generate", csrfProtection, requireAiConsent("ai_listings"), async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);

    const { imageDataUrls } = req.body;
    if (!imageDataUrls || !Array.isArray(imageDataUrls) || imageDataUrls.length === 0) {
      return res.status(400).json({ error: "At least one image is required" });
    }

    try {
      const openai = new OpenAI({
        apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
        baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
      });

      // Only photos with their metadata (EXIF, GPS location) removed leave the server.
      const imageContents = (imageDataUrls as unknown[])
        .slice(0, 3)
        .map((url) => (typeof url === "string" ? stripDataUrl(url) : null))
        .filter((url): url is string => !!url)
        .map((url) => ({ type: "image_url" as const, image_url: { url } }));
      if (imageContents.length === 0) {
        console.warn("[ai-generate] no readable photo:", (imageDataUrls as unknown[]).map((u) => (typeof u === "string"
          ? { head: u.slice(0, 40), length: u.length, type: (() => { try { return sniffImageType(Buffer.from(u.slice(u.indexOf(",") + 1), "base64")); } catch { return "err"; } })() }
          : typeof u)));
        return res.status(400).json({ error: "The photos could not be read. Use JPEG, PNG, WebP or GIF images." });
      }

      const completion = await openai.chat.completions.create({
        model: AI_MODELS.photos,
        messages: [{
          role: "user",
          content: [
            {
              type: "text",
              text: `You are helping list an item on a peer-to-peer sharing marketplace. Analyze the uploaded photos and return ONLY a JSON object.

STRICT TITLE RULE — FOLLOW EXACTLY:
"title" must be 2–4 words. It is the plain noun phrase for what the object IS. No adjectives, no descriptors, no marketing words.
If you recognize the specific product model name (e.g. UPPAbaby Cruz, Bugaboo Cameleon, iPhone 15, MacBook Pro), include the model name in the title INSTEAD of a generic adjective.
BAD: "Modern baby stroller with adjustable canopy" → GOOD: "Cruz stroller"
BAD: "Elegant floral table centerpiece arrangement" → GOOD: "floral centerpiece"
BAD: "High-performance cordless drill set" → GOOD: "cordless drill"
BAD: "Beautiful vintage wooden coffee table" → GOOD: "coffee table"
Rule: 2–4 words max, no generic adjectives (modern/elegant/high-performance etc.), lowercase.

{
  "title": "2–4 word noun phrase. Include model name if recognized (e.g. 'Cruz stroller', 'Vista stroller', 'iPhone 15 Pro'). See STRICT TITLE RULE above.",
  "description": "Honest practical description highlighting key features and any visible wear, 50-200 characters",
  "condition": "One of exactly: New / Like New, Good, Fair, Well Loved — assess visible wear, fading, pilling, or damage. If item looks clean and lightly used choose Good. If clearly worn or faded choose Fair. Never return empty.",
  "category": "One of exactly: Baby & Kids, Clothing & Accessories, Electronics, Hobbies & Collectibles, Home & Kitchen, Tools & Equipment",
  "brand": "Manufacturer brand name if visible or recognizable from the item's design (e.g. UPPAbaby, Bugaboo, Britax, Graco, Apple, Samsung, Sony, IKEA, Dyson). Empty string if unknown.",
  "model": "Specific product model name if recognizable (e.g. Cruz, Vista, Ridge, Minu for UPPAbaby; Cameleon, Fox for Bugaboo; iPhone 15 Pro, MacBook Air for Apple). Empty string if unknown.",
  "originalPrice": "Your best-estimate original retail price as a plain number string e.g. '799.99'. Use typical retail prices for the item type and brand — UPPAbaby Cruz ~$800, generic baby stroller ~$100-300. Never return empty string, always give your best guess."
}

Be accurate and practical. Always populate every field — never leave condition or originalPrice blank. Return ONLY the JSON, no other text.`,
            },
            ...imageContents,
          ],
        }],
        max_completion_tokens: 4800,
      });

      const aiResponse = completion.choices[0]?.message?.content;
      if (!aiResponse) throw new Error("No response from AI");

      const jsonMatch = aiResponse.match(/\{[\s\S]*\}/);
      if (!jsonMatch) throw new Error("No JSON in response");

      const data = JSON.parse(jsonMatch[0]);

      const rawTitle: string = (data.title || "").trim();
      console.log('[ai-generate] raw AI title:', rawTitle);
      const cleanedTitle = rawTitle
        .replace(/\s+(with|for|of|and|featuring|including)\s+.*/i, "")
        .split(/\s+/)
        .slice(0, 4)
        .join(" ")
        .toLowerCase() || "";
      console.log('[ai-generate] cleaned title:', cleanedTitle);

      const catalogMatch = matchCatalog(data.brand || "", data.model || "");
      console.log('[ai-generate] catalog match:', catalogMatch);

      res.json({
        title: cleanedTitle || data.title || "",
        description: data.description || "",
        condition: data.condition || "",
        category: data.category || "",
        brand: data.brand || "",
        model: data.model || "",
        originalPrice: data.originalPrice || "",
        catalogMatch: catalogMatch && !catalogMatch.brandOnly && catalogMatch.confidence >= 0.65
          ? catalogMatch
          : null,
      });
    } catch (error) {
      noteAiFailure("photos", AI_MODELS.photos, error);
      console.error("AI generate listing error:", error);
      res.status(500).json({ error: "Failed to generate listing details" });
    }
  });

  // Import listing from marketplace screenshot using GPT-4 Vision
  app.post('/api/import-from-screenshot', requireAiConsent("screenshot_import"), upload.array('screenshots', 5), async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }
    try {
      const files = req.files as Express.Multer.File[];
      if (!files || files.length === 0) {
        return res.status(400).json({ error: 'At least one screenshot is required' });
      }

      const openai = new OpenAI({
        apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
        baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
      });

      // Screenshots can carry metadata too: send them without it.
      const imageContent = files
        .map((file) => bufferToCleanDataUrl(file.buffer))
        .filter((url): url is string => !!url)
        .map((url) => ({
          type: 'image_url' as const,
          image_url: { url, detail: 'high' as const },
        }));
      if (imageContent.length === 0) return res.status(400).json({ error: 'The screenshots could not be read. Use JPEG, PNG, WebP or GIF images.' });

      const completion = await openai.chat.completions.create({
        model: AI_MODELS.photos,
        messages: [
          {
            role: 'user',
            content: [
              ...imageContent,
              {
                type: 'text',
                text: `Analyze ${files.length > 1 ? 'these marketplace listing screenshots' : 'this marketplace listing screenshot'} and extract every visible detail. Return ONLY valid JSON with EXACTLY these fields:

STRICT NAME RULE — READ THIS FIRST:
The "name" field must be 2–4 words maximum. Plain noun phrase only — what the object IS. No adjectives, no descriptors, no qualifiers.
BAD: "Modern baby stroller with adjustable canopy" → GOOD: "baby stroller"
BAD: "Elegant floral table centerpiece arrangement" → GOOD: "floral centerpiece"
BAD: "High-performance cordless drill set" → GOOD: "cordless drill"
BAD: "Beautiful vintage wooden coffee table" → GOOD: "coffee table"
Rule: noun only, no adjectives, max 4 words, lowercase.

{
  "name": "2–4 word noun phrase ONLY. No adjectives. See STRICT NAME RULE above.",
  "description": "full description from the listing, cleaned up",
  "price": <number or null>,
  "condition": "New / Like New" or "Good" or "Fair" or "Well Loved",
  "brand": "brand name or empty string",
  "itemType": "one of: Electronics, Furniture, Clothing, Sporting Goods, Tools, Books & Media, Toys & Games, Kitchen & Dining, Baby & Kids, Musical Instruments, Art & Collectibles, Automotive, Outdoor & Garden, Health & Beauty, Other",
  "visibleDamage": "describe any visible damage or wear, or empty string if none",
  "modelVersion": "model number, version, year, size or empty string",
  "isLuxury": <true or false>,
  "originalValue": "Under $50" or "$50–$199" or "$200–$499" or "$500+",
  "suggestedTier": <1, 2, 3, or 4>,
  "photoScores": [<0.0-1.0 per image>]
}

Condition mapping: new/like new/mint → "New / Like New"; good/great/excellent → "Good"; fair/used/okay → "Fair"; worn/damaged/poor → "Well Loved". Never give a number for the condition.
IMPORTANT — originalValue is the item's ORIGINAL RETAIL PRICE when bought new (not the current asking/listing price). Estimate based on item type, brand, and model. Examples: basic clothing/shoes → "$50–$199"; branded electronics/appliances → "$200–$499" or "$500+"; luxury goods → "$500–$2,000". Do NOT use the marketplace listing price to determine originalValue.
Tier: under $50 → tier 1; $50-$199 → tier 2; $200-$499 → tier 3; $500+ → tier 4. Tier is based on originalValue only.
Luxury: true if brand is designer/premium (e.g. Gucci, LV, Apple, Sony, Dyson, Rolex, etc).
photoScores: for each image in order, rate 0.0-1.0 how clearly it shows the main product item (not marketplace UI, not profile photos, not nav/icons). Score 0.8+ for a clear product photo taking up most of the image, 0.5-0.7 for product visible but small or partially obscured, below 0.5 for UI-only/text-only/no product visible.
Return only the JSON object, no other text.`
              }
            ]
          }
        ],
        max_completion_tokens: 9600,
      });

      const raw = completion.choices[0]?.message?.content || '';
      console.log('[Screenshot Import] Raw AI response:', raw.substring(0, 500));

      // Robust JSON extraction: try direct parse, strip code fences, then regex
      let extracted: any = null;
      const candidates = [
        raw.trim(),
        raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim(),
      ];
      for (const candidate of candidates) {
        try {
          extracted = JSON.parse(candidate);
          break;
        } catch {}
      }
      if (!extracted) {
        // Last resort: find first {...} block
        const start = raw.indexOf('{');
        const end = raw.lastIndexOf('}');
        if (start !== -1 && end > start) {
          try {
            extracted = JSON.parse(raw.substring(start, end + 1));
          } catch {}
        }
      }
      if (!extracted) {
        console.error('[Screenshot Import] Could not parse response:', raw);
        return res.status(500).json({ error: 'Could not parse AI response' });
      }

      const validConditions = ['New / Like New', 'Good', 'Fair', 'Well Loved'];
      const validTiers = [1, 2, 3, 4];
      const validValues = ['Under $50', '$50–$199', '$200–$499', '$500+'];

      const rawScores = Array.isArray(extracted.photoScores) ? extracted.photoScores : [];
      const photoScores = files.map((_, i) =>
        Math.min(1, Math.max(0, parseFloat(String(rawScores[i] ?? 0.5)) || 0.5))
      );

      const rawExtractedName: string = (extracted.name || "").trim();
      console.log('[import-from-screenshot] raw AI name:', rawExtractedName);
      const cleanedExtractedName = rawExtractedName
        .replace(/\s+(with|for|of|and|featuring|including)\s+.*/i, "")
        .split(/\s+/)
        .slice(0, 4)
        .join(" ")
        .toLowerCase() || "imported item";
      console.log('[import-from-screenshot] cleaned name:', cleanedExtractedName);

      return res.json({
        name: cleanedExtractedName || 'imported item',
        description: extracted.description || '',
        price: extracted.price ? parseFloat(String(extracted.price)) : null,
        condition: validConditions.includes(extracted.condition) ? extracted.condition : 'Good',
        brand: extracted.brand || '',
        itemType: extracted.itemType || '',
        visibleDamage: extracted.visibleDamage || '',
        modelVersion: extracted.modelVersion || '',
        isLuxury: !!extracted.isLuxury,
        originalValue: validValues.includes(extracted.originalValue) ? extracted.originalValue : '$50–$199',
        suggestedTier: validTiers.includes(parseInt(String(extracted.suggestedTier))) ? parseInt(String(extracted.suggestedTier)) : 2,
        photoScores,
      });
    } catch (error) {
      const err = error as any;
      noteAiFailure("photos", AI_MODELS.photos, error);
      console.error('Screenshot import error:', err);
      return res.status(500).json({ error: 'Failed to analyze screenshot' });
    }
  });

  // AI-powered item category detection
  app.post("/api/detect-category", csrfProtection, requireAiConsent("category_suggestion"), async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const { itemName } = req.body;
      
      if (!itemName || typeof itemName !== 'string' || itemName.length < 3) {
        return res.status(400).json({ error: "Valid item name is required" });
      }

      const ITEM_CATEGORIES = [
        "Baby & Kids",
        "Clothing & Accessories", 
        "Electronics",
        "Hobbies & Collectibles",
        "Home & Kitchen",
        "Tools & Equipment",
      ];

      // Use OpenAI to categorize the item (with Replit AI Integrations)
      const openai = new OpenAI({
        apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
        baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
      });

      const response = await openai.chat.completions.create({
        model: AI_MODELS.categoryFromName,
        messages: [
          {
            role: "system",
            content: `You are a categorization assistant. Given an item name, determine which category it belongs to.
            
Available categories:
- Baby & Kids (strollers, cribs, toys, baby clothes, car seats, playpens, etc.)
- Clothing & Accessories (adult clothing, shoes, bags, jewelry, hats, scarves, hair accessories, hair clips, sunglasses, watches, belts, etc.)
- Electronics (phones, laptops, cameras, TVs, speakers, headphones, gaming, etc.)
- Hobbies & Collectibles (board games, musical instruments, sports cards, vinyl records, art supplies, craft kits, puzzles, figurines, etc.)
- Home & Kitchen (furniture, appliances, cookware, decor, bedding, storage, etc.)
- Tools & Equipment (power tools, hand tools, gardening, ladders, outdoor equipment, etc.)

Respond with ONLY the category name, nothing else.`
          },
          {
            role: "user",
            content: `Categorize this item: "${itemName}"`
          }
        ],
        // The newer models take no temperature or max_tokens; "none" reasoning keeps this one-word answer quick and cheap.
        max_completion_tokens: 40,
        reasoning_effort: "none",
      });

      const detectedCategory = response.choices[0]?.message?.content?.trim() || "";
      
      // Validate the detected category is in our list
      const validCategory = ITEM_CATEGORIES.find(cat => 
        cat.toLowerCase() === detectedCategory.toLowerCase()
      );

      res.json({ 
        category: validCategory || null,
        confidence: validCategory ? 0.9 : 0.3
      });
    } catch (error: any) {
      noteAiFailure("categoryFromName", AI_MODELS.categoryFromName, error);
      console.error("Error detecting category:", error);
      res.json({ category: null, confidence: 0 });
    }
  });

  // The numbers the web and mobile apps show before the server is asked to charge anything: the deposit bands, rental rates, discounts,
  // trust-level discounts and ShareCoin tiers. The apps keep no copy of these tables.
  app.get("/api/pricing-bands", (_req, res) => {
    res.json({
      ...pricingBandsPayload(),
      trustDepositLevels: [500, 300, 150, 50, 0].map((minScore) => ({ minScore, name: trustLevelForScore(minScore), discountPercent: trustDepositDiscountPercent(minScore) })),
      shareCoins: { ...shareCoinTiersPayload(), byTier: shareCoinsByTierPayload() },
      borrowRentCap: valuationConfig().borrowRentCap,
    });
  });

  // The listing's details as the valuation takes them (the preview sends JSON, the listing form sends multipart text).
  const listingValuationInput = (body: any, photos: string[] = []): ValuationInput => ({
    name: String(body.name ?? ""),
    brand: body.brand || null,
    model: body.model || null,
    edition: body.edition || null,
    material: body.material || null,
    condition: String(body.condition ?? "Good"),
    category: body.category || null,
    itemType: body.itemType || null,
    description: body.description || "",
    originalValue: body.originalValue ? String(body.originalValue) : null,
    country: body.country || null,
    photos,
  });

  // What the AI value drives, for the owner's screen: the maximum charge, and the borrow deposit and rental prefills that follow from it.
  const borrowRentFigures = (value: number, category: string | null | undefined) => ({
    maxCharge: value,
    borrowDepositBase: borrowDepositBase(value),
    rentalDeposit: defaultRentalDeposit(value),
    rentalWeeklyRate: defaultWeeklyRate(value, category),
  });

  const aiConsentRefusal = (res: any) => {
    const definition = AI_FEATURES.find((feature) => feature.key === VALUATION_CONSENT_FEATURE)!;
    return res.status(403).json({ code: AI_CONSENT_REQUIRED_CODE, feature: definition.key, message: aiConsentRequiredMessage(definition) });
  };

  // The item's replacement value (its maximum charge) for a listing that includes borrow or rent. The listing form asks once at its
  // review step, and again by itself (never per keystroke) while the value is the fallback and the owner finishes editing brand, model,
  // details or photos. It returns a signed snapshot (valuationToken) that POST /api/items takes back, so the value can only be one the
  // server worked out. The owner cannot change it. Swap and gift listings never come here.
  app.post("/api/valuation/preview", csrfProtection, requireAiConsent(VALUATION_CONSENT_FEATURE), async (req: any, res) => {
    try {
      const body = req.body ?? {};
      if (!body.name || !body.condition) return res.status(400).json({ error: "Missing required fields: name, condition" });
      if (!isOriginalValueRange(body.originalValue)) {
        return res.status(400).json({ error: `Choose an original price range: ${ORIGINAL_VALUE_RANGES.join(", ")}.`, code: "INVALID_ORIGINAL_VALUE" });
      }
      const wantsBorrow = body.isLendable === true || body.isLendable === "true";
      const wantsRent = body.isRentable === true || body.isRentable === "true";
      if (!wantsBorrow && !wantsRent) {
        return res.status(400).json({ error: "A value estimate is only made for items that can be borrowed or rented.", code: "VALUATION_NOT_NEEDED" });
      }
      if (!borrowRentAvailableIn(body.country)) return res.status(400).json({ code: CANADA_ONLY_CODE, error: CANADA_ONLY_MESSAGE });
      const photos: string[] = Array.isArray(body.photos)
        ? body.photos.slice(0, 3).filter((p: unknown): p is string => typeof p === "string" && (p.startsWith("data:image/") || p.startsWith("/uploads/") || p.startsWith("/storage/") || p.startsWith("http")))
        : [];
      const input = listingValuationInput(body, photos);
      const config = valuationConfig();
      const valued = await valueForListing(req.user.id, input, { previousToken: body.valuationToken, config });
      const { outcome } = valued;
      const blocked = exceedsBorrowRentCap(outcome.value, config);
      return res.json({
        valuationToken: valued.token,
        currency: outcome.currency,
        valuationSource: outcome.valuationSource,
        // The replacement value is the maximum charge if the item is not returned.
        replacementValue: outcome.value,
        ...borrowRentFigures(outcome.value, input.category || input.itemType),
        borrowRentCap: config.borrowRentCap,
        borrowRentBlocked: blocked,
        borrowRentMessage: blocked ? BORROW_RENT_CAP_MESSAGE : null,
        reestimatesRemaining: outcome.valuationSource === "fallback" ? Math.max(0, config.maxAutoReestimates - outcome.reestimates) : 0,
        reestimateLimitReached: valued.reestimateLimitReached,
      });
    } catch (error: any) {
      if (error instanceof ValuationUnavailableError) {
        return res.status(503).json({ code: "VALUATION_UNAVAILABLE", error: "We can't estimate the value right now. You can still list this item for swap or gift, and we'll let you know when borrowing and renting can be turned on." });
      }
      if (error instanceof ValuationBudgetError) return res.status(429).json({ code: "VALUATION_RATE_LIMITED", error: error.message });
      console.error("Valuation preview error:", error);
      return res.status(500).json({ error: "Failed to calculate valuation" });
    }
  });

  // Item endpoints
  app.post("/api/items", upload.array("photos"), requireEmailVerified, async (req: any, res) => {
    try {
      // Log the received data for debugging
      console.log("Received request body:", req.body);

      // Validate required fields
      if (!req.body.name || req.body.name.trim() === "") {
        return res.status(400).json({ error: "Item name is required" });
      }

      if (!req.body.description || req.body.description.trim() === "") {
        return res.status(400).json({ error: "Item description is required" });
      }

      if (rejectDisallowedText(res, { name: req.body.name, description: req.body.description, brand: req.body.brand, swapDesiredItem: req.body.swapDesiredItem })) return;

      // Handle photos from ShareScan or manual upload
      let photoUrls: string[] = [];
      const wasSmartScanned = req.body.wasSmartScanned === "true";
      
      if (wasSmartScanned && req.body.smartScanPhotos) {
        // Use ShareScan photos (already uploaded to object storage)
        photoUrls = JSON.parse(req.body.smartScanPhotos);
      } else if (req.body.existingPhotos) {
        // Re-use existing photo URLs (e.g. swap-prefill from received item)
        photoUrls = JSON.parse(req.body.existingPhotos);
      } else {
        // Upload photos to object storage for persistence
        const files = req.files as Express.Multer.File[];
        if (files && files.length > 0) {
          for (const file of files) {
            try {
              const storageUrl = await uploadToStorage(file.buffer, file.originalname);
              photoUrls.push(storageUrl);
              console.log(`[Item Upload] Photo uploaded: ${file.originalname} -> ${storageUrl}`);
            } catch (error) {
              console.error(`[Item Upload] Failed to upload ${file.originalname}:`, error);
            }
          }
        }
      }

      // The listing sits at its postal area's centre (or the owner's saved area); coordinates the client sends are ignored.
      const location = await resolveItemLocation(req.body.postalCode, req.user.id);
      if (!location) return res.status(422).json({ code: "NOT_IN_CANADA", error: NOT_IN_CANADA_MESSAGE });
      const { latitude, longitude } = location;

      // Parse boolean flags
      const isLendable = req.body.isLendable === "true";
      const isSwappable = req.body.isSwappable === "true";
      const isRentable = req.body.isRentable === "true";
      const isGift = req.body.isGift === "true";
      // A rental deposit the owner typed below the minimum (including $0) is refused before anything is saved. A blank gets the suggested amount.
      const depositTooLow = rentalDepositSaveRejection(req.body.rentalSecurityDeposit ?? req.body.securityDeposit, isRentable);
      if (depositTooLow) return res.status(400).json({ error: depositTooLow, message: depositTooLow, code: RENTAL_DEPOSIT_TOO_LOW_CODE });

    // Two separate things, which never affect each other:
    //  1. The ShareCoin tier and value come only from the owner's original price range and the item's condition. No AI.
    //  2. The replacement value (the maximum charge, and what sets the borrow and rental deposits) exists only when the listing includes
    //     borrow or rent. It is the one the owner saw at the review step (the signed valuationToken); the app's own number is never
    //     trusted and the owner cannot change it. A swap or gift listing never calls the AI and has no dollar value at all.
    if (!isOriginalValueRange(req.body.originalValue)) {
      return res.status(400).json({ code: "INVALID_ORIGINAL_VALUE", error: `Choose an original price range: ${ORIGINAL_VALUE_RANGES.join(", ")}.` });
    }
    const tier = shareCoinTierForRange(req.body.originalValue, req.body.condition)!;
    const shareCoinsReward = shareCoinsForTier(tier);

    const valuationSettings = valuationConfig();
    const valuationInput = listingValuationInput(req.body);
    const wantsBorrowRent = isLendable || isRentable;
    // What goes on the item: nothing for swap and gift; the valued columns for borrow/rent with a token; a pending record (borrow and rent
    // off until the AI has valued it) for borrow/rent without one.
    let valuedColumns: Record<string, unknown> = {};
    let valuedItem: { value: number; currency: string; valuationSource: string } | null = null;
    let borrowRentPending = false;
    let liveLendable = isLendable;
    let liveRentable = isRentable;
    const hasValuationDetails = { model: valuationInput.model, edition: valuationInput.edition, material: valuationInput.material };
    if (wantsBorrowRent) {
      if (!borrowRentAvailableIn(req.body.country)) return res.status(400).json({ code: CANADA_ONLY_CODE, message: CANADA_ONLY_MESSAGE, error: CANADA_ONLY_MESSAGE });
      if (!(await hasAiConsent(req.user.id, VALUATION_CONSENT_FEATURE))) return aiConsentRefusal(res);
      if (req.body.valuationToken) {
        const checked = verifyValuationSnapshot(req.body.valuationToken, req.user.id, valuationInput);
        if (!checked.ok) {
          return res.status(409).json({
            code: "VALUATION_STALE",
            message: "The item's details changed since its value was estimated. Please refresh the estimate and try again.",
            error: "The item's details changed since its value was estimated. Please refresh the estimate and try again.",
          });
        }
        const outcome = checked.snapshot.outcome;
        if (exceedsBorrowRentCap(outcome.value, valuationSettings)) {
          return res.status(400).json({ code: "OVER_BORROW_RENT_CAP", message: BORROW_RENT_CAP_MESSAGE, error: BORROW_RENT_CAP_MESSAGE });
        }
        valuedColumns = valuationColumns(outcome, hasValuationDetails);
        valuedItem = { value: outcome.value, currency: outcome.currency, valuationSource: outcome.valuationSource };
      } else {
        // No value to show for it: the AI was not reached at the review step. Save it, keep borrow and rent off, value it when the AI is back.
        valuedColumns = pendingValuationColumns({ isLendable, isRentable }, hasValuationDetails);
        liveLendable = false;
        liveRentable = false;
        borrowRentPending = true;
      }
    }
    // The rental security deposit is the owner's to set, but never more than the item is worth.
    let securityDepositValue: string = req.body.rentalSecurityDeposit || req.body.securityDeposit || "0";
    if (valuedItem && Number(securityDepositValue) > 0) securityDepositValue = atLeastRentalDepositMinimum(capDepositAtValue(Number(securityDepositValue), valuedItem.value)).toString();
    console.log(`Listing "${req.body.name}": ShareCoin tier ${tier}${valuedItem ? `; replacement value ${valuedItem.value} ${valuedItem.currency} (${valuedItem.valuationSource})` : borrowRentPending ? "; borrow/rent waiting for a value" : "; no replacement value"}`);

    // Parse swap preferences
    const swapDesiredItem = req.body.swapDesiredItem || null;
    const swapNotifyOnMatch = req.body.swapNotifyOnMatch === "true";

    const itemData: InsertItem = {
      name: req.body.name,
      description: req.body.description,
      category: req.body.category || null,
      brand: req.body.brand || null,
      itemType: req.body.itemType || null,
      condition: req.body.condition || null,
      originalValue: req.body.originalValue || null,
      tier: tier,
      conditionRating: conditionRatingForCondition(req.body.condition),
      photos: photoUrls,
      latitude: latitude?.toString() || null,
      longitude: longitude?.toString() || null,
      address: location.address,
      city: location.city ?? req.body.city,
      state: location.state ?? req.body.state,
      country: req.body.country,
      isLendable: liveLendable,
      isSwappable,
      isRentable: liveRentable,
      isGift,
      securityDeposit: securityDepositValue,
      dollarsPrice: req.body.dollarsPrice || null,
      lendingDuration: parseInt(req.body.lendingDuration || "0") || 0,
      shareCoinsReward: shareCoinsReward.toString(),
      shareCoinPrice: shareCoinsReward.toString(),
      ...valuedColumns,
      isAvailable: true,
      wasSmartScanned: wasSmartScanned,
      swapDesiredItem: swapDesiredItem,
      swapNotifyOnMatch: swapNotifyOnMatch,
      listingExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      ownerId: req.user.id,
    };

    // First insert the item
    const [item] = await db.insert(items).values(itemData).returning();

    // Note: ShareCoins are NOT awarded on listing based on item value
    // The shareCoinsReward field stores the item's valuation for swap calculations
    // However, we DO award a one-time +1 SC bonus for the user's FIRST listing

    // Check if this is user's first listing and award bonus
    let firstListingBonus = 0;
    const [userRecord] = await db
      .select({ hasCompletedFirstListing: users.hasCompletedFirstListing })
      .from(users)
      .where(eq(users.id, req.user.id))
      .limit(1);

    if (userRecord && !userRecord.hasCompletedFirstListing) {
      firstListingBonus = 1;
      
      // Award 1 ShareCoin for first listing
      await db.insert(shareCoinsTransactions).values({
        userId: req.user.id,
        amount: "1",
        description: "First Listing Bonus",
        transactionType: "EARNED",
      });

      await db
        .update(users)
        .set({
          shareCoins: sql`share_coins + 1`,
          hasCompletedFirstListing: true,
        })
        .where(eq(users.id, req.user.id));

      console.log(`✅ Awarded 1 ShareCoin to user ${req.user.id} for first listing`);
    }

    // Tell owners of swap listings whose "what would you like" text fits this new item (see swap-match.ts).
    try {
      await notifySwapMatches(item);
    } catch (error) {
      console.error("Error checking swap matches:", error);
      // Don't fail the request if notification fails
    }

    // The item as it was saved. A swap or gift listing has no dollar value; the apps show nothing for it.
    const responseData: any = { ...item, shareCoinsReward, borrowRentPending };
    if (!valuedItem) {
      delete responseData.replacementValue;
      delete responseData.estimatedValue;
      delete responseData.valuation;
    }

    res.status(201).json(responseData);
    } catch (error) {
      console.error("Error creating item:", error);
      res.status(500).json({ error: "Failed to create item. Please try again." });
    }
  });

  // Update item endpoint
  app.patch("/api/items/:id", upload.array("photos"), requireEmailVerified, async (req: any, res) => {
    try {
      const itemId = parseInt(req.params.id);
      
      // Check if item exists and belongs to the user
      const [existingItem] = await db.select().from(items).where(eq(items.id, itemId));
      
      if (!existingItem) {
        return res.status(404).json({ error: "Item not found" });
      }
      
      if (existingItem.ownerId !== req.user.id) {
        return res.status(403).json({ error: "You can only edit your own items" });
      }
      if (existingItem.moderationStatus === "removed") {
        return res.status(403).json({ error: "This listing was removed by our moderators and cannot be edited." });
      }
      if (rejectDisallowedText(res, { name: req.body.name, description: req.body.description, brand: req.body.brand, swapDesiredItem: req.body.swapDesiredItem })) return;

      // From the moment a request is accepted until its return (or handoff) is over and every claim is settled, nothing can be edited.
      // A request that is only pending does not lock; editing what it was made against declines it (below, after the owner is warned).
      const editState = await itemEditState(itemId);
      if (editState.locked) {
        return res.status(409).json({ code: ITEM_LOCKED_ACTIVE_REQUEST_CODE, error: ITEM_LOCKED_ACTIVE_REQUEST_MESSAGE, message: ITEM_LOCKED_ACTIVE_REQUEST_MESSAGE });
      }

      // Handle photos. `existingPhotos` (a JSON array) is the saved photos the owner kept: only photos this item already has are accepted.
      // New files are added after them, five photos at most. Without `existingPhotos`, new files replace the photos (older clients).
      let photoUrls: string[] = existingItem.photos || [];
      const files = req.files as Express.Multer.File[];
      let keptPhotos: string[] | null = null;
      if (req.body.existingPhotos) {
        let parsed: unknown;
        try { parsed = JSON.parse(req.body.existingPhotos); } catch { return res.status(400).json({ error: "existingPhotos must be a JSON array" }); }
        if (!Array.isArray(parsed)) return res.status(400).json({ error: "existingPhotos must be a JSON array" });
        const saved = new Set(existingItem.photos || []);
        keptPhotos = parsed.filter((photo): photo is string => typeof photo === "string" && saved.has(photo));
      }
      if ((keptPhotos?.length ?? 0) + (files?.length ?? 0) > MAX_ITEM_PHOTOS) {
        return res.status(400).json({ code: "TOO_MANY_PHOTOS", error: `An item can have up to ${MAX_ITEM_PHOTOS} photos.` });
      }

      // The photos are stored before the rest of the save is known to succeed (the owner may still cancel the "will decline N pending
      // requests" warning, the value may have changed, the save may fail). When the response is anything but a success, the files this
      // attempt stored are deleted again, so nothing is left attached to nothing. A file the item already had is never touched.
      const storedThisAttempt: string[] = [];
      let itemSaved = false;
      res.on("close", () => {
        // Once the item row is saved the photos are attached to it, whatever happens to the response (a dropped connection included).
        if (itemSaved) return;
        for (const url of storedThisAttempt) void deleteFromStorage(url).catch((error) => console.error("[Item Update] could not discard", url, error));
      });
      if (files && files.length > 0) {
        // Upload new photos to object storage, after the kept ones
        photoUrls = [...(keptPhotos ?? [])];
        for (const file of files) {
          try {
            const storageUrl = await uploadToStorage(file.buffer, file.originalname);
            storedThisAttempt.push(storageUrl);
            photoUrls.push(storageUrl);
            console.log(`[Item Update] Photo uploaded: ${file.originalname} -> ${storageUrl}`);
          } catch (error) {
            console.error(`[Item Update] Failed to upload ${file.originalname}:`, error);
          }
        }
      } else if (keptPhotos) {
        // Keep (or remove some of) the existing photos
        photoUrls = keptPhotos;
      }

      // A new postal code moves the listing to that area; without one it stays put (and a listing with no coordinates yet takes its owner's).
      const typedPostalCode = typeof req.body.postalCode === "string" ? req.body.postalCode.trim() : "";
      const location = typedPostalCode || existingItem.latitude === null ? await resolveItemLocation(typedPostalCode, req.user.id) : null;
      if (typedPostalCode && !location) return res.status(422).json({ code: "NOT_IN_CANADA", error: NOT_IN_CANADA_MESSAGE });
      const latitude = location?.latitude ?? null;
      const longitude = location?.longitude ?? null;

      // Parse boolean flags
      const isLendable = req.body.isLendable === "true";
      const isSwappable = req.body.isSwappable === "true";
      const isRentable = req.body.isRentable === "true";
      const isGift = req.body.isGift === "true";
      // A rental deposit the owner typed below the minimum (including $0) is refused before anything is saved. A blank keeps the saved amount.
      const depositTooLow = rentalDepositSaveRejection(req.body.rentalSecurityDeposit ?? req.body.securityDeposit, isRentable);
      if (depositTooLow) return res.status(400).json({ error: depositTooLow, message: depositTooLow, code: RENTAL_DEPOSIT_TOO_LOW_CODE });

      // The ShareCoin tier follows the owner's price range and the condition (never a number the app sends). A range from before the four
      // current ones, left as it is, keeps its tier.
      const nextOriginalValue = req.body.originalValue || existingItem.originalValue;
      if (req.body.originalValue && req.body.originalValue !== existingItem.originalValue && !isOriginalValueRange(req.body.originalValue)) {
        return res.status(400).json({ code: "INVALID_ORIGINAL_VALUE", error: `Choose an original price range: ${ORIGINAL_VALUE_RANGES.join(", ")}.` });
      }
      const nextCondition = req.body.condition || existingItem.condition;
      const tier = shareCoinTierForRange(nextOriginalValue, nextCondition) ?? existingItem.tier;
      const tierChanged = tier !== existingItem.tier;

      // The replacement value (the maximum charge) belongs to borrow and rent only, and the owner cannot change it. It is worked out here
      // when borrow or rent is turned on for an item that has none, and again, automatically, while it is the fallback and the owner has
      // changed brand, model, details or photos (at most `maxAutoReestimates` times). If the AI cannot be reached, borrow and rent wait.
      const wantsBorrowRent = isLendable || isRentable;
      const turningOnBorrowRent = (isLendable && !existingItem.isLendable) || (isRentable && !existingItem.isRentable);
      if (turningOnBorrowRent && !borrowRentAvailableIn(existingItem.country)) {
        return res.status(400).json({ code: CANADA_ONLY_CODE, message: CANADA_ONLY_MESSAGE, error: CANADA_ONLY_MESSAGE });
      }
      const valuationSettings = valuationConfig();
      const stored = storedValuation(existingItem);
      const nextBrand = req.body.brand !== undefined ? (req.body.brand || null) : existingItem.brand;
      const nextModel = req.body.model !== undefined ? (req.body.model || null) : (stored.model ?? null);
      const nextDescription = req.body.description || existingItem.description;
      const photosChanged = JSON.stringify(photoUrls) !== JSON.stringify(existingItem.photos || []);
      const nextName = req.body.name || existingItem.name;
      const nextItemType = req.body.itemType || existingItem.itemType;
      // What the AI looks at: the photos, name, details, brand and model, category and condition. When any of them changed on a borrow or rent
      // item the value is worked out again, so the maximum charge the owner saw in the form is the one that is saved.
      const detailsChanged = nextBrand !== existingItem.brand || nextModel !== (stored.model ?? null) || nextDescription !== existingItem.description || photosChanged
        || nextName !== existingItem.name || nextItemType !== existingItem.itemType || nextCondition !== existingItem.condition;
      let valueUpdate: Record<string, unknown> = {};
      let liveLendable = isLendable;
      let liveRentable = isRentable;
      let borrowRentPending = false;
      let valuedNow = false;
      const waitingForOwner = stored.status === "awaiting_confirmation" || stored.status === "blocked";
      const needsValue = wantsBorrowRent && (!existingItem.replacementValue || stored.status === "pending");
      // A fallback value (the AI was not reached) is retried at most `maxAutoReestimates` times; an AI value is worked out again whenever the
      // owner changes what it was based on.
      const needsReestimate = wantsBorrowRent && !needsValue && !waitingForOwner && detailsChanged
        && (existingItem.valuationSource !== "fallback" || (stored.reestimates ?? 0) < valuationSettings.maxAutoReestimates);
      // A save that cannot succeed because the item is over the cap is refused before the owner is asked to confirm anything.
      if (!(needsValue || needsReestimate) && wantsBorrowRent && !waitingForOwner && exceedsBorrowRentCap(Number(existingItem.replacementValue))) {
        return res.status(400).json({ code: "OVER_BORROW_RENT_CAP", message: BORROW_RENT_CAP_MESSAGE, error: BORROW_RENT_CAP_MESSAGE });
      }
      // Changing what a pending request was made against declines it. The owner is warned first (the form resends with
      // confirmDeclinePending); nothing is saved or declined until they have.
      const declineTriggers = editState.pendingCount > 0
        ? pendingRequestTriggers(
            { originalValue: req.body.originalValue, condition: req.body.condition, description: req.body.description, dollarsPrice: req.body.dollarsPrice, securityDeposit: req.body.rentalSecurityDeposit ?? req.body.securityDeposit, photosChanged, isLendable, isRentable, isSwappable, isGift },
            existingItem,
          )
        : [];
      if (declineTriggers.length > 0 && req.body.confirmDeclinePending !== "true") {
        return res.status(409).json({ code: PENDING_REQUESTS_DECLINE_CODE, count: editState.pendingCount, fields: declineTriggers, error: pendingDeclineWarning(editState.pendingCount), message: pendingDeclineWarning(editState.pendingCount) });
      }
      if (waitingForOwner) {
        // A value the AI worked out while the owner was away: borrow and rent go live only when they confirm it (POST /api/items/:id/confirm-valuation).
        liveLendable = false;
        liveRentable = false;
      } else if (needsValue || needsReestimate) {
        if (!(await hasAiConsent(req.user.id, VALUATION_CONSENT_FEATURE))) return aiConsentRefusal(res);
        const input: ValuationInput = {
          ...inputFromItem(existingItem),
          name: nextName, brand: nextBrand, model: nextModel, description: nextDescription, condition: nextCondition || "Good", originalValue: nextOriginalValue, itemType: nextItemType, category: req.body.category ?? existingItem.category,
          photos: await photosForAi(photoUrls),
        };
        try {
          const outcome = { ...(await valueItemCached(input, { config: valuationSettings, context: { via: "item-edit", itemId: existingItem.id } })), reestimates: needsReestimate ? (stored.reestimates ?? 0) + 1 : 0 };
          if (exceedsBorrowRentCap(outcome.value, valuationSettings)) {
            return res.status(400).json({ code: "OVER_BORROW_RENT_CAP", message: BORROW_RENT_CAP_MESSAGE, error: BORROW_RENT_CAP_MESSAGE });
          }
          valueUpdate = valuationColumns(outcome, { model: nextModel, edition: stored.edition, material: stored.material });
          valuedNow = true;
        } catch (error) {
          if (!(error instanceof ValuationUnavailableError)) throw error;
          if (needsValue) {
            valueUpdate = pendingValuationColumns({ isLendable, isRentable }, { model: nextModel, edition: stored.edition, material: stored.material });
            liveLendable = false;
            liveRentable = false;
            borrowRentPending = true;
          }
        }
      }
      const valueNow = Number((valueUpdate as any).replacementValue ?? existingItem.replacementValue);
      if (wantsBorrowRent && !borrowRentPending && !waitingForOwner && exceedsBorrowRentCap(valueNow)) {
        return res.status(400).json({ code: "OVER_BORROW_RENT_CAP", message: BORROW_RENT_CAP_MESSAGE, error: BORROW_RENT_CAP_MESSAGE });
      }
      // The maximum charge the owner saw in the form must be the one that is saved: if the re-valued number is different, nothing is saved or
      // declined; the form is told the new number and asks the owner to confirm.
      const expectedMaxCharge = Number(req.body.expectedMaxCharge);
      if (req.body.expectedMaxCharge !== undefined && req.body.expectedMaxCharge !== "" && Number.isFinite(expectedMaxCharge)
        && wantsBorrowRent && !borrowRentPending && !waitingForOwner && valueNow > 0 && Math.round(valueNow) !== Math.round(expectedMaxCharge)) {
        const message = `The maximum charge changed to $${Math.round(valueNow)}.`;
        return res.status(409).json({ code: VALUATION_CHANGED_CODE, maxCharge: valueNow, previousMaxCharge: expectedMaxCharge, error: message, message });
      }
      let nextSecurityDeposit: any = req.body.rentalSecurityDeposit || req.body.securityDeposit || existingItem.securityDeposit;
      // A deposit already saved below the minimum is left as it is when the owner isn't changing it (new requests are charged the minimum).
      if (valueNow > 0 && Number(nextSecurityDeposit) > 0) {
        const capped = capDepositAtValue(Number(nextSecurityDeposit), valueNow);
        nextSecurityDeposit = (req.body.rentalSecurityDeposit || req.body.securityDeposit ? atLeastRentalDepositMinimum(capped) : capped).toString();
      }

      // Parse swap preferences
      const swapDesiredItem = req.body.swapDesiredItem !== undefined 
        ? (req.body.swapDesiredItem || null)
        : existingItem.swapDesiredItem;
      const swapNotifyOnMatch = req.body.swapNotifyOnMatch !== undefined
        ? req.body.swapNotifyOnMatch === "true"
        : existingItem.swapNotifyOnMatch;

      const updateData = {
        name: req.body.name || existingItem.name,
        description: req.body.description || existingItem.description,
        itemType: req.body.itemType || existingItem.itemType,
        condition: req.body.condition || existingItem.condition,
        brand: nextBrand,
        originalValue: nextOriginalValue,
        tier: tier,
        ...(tierChanged ? { shareCoinsReward: shareCoinsForTier(tier!).toString(), shareCoinPrice: shareCoinsForTier(tier!).toString() } : {}),
        ...valueUpdate,
        conditionRating: req.body.condition ? conditionRatingForCondition(req.body.condition) : existingItem.conditionRating,
        photos: photoUrls,
        latitude: latitude?.toString() || existingItem.latitude,
        longitude: longitude?.toString() || existingItem.longitude,
        ...(typedPostalCode && location ? { address: location.address, city: location.city, state: location.state } : {}),
        isLendable: liveLendable,
        isSwappable,
        isRentable: liveRentable,
        isGift,
        securityDeposit: nextSecurityDeposit,
        dollarsPrice: req.body.dollarsPrice || existingItem.dollarsPrice,
        swapDesiredItem: swapDesiredItem,
        swapNotifyOnMatch: swapNotifyOnMatch,
        updatedAt: new Date(),
      };

      // The save and the declining of the pending requests are one transaction: both happen or neither does.
      const declined: { id: number; requesterId: number }[] = [];
      const updatedItem = await db.transaction(async (tx) => {
        const [saved] = await tx.update(items).set(updateData).where(eq(items.id, itemId)).returning();
        if (declineTriggers.length > 0) {
          const rows = await tx
            .update(itemRequests)
            .set({ status: "DECLINED", unarchivedAt: new Date() })
            .where(and(eq(itemRequests.itemId, itemId), eq(itemRequests.status, PENDING_REQUEST_STATUS)))
            .returning({ id: itemRequests.id, requesterId: itemRequests.requesterId });
          for (const row of rows) {
            if (row.requesterId === null) continue;
            declined.push({ id: row.id, requesterId: row.requesterId });
            await tx.insert(notifications).values({
              userId: row.requesterId, type: "request_declined_owner_edit", title: "Request declined", message: OWNER_EDIT_DECLINE_MESSAGE,
              itemId, requestId: row.id, isRead: false,
            });
            await tx.insert(messages).values({ content: OWNER_EDIT_DECLINE_MESSAGE, senderId: req.user.id, receiverId: row.requesterId, requestId: row.id, messageType: "system" });
          }
        }
        return saved;
      });
      itemSaved = true;
      for (const request of declined) {
        Promise.resolve(sendPushToUser(request.requesterId, {
          title: "Request declined", body: OWNER_EDIT_DECLINE_MESSAGE,
          data: { screen: "chat", chatUserId: req.user.id, requestId: request.id, itemId },
        }, "requests")).catch(() => {});
      }

      res.json({ ...updatedItem, borrowRentPending, valueUpdated: valuedNow, declinedPendingRequests: declined.length });
    } catch (error) {
      console.error("Error updating item:", error);
      res.status(500).json({ error: "Failed to update item" });
    }
  });

  // Delete item (hard delete - permanently removes from database)
  app.delete("/api/items/:id", requireEmailVerified, async (req: any, res) => {

    try {
      const itemId = parseInt(req.params.id);
      
      // Check if item exists and belongs to the user
      const [existingItem] = await db.select().from(items).where(eq(items.id, itemId));
      
      if (!existingItem) {
        return res.status(404).json({ error: "Item not found" });
      }
      
      if (existingItem.ownerId !== req.user.id) {
        return res.status(403).json({ error: "You can only delete your own items" });
      }

      // Block deletion for items with active/ongoing transactions (the same statuses that lock an edit)
      const blockingRequests = await db.query.itemRequests.findMany({
        where: and(
          eq(itemRequests.itemId, itemId),
          inArray(itemRequests.status, [...ACTIVE_ITEM_REQUEST_STATUSES])
        ),
      });

      if (blockingRequests.length > 0) {
        const s = blockingRequests[0].status;
        const isDispute = s === 'HANDOFF_DISPUTED' || s === 'DISPUTED' || s === 'HANDOFF_FLAGGED';
        const isActive = ['IN_PROGRESS', 'HANDOFF_CONFIRMED', 'DEPOSIT_CONFIRMED', 'AWAITING_HANDOFF_CONFIRM', 'RETURN_REQUESTED', 'RETURN_DUE', 'OVERDUE_GRACE', 'OVERDUE', 'SERIOUSLY_OVERDUE'].includes(s);
        const msg = isDispute
          ? "This item is in a dispute and cannot be removed until resolved."
          : isActive
          ? "This item is currently out with a neighbour and cannot be removed."
          : "This item has a pending or accepted request. Please complete or decline it first.";
        return res.status(400).json({ error: msg });
      }

      // Soft-delete: preserve all transaction history
      await db.update(items).set({ isDeleted: true, isAvailable: false }).where(eq(items.id, itemId));

      res.json({ success: true, message: "Item removed from your inventory" });
    } catch (error) {
      console.error("Error deleting item:", error);
      res.status(500).json({ error: "Failed to delete item" });
    }
  });

  // Add new endpoint for finding nearby items (MUST come before /api/items/:id)
  app.get("/api/items/nearby", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const { latitude, longitude, radius = 10, type } = req.query; // radius in kilometers, default 10km

      if (!latitude || !longitude) {
        return res
          .status(400)
          .json({ error: "Latitude and longitude are required" });
      }

      const userLat = parseFloat(latitude as string);
      const userLon = parseFloat(longitude as string);

      if (isNaN(userLat) || isNaN(userLon)) {
        return res
          .status(400)
          .json({ error: "Invalid latitude or longitude values" });
      }

      const radiusKm = Number(radius);
      
      // Calculate bounding box for efficient database filtering
      const bbox = calculateBoundingBox(userLat, userLon, radiusKm);

      let whereConditions = [
        eq(items.isAvailable, true),
        eq(items.isDeleted, false),
        publiclyVisibleItem(req.user.id),
        sql`${items.latitude} IS NOT NULL`,
        sql`${items.longitude} IS NOT NULL`,
        sql`${items.latitude}::numeric >= ${bbox.minLat}`,
        sql`${items.latitude}::numeric <= ${bbox.maxLat}`,
      ];
      
      // Handle antimeridian crossing with OR condition for longitude
      if (bbox.crossesAntimeridian) {
        whereConditions.push(
          or(
            sql`${items.longitude}::numeric >= ${bbox.minLon}`,
            sql`${items.longitude}::numeric <= ${bbox.maxLon}`
          )!
        );
      } else {
        whereConditions.push(
          sql`${items.longitude}::numeric >= ${bbox.minLon}`,
          sql`${items.longitude}::numeric <= ${bbox.maxLon}`
        );
      }
      
      // Add type-specific filtering
      if (type === 'rent') {
        whereConditions.push(eq(items.isRentable, true));
      } else if (type === 'borrow') {
        whereConditions.push(eq(items.isLendable, true));
      } else if (type === 'swap') {
        whereConditions.push(eq(items.isSwappable, true));
      } else if (type === 'gift') {
        whereConditions.push(eq(items.isGift, true));
      }

      // Query only items within the bounding box (dramatically reduces data)
      const boundedItems = await db.query.items.findMany({
        where: and(...whereConditions),
        with: {
          owner: {
            columns: {
              id: true,
              username: true,
              handle: true,
              isVerified: true,
              reputationLevel: true,
              accountStatus: true,
            }
          }
        }
      });

      // Filter out items from deactivated users (defense in depth)
      const activeItems = boundedItems.filter(
        (item) => (item.owner as any)?.accountStatus !== 'deactivated'
      );

      // Calculate exact distance and filter by radius
      const nearbyItems = activeItems
        .map((item) => ({
          ...item,
          distance: calculateDistance(
            userLat,
            userLon,
            Number(item.latitude),
            Number(item.longitude),
          ),
        }))
        .filter((item) => item.distance <= radiusKm)
        .sort((a, b) => {
          // Verified users get slight priority boost
          const aVerified = a.owner?.isVerified ? 1 : 0;
          const bVerified = b.owner?.isVerified ? 1 : 0;
          if (bVerified !== aVerified) return bVerified - aVerified;
          // Then sort by distance
          return a.distance - b.distance;
        });

      res.json(nearbyItems);
    } catch (error) {
      console.error("Error fetching nearby items:", error);
      res.status(500).json({ error: "Failed to fetch nearby items" });
    }
  });

  // Get all available items (fallback if no location)
  app.get("/api/items", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const { type } = req.query; // Add type filter (rent, borrow, swap, gift)
      
      const now = new Date();
      // Show items that are available OR currently out with a neighbour (active handoff).
      // Currently-out items appear with browsing allowed but requests disabled — users
      // can subscribe to be notified when the item returns.
      const activeHandoffStatuses = [
        'ACCEPTED','IN_PROGRESS','HANDOFF_CONFIRMED','DEPOSIT_CONFIRMED',
        'AWAITING_HANDOFF_CONFIRM','HANDOFF_DISPUTED','DISPUTED',
      ];
      let whereConditions = [
        or(
          eq(items.isAvailable, true),
          sql`EXISTS (
            SELECT 1 FROM item_requests ir
            WHERE ir.item_id = ${items.id}
            AND ir.status = ANY(ARRAY[${sql.raw(activeHandoffStatuses.map(s => `'${s}'`).join(','))}])
          )`
        )!,
        eq(items.isDeleted, false),
        publiclyVisibleItem(req.user.id),
        eq(items.isSwapped, false),
        // Exclude expired listings (null = no expiry, for legacy items)
        or(isNull(items.listingExpiresAt), gte(items.listingExpiresAt, now))!,
      ];

      // Add type-specific filtering
      if (type === 'rent') {
        whereConditions.push(eq(items.isRentable, true));
      } else if (type === 'borrow') {
        whereConditions.push(eq(items.isLendable, true));
      } else if (type === 'swap') {
        whereConditions.push(eq(items.isSwappable, true));
      } else if (type === 'gift') {
        whereConditions.push(eq(items.isGift, true));
      }

      const allItems = await db.query.items.findMany({
        // What the AI said about an item's value is the owner's business; others see only the value.
        columns: { valuation: false },
        where: and(...whereConditions),
        orderBy: desc(items.createdAt),
        with: {
          owner: {
            columns: {
              id: true,
              username: true,
              handle: true,
              isVerified: true,
              reputationLevel: true,
              accountStatus: true,
            }
          }
        }
      });

      // Filter out items from deactivated users (defense in depth)
      const activeItems = allItems.filter(
        (item) => (item.owner as any)?.accountStatus !== 'deactivated'
      );

      // Sort to prioritize items from verified users (slight boost in feed priority)
      const sortedItems = activeItems.sort((a, b) => {
        // Verified users get priority
        const aVerified = a.owner?.isVerified ? 1 : 0;
        const bVerified = b.owner?.isVerified ? 1 : 0;
        if (bVerified !== aVerified) return bVerified - aVerified;
        // Then sort by creation date
        return new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime();
      });

      res.json(sortedItems);
    } catch (error) {
      console.error("Error fetching items:", error);
      res.status(500).json({ error: "Failed to fetch items" });
    }
  });

  app.get("/api/my-items", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const userItems = await db
        .select()
        .from(items)
        .where(and(eq(items.ownerId, req.user.id), eq(items.isDeleted, false)))
        .orderBy(desc(items.createdAt));

      if (userItems.length === 0) {
        return res.json([]);
      }

      // Fetch most-relevant request per item (for grouped status derivation on the client)
      const itemIds = userItems.map((i) => i.id);
      const STATUS_PRIORITY: Record<string, number> = {
        HANDOFF_DISPUTED: 10, DISPUTED: 9,
        IN_PROGRESS: 8, HANDOFF_CONFIRMED: 7,
        DEPOSIT_CONFIRMED: 6, AWAITING_HANDOFF_CONFIRM: 4,
        ACCEPTED: 3, PENDING: 2,
        COMPLETED_EARLY: 1, COMPLETED: 0,
      };
      const allRequests = await db.query.itemRequests.findMany({
        where: and(
          inArray(itemRequests.itemId, itemIds),
          notInArray(itemRequests.status, ["CANCELLED", "REJECTED"])
        ),
        columns: { id: true, itemId: true, status: true, requestType: true, startDate: true, endDate: true },
      });
      const requestMap = new Map<number, typeof allRequests[0]>();
      for (const req of allRequests) {
        const curr = requestMap.get(req.itemId);
        const newPri = STATUS_PRIORITY[req.status] ?? -1;
        const oldPri = curr ? (STATUS_PRIORITY[curr.status] ?? -1) : -2;
        if (newPri > oldPri) requestMap.set(req.itemId, req);
      }

      // The newest-priority request can hide a completed gift (a later borrow, say, outranks it), so say outright
      // which items were given away; the apps show those as "Gifted" and never offer to relist them.
      const gifted = await giftedItemIds(itemIds);
      const editStates = await itemEditStates(itemIds);
      const enriched = userItems.map((item) => ({
        ...item,
        editLocked: editStates.get(item.id)?.locked ?? false,
        pendingRequestCount: editStates.get(item.id)?.pendingCount ?? 0,
        activeRequest: requestMap.get(item.id) ?? null,
        isGifted: gifted.has(item.id),
      }));

      res.json(enriched);
    } catch (error) {
      console.error("Error fetching user items:", error);
      res.status(500).json({ error: "Failed to fetch your items" });
    }
  });

  // Add recommendations endpoint
  app.get("/api/recommendations", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const limit = parseInt(req.query.limit as string) || 10;
      const recommendations = await recommendationEngine.getRecommendations(req.user.id, limit);
      res.json(recommendations);
    } catch (error) {
      console.error("Error getting recommendations:", error);
      res.status(500).json({ error: "Failed to get recommendations" });
    }
  });

  // Get seasonal recommendations
  app.get("/api/recommendations/seasonal", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const limit = parseInt(req.query.limit as string) || 8;
      const seasonalRecs = await recommendationEngine.getSeasonalRecommendations(req.user.id, limit);
      res.json(seasonalRecs);
    } catch (error) {
      console.error("Error getting seasonal recommendations:", error);
      res.status(500).json({ error: "Failed to get seasonal recommendations" });
    }
  });

  // Wishlist endpoints
  app.get("/api/wishlists", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      // Get all active wishlists with user info
      const allWishlists = await db
        .select({
          id: wishlists.id,
          userId: wishlists.userId,
          itemName: wishlists.itemName,
          description: wishlists.description,
          category: wishlists.category,
          needType: wishlists.needType,
          maxShareCoinPrice: wishlists.maxShareCoinPrice,
          maxDollarPrice: wishlists.maxDollarPrice,
          preferredLocation: wishlists.preferredLocation,
          neededDate: wishlists.neededDate,
          returnDate: wishlists.returnDate,
          urgency: wishlists.urgency,
          isActive: wishlists.isActive,
          createdAt: wishlists.createdAt,
          username: users.username,
          handle: users.handle,
          displayName: users.displayName,
          isVerified: users.isVerified,
          reputationLevel: users.reputationLevel,
        })
        .from(wishlists)
        .innerJoin(users, eq(users.id, wishlists.userId))
        .where(and(
          eq(wishlists.isActive, true),
          isNull(wishlists.hiddenAt),
          ne(wishlists.userId, (req.user as any).id),
          accountVisibleSql(wishlists.userId),
          sql`NOT ${blockedBetweenSql((req.user as any).id, wishlists.userId)}`,
        ))
        .orderBy(desc(wishlists.createdAt));

      // For urgent wishlists, highlight verified users and calculate expired status
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      
      const wishlistsWithHighlight = allWishlists.map(w => {
        // Check if wishlist is expired based on returnDate or neededDate
        let isExpired = false;
        if (w.returnDate) {
          isExpired = new Date(w.returnDate) < today;
        } else if (w.neededDate) {
          isExpired = new Date(w.neededDate) < today;
        }

        const { username, handle, displayName, isVerified, reputationLevel, ...rest } = w;
        
        return {
          ...rest,
          isExpired,
          // Verified users are highlighted in urgent wishlists
          highlightVerified: (w.urgency === 'urgent' || w.urgency === 'high') && w.isVerified,
          user: {
            id: w.userId,
            username,
            handle,
            displayName,
            isVerified,
            reputationLevel,
          },
        };
      });

      // Sort: urgent first, then verified users, then by date
      const sortedWishlists = wishlistsWithHighlight.sort((a, b) => {
        const urgencyOrder: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
        const aUrgency = urgencyOrder[a.urgency || 'normal'] ?? 2;
        const bUrgency = urgencyOrder[b.urgency || 'normal'] ?? 2;
        if (aUrgency !== bUrgency) return aUrgency - bUrgency;
        // Within same urgency, verified users first
        if (a.isVerified !== b.isVerified) return a.isVerified ? -1 : 1;
        // Then by date
        return new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime();
      });

      res.json(sortedWishlists);
    } catch (error) {
      console.error("Error fetching wishlists:", error);
      res.status(500).json({ error: "Failed to fetch wishlists" });
    }
  });

  // Create wishlist from an existing item (looks up name/category server-side). Adding the same item twice returns the existing entry (200).
  app.post("/api/wishlists/from-item", requireSignedInAnyEmail, csrfProtection, unverifiedWishlistLimiter, async (req: any, res) => {
    try {
      const { itemId } = req.body;
      if (!itemId) return res.status(400).json({ error: "itemId is required" });

      const [found] = await db.select().from(items).where(and(eq(items.id, Number(itemId)), publiclyVisibleItem(req.user.id))).limit(1);
      if (!found) return res.status(404).json({ error: "Item not found" });

      // The same person adding the same item again gets the entry they already have (no duplicate). The lock makes two taps at
      // once safe too: the second waits for the first, then finds its entry.
      const nameKey = normalizeWishlistName(found.name);
      const { entry: newWishlist, created } = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`wishlist:${req.user.id}:${nameKey}`}))`);
        const [existing] = await tx
          .select()
          .from(wishlists)
          .where(and(eq(wishlists.userId, req.user.id), sql`lower(regexp_replace(trim(${wishlists.itemName}), '[[:space:]]+', ' ', 'g')) = ${nameKey}`))
          .orderBy(asc(wishlists.id))
          .limit(1);
        if (existing) return { entry: existing, created: false };
        const [inserted] = await tx
          .insert(wishlists)
          .values({
            userId: req.user.id,
            itemName: found.name,
            category: found.category ?? undefined,
            needType: "borrow",
          })
          .returning();
        return { entry: inserted, created: true };
      });

      res.status(created ? 201 : 200).json(newWishlist);
    } catch (error) {
      console.error("Error creating wishlist from item:", error);
      res.status(500).json({ error: "Failed to add to wishlist" });
    }
  });

  // Create wishlist item
  app.post("/api/wishlists", requireSignedInAnyEmail, unverifiedWishlistLimiter, async (req: any, res) => {
    try {
      const { itemName, description, category, needType, maxShareCoinPrice, maxDollarPrice, preferredLocation, neededDate, returnDate, urgency, isPrivate } = req.body;

      if (!itemName) {
        return res.status(400).json({ error: "Item name is required" });
      }
      if (rejectDisallowedText(res, { itemName, description, preferredLocation })) return;

      const [newWishlist] = await db
        .insert(wishlists)
        .values({
          userId: req.user.id,
          itemName,
          description,
          category,
          needType: needType || 'borrow',
          maxShareCoinPrice,
          maxDollarPrice,
          preferredLocation,
          neededDate: neededDate || null,
          returnDate: returnDate || null,
          urgency: urgency || 'normal',
          isPrivate: isPrivate ?? false,
        })
        .returning();

      res.status(201).json(newWishlist);
    } catch (error) {
      console.error("Error creating wishlist:", error);
      res.status(500).json({ error: "Failed to create wishlist item" });
    }
  });

  // Update wishlist item
  app.patch("/api/wishlists/:id", requireSignedInAnyEmail, unverifiedWishlistLimiter, async (req: any, res) => {
    try {
      const wishlistId = parseInt(req.params.id);
      if (isNaN(wishlistId)) {
        return res.status(400).json({ error: "Invalid wishlist ID" });
      }

      // Check ownership
      const [existing] = await db
        .select()
        .from(wishlists)
        .where(and(eq(wishlists.id, wishlistId), eq(wishlists.userId, req.user.id)));

      if (!existing) {
        return res.status(404).json({ error: "Wishlist item not found" });
      }

      const { itemName, description, category, needType, maxShareCoinPrice, maxDollarPrice, preferredLocation, neededDate, returnDate, urgency, isPrivate } = req.body;

      if (rejectDisallowedText(res, { itemName, description, preferredLocation })) return;

      const [updated] = await db
        .update(wishlists)
        .set({
          itemName: itemName ?? existing.itemName,
          description: description ?? existing.description,
          category: category ?? existing.category,
          needType: needType ?? existing.needType,
          maxShareCoinPrice: maxShareCoinPrice !== undefined ? maxShareCoinPrice : existing.maxShareCoinPrice,
          maxDollarPrice: maxDollarPrice !== undefined ? maxDollarPrice : existing.maxDollarPrice,
          preferredLocation: preferredLocation ?? existing.preferredLocation,
          neededDate: neededDate !== undefined ? neededDate : existing.neededDate,
          returnDate: returnDate !== undefined ? returnDate : existing.returnDate,
          urgency: urgency ?? existing.urgency,
          isPrivate: isPrivate !== undefined ? isPrivate : existing.isPrivate,
        })
        .where(eq(wishlists.id, wishlistId))
        .returning();

      res.json(updated);
    } catch (error) {
      console.error("Error updating wishlist:", error);
      res.status(500).json({ error: "Failed to update wishlist item" });
    }
  });

  // Delete wishlist item
  app.delete("/api/wishlists/:id", async (req: any, res) => {
    if (!req.isAuthenticated() || !req.user) {
      return res.status(401).json({ error: "Please sign in to continue" });
    }
    try {
      const wishlistId = parseInt(req.params.id);
      if (isNaN(wishlistId)) {
        return res.status(400).json({ error: "Invalid wishlist ID" });
      }

      // Check ownership
      const [existing] = await db
        .select()
        .from(wishlists)
        .where(and(eq(wishlists.id, wishlistId), eq(wishlists.userId, req.user.id)));

      if (!existing) {
        return res.status(404).json({ error: "Wishlist item not found" });
      }

      await db.delete(wishlists).where(eq(wishlists.id, wishlistId));

      res.json({ success: true, message: "Wishlist item deleted" });
    } catch (error) {
      console.error("Error deleting wishlist:", error);
      res.status(500).json({ error: "Failed to delete wishlist item" });
    }
  });

  // Get my wishlists
  app.get("/api/my-wishlists", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const myWishlists = await db
        .select()
        .from(wishlists)
        .where(eq(wishlists.userId, req.user.id))
        .orderBy(desc(wishlists.createdAt));

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const withExpiry = myWishlists.map(w => {
        let isExpired = false;
        if (w.returnDate) {
          isExpired = new Date(w.returnDate) < today;
        } else if (w.neededDate) {
          isExpired = new Date(w.neededDate) < today;
        }
        return { ...w, isExpired };
      });

      res.json(withExpiry);
    } catch (error) {
      console.error("Error fetching my wishlists:", error);
      res.status(500).json({ error: "Failed to fetch your wishlists" });
    }
  });

  // Notify wishlist owner about a matching item
  app.post("/api/wishlist-match-notification", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const { itemId, wishlistId, wishlistOwnerId } = req.body;

      if (!itemId || !wishlistId || !wishlistOwnerId) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      // The notification goes to the owner of that wishlist, nobody else, and never across a block.
      const [wishlist] = await db.select({ userId: wishlists.userId }).from(wishlists).where(eq(wishlists.id, Number(wishlistId))).limit(1);
      if (!wishlist || wishlist.userId !== Number(wishlistOwnerId)) {
        return res.status(404).json({ error: "Wishlist not found" });
      }
      if (await usersAreBlocked(req.user.id, wishlist.userId!)) {
        return res.status(404).json({ error: "Wishlist not found" });
      }

      // Get the item details
      const [item] = await db
        .select()
        .from(items)
        .where(and(eq(items.id, itemId), publiclyVisibleItem(req.user.id)));

      if (!item) {
        return res.status(404).json({ error: "Item not found" });
      }

      // Get the lister's display name
      const [lister] = await db
        .select({ displayName: users.displayName, username: users.username })
        .from(users)
        .where(eq(users.id, req.user.id));

      const listerName = publicName(lister) || "A neighbour";

      // Create notification for the wishlist owner
      await db.insert(notifications).values({
        userId: wishlistOwnerId,
        type: "wishlist_match",
        title: "New Match For Your Wishlist",
        message: `"${item.name.length > 22 ? item.name.slice(0, 22) + "…" : item.name}" listed by ${listerName}`,
        itemId: itemId,
        isRead: false,
      });

      console.log(`📣 Wishlist match notification sent to user ${wishlistOwnerId} for item "${item.name}"`);

      res.json({ 
        success: true, 
        message: "Notification sent to wishlist owner",
        listerName: listerName
      });
    } catch (error) {
      console.error("Error sending wishlist match notification:", error);
      res.status(500).json({ error: "Failed to send notification" });
    }
  });

  // Wishlist Offers — record that a user has offered to help with a community wishlist item
  app.post("/api/wishlist-offers", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const { wishlistId } = req.body;
    if (!wishlistId || isNaN(parseInt(wishlistId))) {
      return res.status(400).json({ error: "wishlistId required" });
    }
    try {
      const [target] = await db
        .select({ userId: wishlists.userId })
        .from(wishlists)
        .where(and(eq(wishlists.id, parseInt(wishlistId)), isNull(wishlists.hiddenAt), accountVisibleSql(wishlists.userId)))
        .limit(1);
      if (!target || (target.userId !== null && await usersAreBlocked(req.user.id, target.userId))) {
        return res.status(404).json({ error: "Wishlist not found" });
      }
      await db.insert(wishlistOffers)
        .values({ userId: req.user.id, wishlistId: parseInt(wishlistId) })
        .onConflictDoNothing();
      return res.json({ ok: true });
    } catch (error) {
      console.error("Error creating wishlist offer:", error);
      return res.status(500).json({ error: "Failed to record offer" });
    }
  });

  // Return all wishlist IDs the current user has offered to help with
  app.get("/api/wishlist-offers/mine", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const rows = await db
        .select({ wishlistId: wishlistOffers.wishlistId })
        .from(wishlistOffers)
        .where(eq(wishlistOffers.userId, req.user.id));
      res.json(rows.map((r) => r.wishlistId));
    } catch (error) {
      console.error("Error fetching wishlist offers:", error);
      res.status(500).json({ error: "Failed to fetch offers" });
    }
  });

  // Smart swap matching
  app.get("/api/swap-matches/:requestId/:userItemId", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const requestId = parseInt(req.params.requestId);
      const userItemId = parseInt(req.params.userItemId);
      
      if (isNaN(requestId) || isNaN(userItemId)) {
        return res.status(400).json({ error: "Invalid request or item ID" });
      }

      const matches = await recommendationEngine.findSwapMatches(requestId, userItemId);
      res.json(matches);
    } catch (error) {
      console.error("Error finding swap matches:", error);
      res.status(500).json({ error: "Failed to find swap matches" });
    }
  });

  // Location alerts management
  app.post("/api/location-alerts", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const { keywords, latitude, longitude, radius } = req.body;
      
      if (!keywords || !Array.isArray(keywords) || keywords.length === 0) {
        return res.status(400).json({ error: "Keywords are required" });
      }

      const [alert] = await db
        .insert(locationAlerts)
        .values({
          userId: req.user.id,
          keywords,
          latitude: latitude ? String(latitude) : null,
          longitude: longitude ? String(longitude) : null,
          radius: radius || 10,
          isActive: true,
        })
        .returning();

      res.status(201).json(alert);
    } catch (error) {
      console.error("Error creating location alert:", error);
      res.status(500).json({ error: "Failed to create location alert" });
    }
  });

  app.get("/api/location-alerts", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const alerts = await db
        .select()
        .from(locationAlerts)
        .where(eq(locationAlerts.userId, req.user.id))
        .orderBy(desc(locationAlerts.createdAt));

      res.json(alerts);
    } catch (error) {
      console.error("Error fetching location alerts:", error);
      res.status(500).json({ error: "Failed to fetch location alerts" });
    }
  });

  // Enhanced delivery arrangements with security deposit options
  // Add GET route for single item (MUST come after specific routes)
  // Renew a listing for another 30 days
  app.post("/api/items/:itemId/relist", requireEmailVerified, csrfProtection, async (req: any, res) => {
    const itemId = parseInt(req.params.itemId);
    if (isNaN(itemId)) return res.status(400).json({ error: "Invalid item ID" });

    try {
      const [item] = await db.select({ ownerId: items.ownerId, moderationStatus: items.moderationStatus, name: items.name, isAvailable: items.isAvailable }).from(items).where(eq(items.id, itemId)).limit(1);
      if (!item) return res.status(404).json({ error: "Item not found" });
      if (item.ownerId !== req.user.id) return res.status(403).json({ error: "Not your item" });
      // Swapped away or given away: gone for good, it can never be listed again.
      if (await isItemPassedOn(itemId)) return res.status(409).json({ error: ITEM_PASSED_ON_MESSAGE, code: ITEM_PASSED_ON_CODE });
      if (item.moderationStatus === "removed") return res.status(403).json({ error: "This listing was removed by our moderators and cannot be relisted." });

      const { availableToDate } = req.body as { availableToDate?: string };
      const newExpiry = availableToDate
        ? new Date(availableToDate)
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

      await db.update(items)
        .set({ isAvailable: true, listingExpiresAt: newExpiry, updatedAt: new Date() })
        .where(eq(items.id, itemId));
      // The owner turned the listing back on: anyone waiting for it is told (unless a request still holds it).
      if (!item.isAvailable) void notifyAvailabilitySubscribersIfFree(itemId, item.name, { now: currentTime() });

      res.json({ success: true, listingExpiresAt: newExpiry.toISOString() });
    } catch (err) {
      console.error("Error relisting item:", err);
      res.status(500).json({ error: "Failed to relist item" });
    }
  });

  // Returns active booking windows for an item so the request form can block those dates
  app.get("/api/items/:itemId/booked-dates", async (req, res) => {
    const itemId = parseInt(req.params.itemId);
    if (isNaN(itemId)) return res.status(400).json({ error: "Invalid item ID" });

    try {
      const [visibleItem] = await db.select({ id: items.id }).from(items).where(and(eq(items.id, itemId), publiclyVisibleItem())).limit(1);
      if (!visibleItem) return res.status(404).json({ error: "Item not found" });

      const activeStatuses = [
        "ACCEPTED",
        "DEPOSIT_CONFIRMED",
        "AWAITING_HANDOFF_CONFIRM",
        "IN_PROGRESS",
      ];

      const bookings = await db
        .select({
          startDate: itemRequests.startDate,
          endDate: itemRequests.endDate,
          counterStartDate: itemRequests.counterStartDate,
          counterEndDate: itemRequests.counterEndDate,
          negotiationStatus: itemRequests.negotiationStatus,
          status: itemRequests.status,
          requestType: itemRequests.requestType,
        })
        .from(itemRequests)
        .where(
          and(
            eq(itemRequests.itemId, itemId),
            inArray(itemRequests.status, activeStatuses),
          )
        );

      // A BORROW/RENT request past its handoff cutoff can no longer be fulfilled, so it
      // stops blocking dates now, before anything has moved it to EXPIRED.
      const now = currentTime();
      const result = bookings
        .filter((b) => !isDueForExpiry(b, now))
        .map((b) => {
          // Use counter dates when a counter is pending, otherwise use committed dates
          const start = b.negotiationStatus === "counter_proposed"
            ? (b.counterStartDate ?? b.startDate)
            : b.startDate;
          const end = b.negotiationStatus === "counter_proposed"
            ? (b.counterEndDate ?? b.endDate)
            : b.endDate;
          if (!start || !end) return null;
          return {
            startDate: start instanceof Date ? start.toISOString().split("T")[0] : String(start).split("T")[0],
            endDate:   end   instanceof Date ? end.toISOString().split("T")[0]   : String(end).split("T")[0],
          };
        })
        .filter(Boolean);

      return res.json(result);
    } catch (err) {
      console.error("Error fetching booked dates:", err);
      return res.status(500).json({ error: "Failed to fetch booked dates" });
    }
  });

  app.get("/api/items/:id", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const itemId = parseInt(req.params.id);
    if (isNaN(itemId)) {
      return res.status(400).json({ error: "Invalid item ID" });
    }

    const [itemWithOwner] = await db
      .select({
        id: items.id,
        name: items.name,
        description: items.description,
        category: items.category,
        brand: items.brand,
        conditionRating: items.conditionRating,
        photos: items.photos,
        city: items.city,
        state: items.state,
        country: items.country,
        address: items.address,
        latitude: items.latitude,
        longitude: items.longitude,
        isLendable: items.isLendable,
        isRentable: items.isRentable,
        isSwappable: items.isSwappable,
        lendingDuration: items.lendingDuration,
        shareCoinsReward: items.shareCoinsReward,
        shareCoinPrice: items.shareCoinPrice,
        dollarsPrice: items.dollarsPrice,
        estimatedValue: items.estimatedValue,
        isAvailable: items.isAvailable,
        wasSmartScanned: items.wasSmartScanned,
        securityDeposit: items.securityDeposit,
        replacementValue: items.replacementValue,
        valuationSource: items.valuationSource,
        valuationCurrency: items.valuationCurrency,
        // Only the state of a value that is waiting for the owner; what the AI said stays on the server.
        valuation: sql<{ status: string | null } | null>`jsonb_build_object('status', ${items.valuation}->>'status')`,
        isGift: items.isGift,
        ownerId: items.ownerId,
        createdAt: items.createdAt,
        itemType: items.itemType,
        condition: items.condition,
        originalValue: items.originalValue,
        tier: items.tier,
        swapDesiredItem: items.swapDesiredItem,
        swapNotifyOnMatch: items.swapNotifyOnMatch,
        updatedAt: items.updatedAt,
        owner: {
          id: users.id,
          username: users.username,
          handle: users.handle,
          displayName: users.displayName,
          isVerified: users.isVerified,
          isPremium: users.isPremium,
          reputationLevel: users.reputationLevel,
        },
      })
      .from(items)
      .innerJoin(users, eq(users.id, items.ownerId))
      .where(eq(items.id, itemId))
      .limit(1);

    if (!itemWithOwner) {
      return res.status(404).send("Item not found");
    }

    // A listing a moderator removed, or whose owner is banned, is gone for everyone but its owner.
    if (itemWithOwner.ownerId !== req.user.id) {
      const [visible] = await db.select({ id: items.id }).from(items).where(and(eq(items.id, itemId), publiclyVisibleItem(req.user.id))).limit(1);
      if (!visible) return res.status(404).send("Item not found");
    }

    // Attach isCurrentlyOut — true when item is committed to a neighbour (ACCEPTED or physically out)
    // Requests past their handoff cutoff no longer hold the item, even before they are marked EXPIRED (availability-subscribers.ts).
    const heldBy = await currentlyOutRequest(itemId, currentTime());
    const activeReq = heldBy ? [heldBy] : [];
    const isCurrentlyOut = activeReq.length > 0;
    // Use counter-proposed end date if set (negotiated terms), falling back to original end date
    const activeRequestEndDate: string | null = (activeReq[0]?.counterEndDate ?? activeReq[0]?.endDate as any) ?? null;

    // Cooldown check: did this user get declined on this item within the last 7 days,
    // and has the listing NOT been updated since?
    let isCooldownActive = false;
    let cooldownExpiresAt: Date | null = null;
    if (req.isAuthenticated() && (req as any).user?.id && (req as any).user.id !== itemWithOwner.ownerId) {
      const cooldownWindow = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const [recentDecline] = await db
        .select({ id: itemRequests.id, createdAt: itemRequests.createdAt })
        .from(itemRequests)
        .where(and(
          eq(itemRequests.itemId, itemId),
          eq(itemRequests.requesterId, (req as any).user.id),
          eq(itemRequests.status, "DECLINED"),
          gte(itemRequests.createdAt, cooldownWindow)
        ))
        .orderBy(desc(itemRequests.createdAt))
        .limit(1);

      if (recentDecline) {
        const itemUpdatedAt = itemWithOwner.updatedAt;
        const wasReset = itemUpdatedAt && itemUpdatedAt > recentDecline.createdAt;
        if (!wasReset) {
          isCooldownActive = true;
          cooldownExpiresAt = new Date(recentDecline.createdAt.getTime() + 7 * 24 * 60 * 60 * 1000);
        }
      }
    }

    // Check if item was permanently passed on via a completed GIFT or SWAP
    const [passedOnReq] = await db
      .select({ requestType: itemRequests.requestType })
      .from(itemRequests)
      .where(and(
        eq(itemRequests.itemId, itemId),
        inArray(itemRequests.status, ["COMPLETED", "COMPLETED_EARLY"]),
        inArray(itemRequests.requestType, ["GIFT", "SWAP"]),
      ))
      .limit(1);
    const isPassedOn = !!passedOnReq;

    // The owner's edit form is read-only from acceptance until the return and any claim are done, and warns about pending requests.
    const ownerEdit = itemWithOwner.ownerId === req.user.id ? await itemEditState(itemId) : undefined;

    res.json({ ...itemWithOwner, isCurrentlyOut, activeRequestEndDate, isCooldownActive, cooldownExpiresAt, isPassedOn, ...(ownerEdit ? { editLocked: ownerEdit.locked, pendingRequestCount: ownerEdit.pendingCount } : {}) });
  });

  // ── Availability notification subscriptions ────────────────────────────────

  // Get all item IDs the current user is subscribed to (bulk)
  app.get("/api/items/my-subscriptions", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.json({ itemIds: [] });
    const rows = await db
      .select({ itemId: itemAvailabilitySubscribers.itemId })
      .from(itemAvailabilitySubscribers)
      .where(eq(itemAvailabilitySubscribers.userId, req.user.id));
    res.json({ itemIds: rows.map(r => r.itemId) });
  });

  // Get full item data for all subscribed items (regardless of availability)
  // Used on browse page to show "Currently Out" badges for watched items
  app.get("/api/items/my-subscribed-items", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.json([]);
    const rows = await db
      .select({
        id: items.id,
        name: items.name,
        photos: items.photos,
        isAvailable: items.isAvailable,
        isGift: items.isGift,
        city: items.city,
        conditionRating: items.conditionRating,
        isLendable: items.isLendable,
        isSwappable: items.isSwappable,
        isRentable: items.isRentable,
      })
      .from(itemAvailabilitySubscribers)
      .innerJoin(items, eq(items.id, itemAvailabilitySubscribers.itemId))
      .where(
        and(
          eq(itemAvailabilitySubscribers.userId, req.user.id),
          eq(items.isAvailable, false),
          eq(items.isDeleted, false),
          publiclyVisibleItem(req.user.id),
        )
      );
    res.json(rows);
  });

  // Check if current user is subscribed
  app.get("/api/items/:itemId/notify-me", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const itemId = parseInt(req.params.itemId);
    const [sub] = await db.select({ id: itemAvailabilitySubscribers.id })
      .from(itemAvailabilitySubscribers)
      .where(and(eq(itemAvailabilitySubscribers.itemId, itemId), eq(itemAvailabilitySubscribers.userId, req.user.id)))
      .limit(1);
    res.json({ subscribed: !!sub });
  });

  // Subscribe
  app.post("/api/items/:itemId/notify-me", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const itemId = parseInt(req.params.itemId);
    // 404 for an item that does not exist, 400 when it is not out right now, 403 for the owner's own item.
    const blocked = await availabilitySubscribeCheck(itemId, req.user.id, currentTime());
    if (blocked) return res.status(blocked.status).json({ error: blocked.error, code: blocked.code });
    await db.insert(itemAvailabilitySubscribers)
      .values({ itemId, userId: req.user.id })
      .onConflictDoNothing();
    res.json({ subscribed: true });
  });

  // Unsubscribe
  app.delete("/api/items/:itemId/notify-me", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const itemId = parseInt(req.params.itemId);
    await db.delete(itemAvailabilitySubscribers)
      .where(and(eq(itemAvailabilitySubscribers.itemId, itemId), eq(itemAvailabilitySubscribers.userId, req.user.id)));
    res.json({ subscribed: false });
  });

  // Chat API endpoints
  // The invite page behind a shared link (/register?ref=CODE) asks who invited the visitor. Public. Says only the first name and the
  // initial of the last name, and nothing else about the person.
  app.get("/api/referrals/invite", inviteLookupLimiter, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const referrer = await findReferrerByCode(req.query.code);
    if (!referrer) return res.json({ found: false });
    return res.json({ found: true, inviter: inviterLabel(referrer) });
  });

  app.post("/api/messages", requireEmailVerified, messageLimiter, async (req: any, res) => {
    const body = req.body ?? {};
    const receiverId = Number(body.receiverId);
    if (!Number.isSafeInteger(receiverId) || receiverId <= 0) {
      return res.status(400).json({ error: "receiverId must be a user id" });
    }
    if (receiverId === req.user.id) {
      return res.status(400).json({ error: "You cannot message yourself" });
    }
    const content = typeof body.content === "string" ? body.content.trim() : "";
    if (!content) return res.status(400).json({ error: "A message cannot be empty" });
    if (content.length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({ error: `A message can be at most ${MAX_MESSAGE_LENGTH} characters` });
    }
    if (rejectDisallowedText(res, { content })) return;
    const hasRequestId = body.requestId !== undefined && body.requestId !== null && body.requestId !== "";
    const parsedRequestId = hasRequestId ? Number(body.requestId) : null;
    if (hasRequestId && (!Number.isSafeInteger(parsedRequestId) || (parsedRequestId as number) <= 0)) {
      return res.status(400).json({ error: "requestId must be a request id" });
    }

    const [recipient] = await db.select({ accountStatus: users.accountStatus }).from(users).where(eq(users.id, receiverId)).limit(1);
    if (!recipient || !accountIsPubliclyVisible(recipient)) {
      return res.status(404).json({ error: "User not found" });
    }
    // The same answer whoever blocked whom, so a block does not reveal itself.
    if (await usersAreBlocked(req.user.id, receiverId)) {
      return res.status(403).json({ code: "MESSAGING_UNAVAILABLE", error: "You can't message this user." });
    }

    const [message] = await db
      .insert(messages)
      .values({
        senderId: req.user.id,
        receiverId,
        content,
        requestId: parsedRequestId,
      })
      .returning();

    // Auto-unarchive: if this message belongs to a completed/cancelled/declined thread,
    // record the unarchive timestamp so the thread resurfaces in the active inbox.
    if (parsedRequestId) {
      const ARCHIVED_STATUSES = ["COMPLETED", "COMPLETED_EARLY", "CANCELLED", "DECLINED"];
      const [reqRow] = await db
        .select({ status: itemRequests.status })
        .from(itemRequests)
        .where(eq(itemRequests.id, parsedRequestId));
      if (reqRow && ARCHIVED_STATUSES.includes(reqRow.status)) {
        await db
          .update(itemRequests)
          .set({ unarchivedAt: new Date() })
          .where(eq(itemRequests.id, parsedRequestId));
      }
    }

    // Push to recipient in real-time if they are connected via WebSocket
    sendFrame(receiverId, { type: "new_message", message });

    // Native push notification so the message arrives even when the app is closed
    sendPushToUser(receiverId, {
      title: "New Message",
      body: content.length > 120 ? content.slice(0, 120) + "…" : content,
      data: { screen: "chat", chatUserId: req.user.id },
    }, "messages").catch(() => {});

    return res.status(201).json(message);
  });

  app.get("/api/messages/:userId", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const partnerId = parseInt(req.params.userId);
    const requestId = req.query.requestId ? parseInt(req.query.requestId as string) : null;

    const pairCondition = or(
      and(
        eq(messages.senderId, req.user.id),
        eq(messages.receiverId, partnerId),
      ),
      and(
        eq(messages.senderId, partnerId),
        eq(messages.receiverId, req.user.id),
      ),
    );

    let whereClause;
    if (requestId) {
      // Show only messages for this specific request
      whereClause = and(pairCondition, eq(messages.requestId, requestId));
    } else {
      // No request context — show messages with no requestId (pure chat)
      whereClause = and(pairCondition, sql`${messages.requestId} IS NULL`);
    }

    const chatMessages = await db
      .select()
      .from(messages)
      .where(and(whereClause, sql`NOT (${messages.messageType} = 'text' AND ${blockedBetweenSql(req.user.id, partnerId)})`, isNull(messages.hiddenAt)))
      .orderBy(messages.createdAt);

    res.json(chatMessages);
  });

  // ── Reports. A user flags a profile, listing, message, review or wishlist post; moderators work the queue. ──
  app.post("/api/reports", csrfProtection, reportLimiter, async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const body = req.body ?? {};
    const result = await createReport({
      reporterId: req.user.id,
      targetType: body.targetType,
      targetId: body.targetId,
      reason: body.reason,
      details: body.details,
      onCreated: (report) => announceReport(report),
    });
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.status(result.report.alreadyReported ? 200 : 201).json({ id: result.report.id, status: result.report.status, alreadyReported: result.report.alreadyReported });
  });

  app.get("/api/admin/reports", requireAdmin, async (req, res) => {
    try {
      return res.json(await listReports({ status: req.query.status, page: req.query.page }));
    } catch (err) {
      console.error("Admin reports error:", err);
      return res.status(500).json({ message: "Failed to fetch reports" });
    }
  });

  app.post("/api/admin/reports/:id/resolve", requireAdmin, csrfProtection, async (req, res) => {
    try {
      const reportId = Number.parseInt(String(req.params.id), 10);
      if (!Number.isSafeInteger(reportId)) return res.status(400).json({ message: "Invalid report id" });
      const { action, note } = (req.body ?? {}) as { action?: unknown; note?: unknown };
      const result = await resolveReport({ adminId: (req.user as { id: number }).id, reportId, action, note });
      if (!result.ok) return res.status(result.status).json({ message: result.error });
      return res.json({ success: true, resolvedReportIds: result.resolvedReportIds });
    } catch (err) {
      console.error("Admin resolve report error:", err);
      return res.status(500).json({ message: "Failed to resolve report" });
    }
  });

  // ── Blocks. Either side's block hides each from the other everywhere (see content-visibility.ts). ──
  app.get("/api/blocks", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const rows = await listBlockedUsers(req.user.id);
    return res.json(rows.map((row) => ({
      userId: row.id,
      username: publicUsername(row) ?? "Member",
      displayName: row.displayName,
      profilePhoto: row.profilePhoto,
      blockedAt: row.blockedAt,
    })));
  });

  app.post("/api/blocks/:userId", csrfProtection, async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const result = await blockUser(req.user.id, Number.parseInt(String(req.params.userId), 10));
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.status(result.alreadyBlocked ? 200 : 201).json({ blocked: true });
  });

  app.delete("/api/blocks/:userId", csrfProtection, async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const result = await unblockUser(req.user.id, Number.parseInt(String(req.params.userId), 10));
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.json({ blocked: false });
  });

  app.post("/api/messages/mark-read/:partnerId", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const partnerId = parseInt(req.params.partnerId);
    if (isNaN(partnerId)) {
      return res.status(400).json({ error: "Invalid partner ID" });
    }

    const requestId = req.body?.requestId ? parseInt(req.body.requestId) : null;

    try {
      const baseWhere = and(
        eq(messages.senderId, partnerId),
        eq(messages.receiverId, req.user.id),
        eq(messages.isRead, false)
      );
      // If a requestId is provided, scope to that thread only
      const whereClause = requestId
        ? and(baseWhere, eq(messages.requestId, requestId))
        : baseWhere;

      await db.update(messages).set({ isRead: true }).where(whereClause);
      // Request notifications and inbox activity describe the same lifecycle
      // event. Opening a request thread should clear both alerts together.
      if (requestId) {
        await db
          .update(notifications)
          .set({ isRead: true })
          .where(
            and(
              eq(notifications.userId, req.user.id),
              eq(notifications.requestId, requestId),
              eq(notifications.isRead, false),
            ),
          );
      }
      res.json({ success: true });
    } catch (error) {
      console.error("Error marking messages as read:", error);
      res.status(500).json({ error: "Failed to mark messages as read" });
    }
  });

  // Public profile for any user (for chat headers, trust info)
  app.use("/api/users", publicUserGuard());

  app.get("/api/users/:id/public-profile", async (req, res) => {
    const targetId = parseInt(req.params.id, 10);
    if (isNaN(targetId)) return res.status(400).json({ error: "Invalid user id" });

    const [userRow] = await db
      .select({
        id: users.id,
        username: users.username,
        handle: users.handle,
        displayName: users.displayName,
        profilePhoto: users.profilePhoto,
        isVerified: users.isVerified,
        trustScore: users.trustScore,
        lastActiveAt: users.lastActiveAt,
        bio: users.bio,
        location: users.location,
        createdAt: users.createdAt,
        authProvider: users.authProvider,
        cardId: users.stripePaymentMethodId,
        cardExpMonth: users.paymentMethodExpMonth,
        cardExpYear: users.paymentMethodExpYear,
      })
      .from(users)
      .where(eq(users.id, targetId));

    if (!userRow) return res.status(404).json({ error: "User not found" });
    const { authProvider: _authProvider, cardId, cardExpMonth, cardExpYear, ...userFields } = userRow;
    // The badge means a usable card on file: one past its expiry month already shows none, before the daily sweep clears the stored flag.
    const user = { ...userFields, isVerified: userFields.isVerified === true && cardIsUsable({ stripePaymentMethodId: cardId, expMonth: cardExpMonth, expYear: cardExpYear }), username: publicUsername(userRow) };

    // Run all stats queries in parallel
    const [
      reviews,
      completedSharesResult,
      completedBorrows,
      uniqueSenders,
      uniqueRecipients,
      issuesResult,
      activeStatus,
      responseTime,
      referralCountResult,
      lateTaggedTransactions,
      last10ReviewsReceived,
    ] = await Promise.all([
      db.select({ rating: userReviews.rating }).from(userReviews).where(and(eq(userReviews.reviewedUserId, targetId), reviewVisibleSql((req.user as any)?.id))),
      db.select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(itemRequests.itemId, items.id))
        .where(and(
          or(eq(itemRequests.requesterId, targetId), sql`${items.ownerId} = ${targetId}`),
          or(eq(itemRequests.status, 'COMPLETED'), eq(itemRequests.status, 'COMPLETED_EARLY'))
        )),
      // Include id so we can cross-reference with late_return review tags
      db.select({ id: itemRequests.id, returnConfirmedAt: itemRequests.returnConfirmedAt, endDate: itemRequests.endDate })
        .from(itemRequests)
        .where(and(
          eq(itemRequests.requesterId, targetId),
          or(eq(itemRequests.status, 'COMPLETED'), eq(itemRequests.status, 'COMPLETED_EARLY')),
          isNotNull(itemRequests.endDate),
          isNotNull(itemRequests.returnConfirmedAt),
        )),
      db.selectDistinct({ senderId: messages.senderId }).from(messages).where(eq(messages.receiverId, targetId)),
      db.selectDistinct({ receiverId: messages.receiverId }).from(messages).where(eq(messages.senderId, targetId)),
      db.select({ count: sql<number>`count(*)` })
        .from(rentalReturns)
        .where(and(
          or(eq(rentalReturns.renterId, targetId), eq(rentalReturns.ownerId, targetId)),
          or(eq(rentalReturns.status, 'DAMAGED'), eq(rentalReturns.status, 'LOST'))
        )),
      computeActiveStatusFromDb(targetId, user.lastActiveAt ?? null),
      computeResponseTime(targetId),
      db.select({ count: sql<number>`count(*)` }).from(referrals).where(and(eq(referrals.referrerId, targetId), inArray(referrals.rewardOutcome, COUNTED_OUTCOMES))),
      // Transactions where a late_return tag was left for this user as borrower
      db.select({ transactionId: userReviews.transactionId })
        .from(userReviews)
        .where(and(
          eq(userReviews.reviewedUserId, targetId),
          reviewVisibleSql((req.user as any)?.id),
          sql`'late_return' = ANY(${userReviews.feedbackTags})`,
          isNotNull(userReviews.transactionId),
        )),
      // Last 10 reviews received — for "Frequently late" flag
      db.select({ feedbackTags: userReviews.feedbackTags })
        .from(userReviews)
        .where(and(eq(userReviews.reviewedUserId, targetId), reviewVisibleSql((req.user as any)?.id)))
        .orderBy(desc(userReviews.createdAt))
        .limit(10),
    ]);

    const reviewCount = reviews.length;
    const averageRating = reviewCount > 0
      ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / reviewCount) * 10) / 10
      : null;
    const completedShares = Number(completedSharesResult[0]?.count ?? 0);
    const referralCount = Number(referralCountResult[0]?.count ?? 0);

    // On-time return rate (as borrower)
    // A borrow is considered late if the date was overdue OR a reviewer left a late_return tag
    const lateTaggedIds = new Set(lateTaggedTransactions.map(r => r.transactionId).filter(Boolean));
    let onTimeReturnRate: number | null = null;
    if (completedBorrows.length > 0) {
      const onTime = completedBorrows.filter(r =>
        r.returnConfirmedAt! <= r.endDate! && !lateTaggedIds.has(r.id)
      ).length;
      onTimeReturnRate = Math.round((onTime / completedBorrows.length) * 100);
    }

    // "Frequently late" flag: 3+ late_return tags in the last 10 reviews received
    const frequentlyLate = last10ReviewsReceived.filter(r =>
      Array.isArray(r.feedbackTags) && r.feedbackTags.includes('late_return')
    ).length >= 3;

    // Reply rate
    const senderSet = new Set(uniqueSenders.map(s => s.senderId));
    const recipientSet = new Set(uniqueRecipients.map(r => r.receiverId));
    const repliedCount = [...senderSet].filter(id => recipientSet.has(id)).length;
    const replyRate = senderSet.size > 0 ? Math.round((repliedCount / senderSet.size) * 100) : null;

    const issuesCount = Number(issuesResult[0]?.count ?? 0);

    res.json({
      ...user,
      reviewCount,
      averageRating,
      completedShares,
      referralCount,
      onTimeReturnRate,
      frequentlyLate,
      replyRate,
      issuesCount,
      activeStatus,
      responseTime,
    });
  });

  // Unified inbox: one entry per item request, sorted by most recent activity.
  // ?archived=true returns completed/cancelled/declined threads; default returns active ones.
  app.get("/api/inbox", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const userId = req.user.id;
    const showArchived = req.query.archived === "true";

    try {
      await expireDueRequestsForUser(userId, requestExpiryDeps, currentTime());
    } catch (error) {
      console.error("[request-expiry] read-time expiry check failed:", error);
    }

    // Statuses considered "archived" (transaction done — read-only history)
    const ARCHIVED_STATUSES = ["COMPLETED", "COMPLETED_EARLY", "CANCELLED", "DECLINED"];
    // An expired request's chat stays active this long after expiry or its last message.
    const EXPIRED_CHAT_ACTIVE_MS = 7 * 24 * 60 * 60 * 1000;


    // --- Gather all item requests involving this user ---
    const allRequests = await db
      .select({
        id: itemRequests.id,
        requesterId: itemRequests.requesterId,
        ownerId: items.ownerId,
        itemName: items.name,
        itemId: itemRequests.itemId,
        itemPhotos: items.photos,
        requestType: itemRequests.requestType,
        status: itemRequests.status,
        negotiationStatus: itemRequests.negotiationStatus,
        unarchivedAt: itemRequests.unarchivedAt,
        expiredAt: itemRequests.expiredAt,
        createdAt: itemRequests.createdAt,
        endDate: itemRequests.endDate,
        returnDeadlineAt: itemRequests.returnDeadlineAt,
        counterProposedBy: itemRequests.counterProposedBy,
        ownerConfirmedHandoff: itemRequests.ownerConfirmedHandoff,
        borrowerConfirmedHandoff: itemRequests.borrowerConfirmedHandoff,
        handoffConfirmDeadline: itemRequests.handoffConfirmDeadline,
        returnConfirmedAt: itemRequests.returnConfirmedAt,
        actualReturnAt: itemRequests.actualReturnAt,
        ownerConfirmedReturnAt: itemRequests.ownerConfirmedReturnAt,
        depositReleasedAt: itemRequests.depositReleasedAt,
        handoffConfirmedAt: itemRequests.handoffConfirmedAt,
        actualHandoffAt: itemRequests.actualHandoffAt,
        depositMethod: itemRequests.depositMethod,
        depositPaymentIntentId: itemRequests.depositPaymentIntentId,
      })
      .from(itemRequests)
      .innerJoin(items, eq(itemRequests.itemId, items.id))
      .where(
        or(
          eq(itemRequests.requesterId, userId),
          sql`${items.ownerId} = ${userId}`
        )
      )
      .orderBy(desc(itemRequests.createdAt));

    const pendingExtensions = await pendingExtensionRequestIds(allRequests.map((r) => r.id));
    const reviewedIds = await reviewedRequestIds(userId, allRequests.map((r) => r.id));
    const pinEnteredIds = await returnPinEnteredRequestIds(allRequests.map((r) => r.id));
    const laneNow = currentTime();

    if (allRequests.length === 0) {
      return res.json([]);
    }

    // Batch-fetch messages for ALL requests so we can compute effective archive status
    const allReqIds = allRequests.map(r => r.id);
    const allThreadMessages = allReqIds.length > 0
      ? await db
          .select({
            id: messages.id,
            senderId: messages.senderId,
            receiverId: messages.receiverId,
            content: messages.content,
            isRead: messages.isRead,
            createdAt: messages.createdAt,
            messageType: messages.messageType,
            metadata: messages.metadata,
            requestId: messages.requestId,
          })
          .from(messages)
          .where(
            and(
              or(eq(messages.senderId, userId), eq(messages.receiverId, userId)),
              sql`${messages.requestId} = ANY(ARRAY[${sql.raw(allReqIds.join(','))}]::int[])`,
              isNull(messages.hiddenAt),
              // Text across a block is hidden for both sides (same rule as /api/conversations); system events stay.
              sql`NOT (${messages.messageType} = 'text' AND ${blockedBetweenSql(messages.senderId, messages.receiverId)})`,
            )
          )
          .orderBy(desc(messages.createdAt))
      : [];

    // A request notification is also inbox activity. Some request flows already
    // write a chat lifecycle event, while scheduled/system flows only create a
    // notification. Reading notification rows here ensures every request-linked
    // bell alert appears as an unread inbox alert without duplicating messages.
    const allRequestNotifications = allReqIds.length > 0
      ? await db
          .select({
            requestId: notifications.requestId,
            title: notifications.title,
            message: notifications.message,
            isRead: notifications.isRead,
            createdAt: notifications.createdAt,
          })
          .from(notifications)
          .where(
            and(
              eq(notifications.userId, userId),
              sql`${notifications.requestId} = ANY(ARRAY[${sql.raw(allReqIds.join(','))}]::int[])`,
            ),
          )
          .orderBy(desc(notifications.createdAt))
      : [];

    // Build per-request message map (covers all requests so we can use unread for archive decisions)
    const reqMsgMap = new Map<number, { lastMsg: string; lastTime: Date; unread: number; lastSenderId: number; lastType: string | null; lastMeta: Record<string, unknown> | null }>();
    for (const msg of allThreadMessages) {
      const rid = msg.requestId!;
      if (!reqMsgMap.has(rid)) {
        const unread = allThreadMessages.filter(
          m => m.requestId === rid && m.senderId !== userId && m.receiverId === userId && !m.isRead
        ).length;
        reqMsgMap.set(rid, {
          lastMsg: msg.content,
          lastTime: msg.createdAt!,
          unread,
          lastSenderId: msg.senderId,
          lastType: msg.messageType ?? null,
          lastMeta: (msg.metadata as Record<string, unknown> | null) ?? null,
        });
      }
    }

    const reqNotificationMap = new Map<number, { lastMsg: string; lastTime: Date; unread: number }>();
    for (const notification of allRequestNotifications) {
      if (!notification.requestId) continue;
      const notificationTime = notification.createdAt ?? new Date(0);
      const existing = reqNotificationMap.get(notification.requestId);
      if (!existing) {
        reqNotificationMap.set(notification.requestId, {
          lastMsg: notification.message || notification.title,
          lastTime: notificationTime,
          unread: notification.isRead ? 0 : 1,
        });
      } else if (!notification.isRead) {
        existing.unread += 1;
      }
    }

    // Avoid double-counting actions that already have both a lifecycle message
    // and a bell notification, while still surfacing notification-only events.
    const threadUnreadCount = (requestId: number) =>
      Math.max(
        reqMsgMap.get(requestId)?.unread ?? 0,
        reqNotificationMap.get(requestId)?.unread ?? 0,
      );

    // Determine effective archive status for each request.
    // A status-archived thread surfaces in the active inbox while it has unread messages.
    // Once all messages are read, it re-archives immediately.
    const isEffectivelyArchived = (
      r: { id: number; status: string; unarchivedAt: Date | null; expiredAt: Date | null },
      unread: number,
    ): boolean => {
      if (r.status === "EXPIRED") {
        // Auto-archives 7 days after expiry with no new messages; any new message
        // (which moves lastTime forward) brings the chat back into the active inbox.
        const lastActivityMs = Math.max(
          r.expiredAt?.getTime() ?? 0,
          reqMsgMap.get(r.id)?.lastTime.getTime() ?? 0,
        );
        return currentTime().getTime() - lastActivityMs > EXPIRED_CHAT_ACTIVE_MS;
      }
      if (!ARCHIVED_STATUSES.includes(r.status)) return false;
      if (!r.unarchivedAt) return true;
      return unread === 0; // re-archive as soon as all messages are read
    };

    // Now filter to the requested bucket
    const filteredRequests = allRequests.filter(r => {
      const unread = threadUnreadCount(r.id);
      const archived = isEffectivelyArchived(r, unread);
      return showArchived ? archived : !archived;
    });

    if (filteredRequests.length === 0) {
      return res.json([]);
    }

    // Collect unique partner IDs
    const partnerIdsSet = new Set<number>();
    for (const r of filteredRequests) {
      const pid = r.requesterId === userId ? r.ownerId : r.requesterId;
      if (pid !== null) partnerIdsSet.add(pid);
    }
    const partnerIds = Array.from(partnerIdsSet);

    // Fetch partner user details
    const partnerDetails = partnerIds.length > 0
      ? await db
          .select({
            id: users.id,
            username: users.username,
            handle: users.handle,
            displayName: users.displayName,
            profilePhoto: users.profilePhoto,
            isVerified: users.isVerified,
            lastActiveAt: users.lastActiveAt,
          })
          .from(users)
          .where(sql`${users.id} = ANY(ARRAY[${sql.raw(partnerIds.join(','))}]::int[])`)
      : [];
    const partnerMap = new Map(partnerDetails.map(u => [u.id, u]));

    // Compute active status + response times (parallel)
    const partnerStatResults = await Promise.all(
      partnerIds.map(async (pid) => {
        const partner = partnerMap.get(pid);
        const [activeStatus, responseTime] = await Promise.all([
          computeActiveStatusFromDb(pid, partner?.lastActiveAt ?? null),
          computeResponseTime(pid),
        ]);
        return { pid, activeStatus, responseTime };
      })
    );
    const partnerActiveStatusMap = new Map(partnerStatResults.map(r => [r.pid, r.activeStatus]));
    const partnerResponseTimeMap = new Map(partnerStatResults.map(r => [r.pid, r.responseTime]));

    // Build one inbox entry per request
    const inboxItems = filteredRequests.map((reqData) => {
      const partnerId: number = reqData.requesterId === userId ? reqData.ownerId! : reqData.requesterId;
      const partner = partnerMap.get(partnerId);
      const msgData = reqMsgMap.get(reqData.id);
      const notificationData = reqNotificationMap.get(reqData.id);

      const msgTime = msgData?.lastTime ? new Date(msgData.lastTime) : null;
      const notificationTime = notificationData?.lastTime
        ? new Date(notificationData.lastTime)
        : null;
      const reqTime = reqData.createdAt ? new Date(reqData.createdAt) : new Date(0);

      let lastActivityTime: Date;
      let preview: string;
      let previewType: "message" | "request";
      let previewSentByMe: boolean | null;
      // The last message is a request event ("request_cancelled"): its text is a code the app words itself, so it says which event.
      let previewEventType: string | null = null;
      let previewEventMeta: Record<string, unknown> | null = null;

      // The preview line always shows the most recent message inside the chat.
      if (msgTime && msgTime >= reqTime) {
        lastActivityTime =
          notificationTime && notificationTime > msgTime ? notificationTime : msgTime;
        previewType = "message";
        preview = msgData!.lastMsg;
        previewSentByMe = msgData!.lastSenderId === userId;
        if (msgData!.lastType === "event") {
          // The apps word an event like its chat stamp from its type; an event with no type is "unknown" (they show a generic line). The
          // text itself is kept only when it is prose (a claim's own copy): a code such as "request_cancelled" is never a preview.
          const meta = msgData!.lastMeta ?? {};
          previewEventType = typeof meta.eventType === "string" && meta.eventType ? meta.eventType : "unknown";
          previewEventMeta = inboxEventMeta(meta);
          if (isRawEventCode(preview)) preview = INBOX_EVENT_FALLBACK;
        }
      } else {
        // Notifications never appear inside the chat, so they never become the preview.
        lastActivityTime =
          notificationTime && notificationTime > reqTime ? notificationTime : reqTime;
        previewType = "request";
        preview = `${reqData.requestType} · ${reqData.status}`;
        previewSentByMe = null;
      }

      return {
        requestId: reqData.id,
        partnerId,
        partnerUsername: partner?.username || "Unknown",
        partnerHandle: partner?.handle || null,
        partnerDisplayName: partner?.displayName || null,
        partnerPhoto: partner?.profilePhoto || null,
        partnerIsVerified: partner?.isVerified || false,
        partnerLastActiveAt: partner?.lastActiveAt || null,
        partnerActiveStatus: partnerActiveStatusMap.get(partnerId) || null,
        partnerResponseTime: partnerResponseTimeMap.get(partnerId) || null,
        lastActivityTime,
        preview,
        previewType,
        previewSentByMe,
        previewEventType,
        previewEventMeta,
        unreadCount: threadUnreadCount(reqData.id),
        requestType: reqData.requestType,
        requestStatus: reqData.status,
        requestNegotiationStatus: reqData.negotiationStatus || null,
        itemName: reqData.itemName,
        itemId: reqData.itemId,
        itemPhoto: (reqData.itemPhotos as string[] | null)?.[0] ?? null,
        iAmRequester: reqData.requesterId === userId,
        isArchived: isEffectivelyArchived(reqData, threadUnreadCount(reqData.id)),
        lane: classifyRequestLane(
          {
            ...reqData,
            completedAt: deriveCompletedAt(reqData),
            reviewedByViewer: reviewedIds.has(reqData.id),
            pendingExtension: pendingExtensions.has(reqData.id),
            pinRefundPending: pinEnteredIds.has(reqData.id) && reqData.depositMethod !== "in_person" && !!reqData.depositPaymentIntentId,
          },
          userId,
          publicName(partner) ?? "the other person",
          laneNow,
        ),
      };
    });

    // Sort by most recent activity (newest first)
    inboxItems.sort((a, b) => b.lastActivityTime.getTime() - a.lastActivityTime.getTime());

    res.json(inboxItems);
  });

  // Get all conversations for the current user
  app.get("/api/conversations", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    // Get all messages involving the current user
    // Use explicit column selection to avoid issues with jsonb columns in wildcard select
    const allMessages = await db
      .select({
        id: messages.id,
        senderId: messages.senderId,
        receiverId: messages.receiverId,
        content: messages.content,
        isRead: messages.isRead,
        createdAt: messages.createdAt,
        messageType: messages.messageType,
      })
      .from(messages)
      .where(
        and(
          or(
            eq(messages.senderId, req.user.id),
            eq(messages.receiverId, req.user.id)
          ),
          // Text across a block is hidden for both sides; system events of a request still in flight stay.
          sql`NOT (${messages.messageType} = 'text' AND ${blockedBetweenSql(messages.senderId, messages.receiverId)})`,
          isNull(messages.hiddenAt),
        )
      )
      .orderBy(desc(messages.createdAt));

    // Group by conversation partner
    const conversationMap = new Map<number, {
      lastMessage: string;
      lastMessageTime: Date;
      unreadCount: number;
    }>();

    for (const msg of allMessages) {
      const partnerId = msg.senderId === req.user.id ? msg.receiverId : msg.senderId;
      
      if (!conversationMap.has(partnerId)) {
        const unread = allMessages.filter(
          m => m.senderId === partnerId && m.receiverId === req.user.id && !m.isRead
        ).length;

        conversationMap.set(partnerId, {
          lastMessage: msg.content,
          lastMessageTime: msg.createdAt!,
          unreadCount: unread,
        });
      }
    }

    // Get user details and transaction types for each conversation
    const conversations = await Promise.all(
      Array.from(conversationMap.entries()).map(async ([partnerId, data]) => {
        // Get user details
        const [otherUser] = await db
          .select({
            id: users.id,
            username: users.username,
            handle: users.handle,
            displayName: users.displayName,
            authProvider: users.authProvider,
          })
          .from(users)
          .where(eq(users.id, partnerId));

        // Try to find related item request to determine transaction type
        const relatedRequests = await db
          .select({
            requestType: itemRequests.requestType,
            itemName: items.name,
          })
          .from(itemRequests)
          .innerJoin(items, eq(itemRequests.itemId, items.id))
          .where(
            or(
              and(
                eq(itemRequests.requesterId, partnerId),
                eq(items.ownerId, req.user.id)
              ),
              and(
                eq(itemRequests.requesterId, req.user.id),
                eq(items.ownerId, partnerId)
              )
            )
          )
          .orderBy(desc(itemRequests.createdAt))
          .limit(1);

        return {
          userId: partnerId,
          username: (otherUser && publicUsername(otherUser)) || 'Unknown',
          lastMessage: data.lastMessage,
          lastMessageTime: data.lastMessageTime,
          unreadCount: data.unreadCount,
          transactionType: relatedRequests[0]?.requestType || null,
          itemName: relatedRequests[0]?.itemName || null,
        };
      })
    );

    // Sort by most recent message
    conversations.sort((a, b) => 
      new Date(b.lastMessageTime).getTime() - new Date(a.lastMessageTime).getTime()
    );

    res.json(conversations);
  });

  // ShareCoins transaction endpoints
  app.get("/api/transactions", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const transactions = await db
      .select()
      .from(shareCoinsTransactions)
      .where(eq(shareCoinsTransactions.userId, req.user.id))
      .orderBy(desc(shareCoinsTransactions.createdAt));

    res.json(transactions);
  });

  // Game reward endpoint
  app.post("/api/transactions/game-reward", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const { amount, gameType } = req.body;

    // Insert the ShareCoins transaction
    await db.insert(shareCoinsTransactions).values({
      userId: req.user.id,
      amount: amount.toString(),
      description: `Earned from playing ${gameType} game`,
      transactionType: "EARNED",
    });

    // Update user's ShareCoins balance
    await db
      .update(users)
      .set({
        shareCoins: sql`share_coins + ${amount}`,
      })
      .where(eq(users.id, req.user.id));

    res.status(201).json({ success: true });
  });

  // Sponsored Games endpoints
  app.get("/api/games/sponsored", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const games = await db
      .select()
      .from(sponsoredGames)
      .where(eq(sponsoredGames.isActive, true));

    res.json(games);
  });

  // Offer eligibility status — checks transaction unlock, daily cap, monthly cap
  app.get("/api/games/offer-status", async (req: any, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });

    const userId = req.user.id;
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    // Check if user has at least 1 completed transaction
    const [{ txCount }] = await db
      .select({ txCount: sql<number>`COUNT(*)` })
      .from(itemRequests)
      .where(and(
        eq(itemRequests.requesterId, userId),
        inArray(itemRequests.status, ["ACTIVE", "RETURNED", "COMPLETED"]),
      ));
    const hasCompletedTransaction = Number(txCount) > 0;

    // Count SC earned from games today
    const [{ dailyClaimed }] = await db
      .select({ dailyClaimed: sql<number>`COALESCE(SUM(reward_amount), 0)` })
      .from(gameSessions)
      .where(and(
        eq(gameSessions.userId, userId),
        eq(gameSessions.status, "completed"),
        sql`completed_at >= ${startOfDay}`,
      ));

    // Count SC earned from games this month
    const [{ monthlyClaimed }] = await db
      .select({ monthlyClaimed: sql<number>`COALESCE(SUM(reward_amount), 0)` })
      .from(gameSessions)
      .where(and(
        eq(gameSessions.userId, userId),
        eq(gameSessions.status, "completed"),
        sql`completed_at >= ${startOfMonth}`,
      ));

    const DAILY_MAX = 1;
    const MONTHLY_MAX = 20;
    const dailyLimitReached = Number(dailyClaimed) >= DAILY_MAX;
    const monthlyLimitReached = Number(monthlyClaimed) >= MONTHLY_MAX;

    res.json({
      hasCompletedTransaction,
      dailyClaimed: Number(dailyClaimed),
      dailyMax: DAILY_MAX,
      dailyLimitReached,
      monthlyClaimed: Number(monthlyClaimed),
      monthlyMax: MONTHLY_MAX,
      monthlyLimitReached,
      canClaim: hasCompletedTransaction && !dailyLimitReached && !monthlyLimitReached,
    });
  });

  app.post("/api/games/:gameId/start-session", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const gameId = parseInt(req.params.gameId);
    const [game] = await db
      .select()
      .from(sponsoredGames)
      .where(eq(sponsoredGames.id, gameId))
      .limit(1);

    if (!game) {
      return res.status(404).send("Game not found");
    }

    const [session] = await db
      .insert(gameSessions)
      .values({
        userId: req.user.id,
        gameId: gameId,
        status: "started",
      })
      .returning();

    res.status(201).json(session);
  });

  // Game session completion endpoint — enforces daily (1 SC) and monthly (20 SC) caps
  app.post("/api/games/:gameId/complete-session", async (req: any, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });

    const userId = req.user.id;
    const gameId = parseInt(req.params.gameId);
    const { score, sessionId } = req.body;

    // Require at least 1 completed transaction to earn from offers
    const [{ txCount }] = await db
      .select({ txCount: sql<number>`COUNT(*)` })
      .from(itemRequests)
      .where(and(
        eq(itemRequests.requesterId, userId),
        inArray(itemRequests.status, ["ACTIVE", "RETURNED", "COMPLETED"]),
      ));
    if (Number(txCount) === 0) {
      return res.status(403).json({
        error: "Complete your first transaction to unlock ShareCoin rewards from sponsored offers.",
        code: "TRANSACTION_REQUIRED",
      });
    }

    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    // Daily cap: 1 SC per day
    const [{ dailyClaimed }] = await db
      .select({ dailyClaimed: sql<number>`COALESCE(SUM(reward_amount), 0)` })
      .from(gameSessions)
      .where(and(
        eq(gameSessions.userId, userId),
        eq(gameSessions.status, "completed"),
        sql`completed_at >= ${startOfDay}`,
      ));
    if (Number(dailyClaimed) >= 1) {
      return res.status(429).json({
        error: "You've already claimed your daily ShareCoin reward. Check back tomorrow.",
        code: "DAILY_LIMIT_REACHED",
      });
    }

    // Monthly cap: 20 SC per month
    const [{ monthlyClaimed }] = await db
      .select({ monthlyClaimed: sql<number>`COALESCE(SUM(reward_amount), 0)` })
      .from(gameSessions)
      .where(and(
        eq(gameSessions.userId, userId),
        eq(gameSessions.status, "completed"),
        sql`completed_at >= ${startOfMonth}`,
      ));
    if (Number(monthlyClaimed) >= 20) {
      return res.status(429).json({
        error: "You've reached your monthly limit of 20 ShareCoins from sponsored offers.",
        code: "MONTHLY_LIMIT_REACHED",
      });
    }

    // Find the game and validate
    const [game] = await db
      .select()
      .from(sponsoredGames)
      .where(eq(sponsoredGames.id, gameId))
      .limit(1);

    if (!game) {
      return res.status(404).json({ error: "Offer not found" });
    }

    // Award exactly 1 SC regardless of game.rewardAmount (standardised reward)
    const REWARD = 1;

    const [session] = await db
      .update(gameSessions)
      .set({
        completedAt: now,
        score: score || null,
        rewardAmount: REWARD.toString(),
        status: "completed",
      })
      .where(eq(gameSessions.id, parseInt(sessionId)))
      .returning();

    await db.insert(shareCoinsTransactions).values({
      userId,
      amount: REWARD.toString(),
      description: `Sponsored offer: ${game.name}`,
      transactionType: "EARNED",
    });

    await db
      .update(users)
      .set({ shareCoins: sql`share_coins + ${REWARD}` })
      .where(eq(users.id, userId));

    res.json({ success: true, reward: REWARD });
  });

  // Get all challenges
  app.get("/api/challenges", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const challenges = await db
      .select()
      .from(communityChallenges)
      .orderBy(desc(communityChallenges.startDate));

    res.json(challenges);
  });

  // Get participants for a challenge
  app.get("/api/challenges/participants/:challengeId", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const challengeId = parseInt(req.params.challengeId);

    const participants = await db
      .select({
        userId: challengeParticipants.userId,
        username: users.username,
        handle: users.handle,
        currentScore: challengeParticipants.currentScore,
        currentRank: challengeParticipants.currentRank,
      })
      .from(challengeParticipants)
      .innerJoin(users, eq(users.id, challengeParticipants.userId))
      .where(eq(challengeParticipants.challengeId, challengeId))
      .orderBy(desc(challengeParticipants.currentScore));

    res.json(participants);
  });

  // Join a challenge
  app.post("/api/challenges/:challengeId/join", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const challengeId = parseInt(req.params.challengeId);

    // Check if challenge exists and is active
    const [challenge] = await db
      .select()
      .from(communityChallenges)
      .where(
        and(
          eq(communityChallenges.id, challengeId),
          eq(communityChallenges.status, "active"),
        ),
      )
      .limit(1);

    if (!challenge) {
      return res.status(404).send("Challenge not found or not active");
    }

    // Check if user is already participating
    const [existing] = await db
      .select()
      .from(challengeParticipants)
      .where(
        and(
          eq(challengeParticipants.challengeId, challengeId),
          eq(challengeParticipants.userId, req.user.id),
        ),
      )
      .limit(1);

    if (existing) {
      return res.status(400).send("Already participating in this challenge");
    }

    // Join the challenge
    const [participant] = await db
      .insert(challengeParticipants)
      .values({
        userId: req.user.id,
        challengeId: challengeId,
        currentScore: 0,
        currentRank: 0,
        rewardClaimed: false,
      })
      .returning();

    res.status(201).json(participant);
  });

  // Create item request
  app.post("/api/items/:itemId/request", requireEmailVerified, async (req: any, res) => {
    const itemId = parseInt(req.params.itemId);
    const { requestType, message, startDate, endDate, deliveryMethod, depositMethod, swapOfferedItemIds, swapRequestedItemIds } = req.body;

    if (rejectDisallowedText(res, { message })) return;

    if (requestType === "BORROW") {
      const period = validateBorrowPeriod(startDate, endDate);
      if (!period.valid) {
        return res.status(400).json({ error: period.error, code: period.code });
      }
    }

    // Every request type: the start day must not already be over.
    {
      const startCheck = validateStartDateNotPast(startDate, currentTime());
      if (!startCheck.valid) {
        return res.status(400).json({ error: startCheck.error, code: startCheck.code });
      }
    }

    // A rental is paid in the app, so it cannot ask for an in-person deposit.
    {
      const rejection = depositMethodRejection(requestType, depositMethod);
      if (rejection) return res.status(400).json(rejection);
    }

    // BORROW and RENT require full verification (email + ID + payment) of the requester.
    {
      const rejection = fullVerificationRejection(requestType, req.verificationLevel);
      if (rejection) return res.status(403).json(rejection);
    }

    // Free plan borrow limits (borrow-allowance.ts). A borrow counts against the monthly limit when it is ACCEPTED, not when
    // it is sent, so a request nobody answers never uses one up; sending only refuses a request that could not be accepted
    // because the month is already used up. At most 5 borrow requests may wait for an answer at once.
    if (requestType === "BORROW") {
      const blockedBorrow = await getBlockingOverdueBorrow(req.user.id);
      if (blockedBorrow) {
        return res.status(403).json(overdueBorrowRestrictionResponse(blockedBorrow));
      }

      const [borrowerRecord] = await db.select({ tier: users.subscriptionTier }).from(users).where(eq(users.id, req.user.id)).limit(1);
      if ((borrowerRecord?.tier || "free") === "free") {
        if (await monthlyAllowanceUsedUp(req.user.id)) return res.status(403).json(borrowLimitBody());
        if (await pendingBorrowCapReached(req.user.id)) return res.status(403).json(pendingBorrowLimitBody());
      }
    }

    // Validate deliveryMethod
    const validDeliveryMethods = ["in_person"];
    const validatedDeliveryMethod = validDeliveryMethods.includes(deliveryMethod) 
      ? deliveryMethod 
      : "in_person";

    // Validate depositMethod
    const validDepositMethods = ["in_app", "in_person"];
    const validatedDepositMethod = validDepositMethods.includes(depositMethod)
      ? depositMethod
      : "in_app";

    // Check if item exists and is available
    const [item] = await db
      .select()
      .from(items)
      .where(
        and(
          eq(items.id, itemId),
          eq(items.isAvailable, true),
          publiclyVisibleItem(req.user.id),
          // Check if the requested type is available
          or(
            and(eq(items.isLendable, true), eq(requestType, "BORROW")),
            and(eq(items.isRentable, true), eq(requestType, "RENT")),
            and(eq(items.isSwappable, true), eq(requestType, "SWAP")),
            and(eq(items.isGift, true), eq(requestType, "GIFT")),
          ),
        ),
      )
      .limit(1);

    if (!item) {
      return res
        .status(404)
        .send("Item not found or not available for this type of request");
    }

    // Prevent owners from requesting their own items
    if (item.ownerId === req.user.id) {
      return res.status(403).json({ error: "You cannot request your own item" });
    }

    // One pending request per person per item: the first has to be answered (or withdrawn) before another can be sent.
    {
      const [alreadyPending] = await db
        .select({ id: itemRequests.id })
        .from(itemRequests)
        .where(and(eq(itemRequests.itemId, itemId), eq(itemRequests.requesterId, req.user.id), eq(itemRequests.status, "PENDING")))
        .limit(1);
      if (alreadyPending) {
        return res.status(409).json({ error: DUPLICATE_PENDING_REQUEST_MESSAGE, code: DUPLICATE_PENDING_REQUEST_CODE, requestId: alreadyPending.id });
      }
    }

    // Cooldown check: block re-request if declined within 7 days and listing not updated since
    {
      const cooldownWindow = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const [recentDecline] = await db
        .select({ id: itemRequests.id, createdAt: itemRequests.createdAt })
        .from(itemRequests)
        .where(and(
          eq(itemRequests.itemId, itemId),
          eq(itemRequests.requesterId, req.user.id),
          eq(itemRequests.status, "DECLINED"),
          gte(itemRequests.createdAt, cooldownWindow)
        ))
        .orderBy(desc(itemRequests.createdAt))
        .limit(1);

      if (recentDecline) {
        const wasReset = item.updatedAt && item.updatedAt > recentDecline.createdAt;
        if (!wasReset) {
          const expiresAt = new Date(recentDecline.createdAt.getTime() + 7 * 24 * 60 * 60 * 1000);
          return res.status(429).json({
            error: "Your previous request was declined. Please wait before requesting again.",
            code: "COOLDOWN_ACTIVE",
            cooldownExpiresAt: expiresAt,
          });
        }
      }
    }

    // Prevent borrowing if Replacement Value is missing
    if (requestType === "BORROW" && !item.replacementValue) {
      return res
        .status(400)
        .send("This item cannot be borrowed because it does not have a Replacement Value set.");
    }

    // Prevent renting if Replacement Value is missing
    if (requestType === "RENT" && !item.replacementValue) {
      return res
        .status(400)
        .send("This item cannot be rented because it does not have a Replacement Value set.");
    }

    // Borrowing and renting are for items in Canada only, for now.
    if ((requestType === "BORROW" || requestType === "RENT") && !borrowRentAvailableIn(item.country)) {
      return res.status(400).json({ error: CANADA_ONLY_MESSAGE, code: CANADA_ONLY_CODE });
    }

    // Borrowing and renting are limited to items worth $2,000 or less (swaps and gifts are not).
    if ((requestType === "BORROW" || requestType === "RENT") && exceedsBorrowRentCap(item.replacementValue)) {
      return res.status(400).json({ error: BORROW_RENT_CAP_MESSAGE, code: "OVER_BORROW_RENT_CAP" });
    }

    // A borrow or rent request carries the borrower's acknowledgment of the maximum non-return charge, checked here and not only in the
    // form: the maximum is recorded on the request from this moment, and with it the borrower's agreement that their saved card may be
    // charged off-session, up to that maximum, if an approved claim for a non-returned item is above the deposit.
    let nonReturnTerms: { maxLiabilityAmount: string; maxLiabilityCurrency: string; replacementValueAcknowledgedAt: Date; offSessionConsentAt: Date } | null = null;
    if (requestType === "BORROW" || requestType === "RENT") {
      const [standing] = await db.select({ restrictedAt: users.borrowingRestrictedAt }).from(users).where(eq(users.id, req.user.id)).limit(1);
      if (standing?.restrictedAt) {
        return res.status(403).json({ error: "You can't send borrow or rent requests until an unpaid claim amount is resolved. Please contact support.", code: "BORROWING_RESTRICTED" });
      }
      // An in-person BORROW deposit is settled between the two people: the platform holds and charges nothing, so there is no maximum
      // charge to acknowledge and no off-session card consent to record. Rentals are always in-app (depositMethodRejection above).
      if (Number(item.replacementValue) > 0 && !(requestType === "BORROW" && validatedDepositMethod === "in_person")) {
        if (req.body.replacementValueAcknowledged !== true) {
          return res.status(400).json({
            error: "Please confirm the maximum charge if the item is not returned before sending this request.",
            code: "REPLACEMENT_VALUE_ACK_REQUIRED",
          });
        }
        const now = currentTime();
        nonReturnTerms = { maxLiabilityAmount: Number(item.replacementValue).toFixed(2), maxLiabilityCurrency: item.valuationCurrency || "CAD", replacementValueAcknowledgedAt: now, offSessionConsentAt: now };
      }
    }

    // ShareCoins: a borrow is paid by the requester; a swap's difference by whichever side's items are worth less. The
    // requester is checked only if they would pay (the Not Enough ShareCoins modal); if the owner would pay, the request
    // goes through and the owner's balance is never looked at here: they are checked when they accept.
    if (requestType === "BORROW" || requestType === "SWAP") {
      const quote = await quoteRequest({
        requestType, requesterId: req.user.id, ownerId: item.ownerId!, itemId: item.id, shareCoinPrice: item.shareCoinPrice,
        startDate, endDate,
        swapOfferedItemIds: Array.isArray(swapOfferedItemIds) ? swapOfferedItemIds.map(Number) : null,
        swapRequestedItemIds: Array.isArray(swapRequestedItemIds) ? swapRequestedItemIds.map(Number) : null,
      });
      const fundsBlock = await applyFundsGate({ actorId: req.user.id, quote, mode: "send" });
      if (fundsBlock) return res.status(fundsBlock.status).json(fundsBlock.body);
    }

    // Create the request. The one-pending-request check is repeated under a lock on (item, requester), so two taps at once
    // cannot both get in.
    const createdRequest = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${itemId}, ${req.user.id})`);
      const [alreadyPending] = await tx
        .select({ id: itemRequests.id })
        .from(itemRequests)
        .where(and(eq(itemRequests.itemId, itemId), eq(itemRequests.requesterId, req.user.id), eq(itemRequests.status, "PENDING")))
        .limit(1);
      if (alreadyPending) return null;
      const [row] = await tx
      .insert(itemRequests)
      .values({
        itemId,
        requesterId: req.user.id,
        requestType,
        message,
        startDate: startDate ? new Date(startDate) : null,
        endDate: endDate ? new Date(endDate) : null,
        status: "PENDING",
        deliveryMethod: validatedDeliveryMethod,
        depositMethod: validatedDepositMethod,
        deliveryConfirmed: false,
        ...(nonReturnTerms ?? {}),
        ...(requestType === "SWAP" && Array.isArray(swapOfferedItemIds) && swapOfferedItemIds.length > 0
          ? { swapOfferedItemIds: swapOfferedItemIds.map(Number) }
          : {}),
        ...(requestType === "SWAP" && Array.isArray(swapRequestedItemIds) && swapRequestedItemIds.length > 0
          ? { swapRequestedItemIds: swapRequestedItemIds.map(Number) }
          : {}),
      })
      .returning();
      return row;
    });
    if (!createdRequest) {
      return res.status(409).json({ error: DUPLICATE_PENDING_REQUEST_MESSAGE, code: DUPLICATE_PENDING_REQUEST_CODE });
    }
    const request = createdRequest;

    // Get requester info for notification
    const [requester] = await db
      .select({ username: users.username, displayName: users.displayName })
      .from(users)
      .where(eq(users.id, req.user.id))
      .limit(1);

    const requesterName = publicName(requester) || "Someone";
    const requestTypeLabel = requestType.charAt(0).toUpperCase() + requestType.slice(1).toLowerCase();

    // Open the inbox thread with party-specific system summaries. The owner
    // receives the sender's name and the requester sees a clear confirmation
    // without generating an unread message for either party.
    if (item.ownerId) {
      const itemShortName = item.name.length > 30 ? item.name.slice(0, 30) + "…" : item.name;
      await db.insert(messages).values([
        {
          content: `📬 You sent a ${requestTypeLabel.toLowerCase()} request for "${itemShortName}"`,
          senderId: req.user.id,
          receiverId: item.ownerId,
          requestId: request.id,
          messageType: "system",
          isRead: true,
          metadata: { visibleToUserId: req.user.id },
        },
        {
          content: `📬 ${requesterName} sent a ${requestTypeLabel.toLowerCase()} request for "${itemShortName}"`,
          senderId: req.user.id,
          receiverId: item.ownerId,
          requestId: request.id,
          messageType: "system",
          metadata: { visibleToUserId: item.ownerId },
        },
      ]);
    }

    // Send the requester's note into the inbox chat thread
    if (message && message.trim() && item.ownerId) {
      await db.insert(messages).values({
        content: message.trim(),
        senderId: req.user.id,
        receiverId: item.ownerId,
        requestId: request.id,
        messageType: "text",
      });
    }

    // Create notification for item owner
    if (item.ownerId) {
      await db.insert(notifications).values({
        userId: item.ownerId,
        type: "item_request",
        title: `New ${requestTypeLabel} Request`,
        message: `${requesterName} wants to ${requestType === "GIFT" ? "claim gift" : requestType.toLowerCase()} "${item.name.length > 22 ? item.name.slice(0, 22) + "…" : item.name}"`,
        itemId: item.id,
        requestId: request.id,
        isRead: false,
      });
      // Native push so the owner is alerted instantly even if the app is closed
      sendPushToUser(item.ownerId, {
        title: `New ${requestTypeLabel} Request`,
        body: `${requesterName} wants to ${requestType === "GIFT" ? "claim gift" : requestType.toLowerCase()} "${item.name.length > 22 ? item.name.slice(0, 22) + "…" : item.name}"`,
        data: { screen: "chat", chatUserId: req.user.id, requestId: request.id, itemId: item.id },
      }, "requests").catch(() => {});
    }

    res.status(201).json(request);
  });

  // Get item requests for a user (both as requester and owner)
  app.get("/api/requests", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    // Expiry is also checked on read, so a request past its cutoff is never shown as
    // still open just because no background job has run yet.
    try {
      await expireDueRequestsForUser(req.user.id, requestExpiryDeps, currentTime());
    } catch (error) {
      console.error("[request-expiry] read-time expiry check failed:", error);
    }

    const rawRows = await db
      .select({
        id: itemRequests.id,
        itemId: itemRequests.itemId,
        requesterId: itemRequests.requesterId,
        requestType: itemRequests.requestType,
        status: itemRequests.status,
        message: itemRequests.message,
        startDate: itemRequests.startDate,
        endDate: itemRequests.endDate,
        createdAt: itemRequests.createdAt,
        deliveryMethod: itemRequests.deliveryMethod,
        depositMethod: itemRequests.depositMethod,
        maxLiabilityAmount: itemRequests.maxLiabilityAmount,
        deliveryConfirmed: itemRequests.deliveryConfirmed,
        deliveryConfirmedAt: itemRequests.deliveryConfirmedAt,
        // Trust deposit fields
        trustDepositAmount: itemRequests.trustDepositAmount,
        trustDepositBaseAmount: itemRequests.trustDepositBaseAmount,
        trustDiscountPercentage: itemRequests.trustDiscountPercentage,
        shareCoinAmount: itemRequests.shareCoinAmount,
        depositStatus: itemRequests.depositStatus,
        depositCapturedAmount: itemRequests.depositCapturedAmount,
        depositRefundedAmount: itemRequests.depositRefundedAmount,
        depositRetainedAmount: itemRequests.depositRetainedAmount,
        depositCardLast4: itemRequests.depositCardLast4,
        depositCardBrand: itemRequests.depositCardBrand,
        depositMode: itemRequests.depositMode,
        depositAuthorizationExpiresAt: itemRequests.depositAuthorizationExpiresAt,
        depositRenewalStatus: itemRequests.depositRenewalStatus,
        depositRenewalAttemptedAt: itemRequests.depositRenewalAttemptedAt,
        depositRenewalError: itemRequests.depositRenewalError,
        // Negotiation / counter-proposal
        negotiationStatus: itemRequests.negotiationStatus,
        counterDeliveryMethod: itemRequests.counterDeliveryMethod,
        counterDepositMethod: itemRequests.counterDepositMethod,
        counterStartDate: itemRequests.counterStartDate,
        counterEndDate: itemRequests.counterEndDate,
        counterProposedBy: itemRequests.counterProposedBy,
        counterProposedAt: itemRequests.counterProposedAt,
        termsAcceptedAt: itemRequests.termsAcceptedAt,
        termsDeclinedAt: itemRequests.termsDeclinedAt,
        // Swap item tracking
        swapOfferedItemIds: itemRequests.swapOfferedItemIds,
        swapRequestedItemIds: itemRequests.swapRequestedItemIds,
        counterSwapOwnerItemIds: itemRequests.counterSwapOwnerItemIds,
        counterSwapRequesterItemIds: itemRequests.counterSwapRequesterItemIds,
        counterNote: itemRequests.counterNote,
        counterRound: itemRequests.counterRound,
        // Delay notification
        returnDelayNotifiedAt: itemRequests.returnDelayNotifiedAt,
        returnDelayFollowUpNotifiedAt: sql<Date | null>`(
          SELECT ${notifications.createdAt}
          FROM ${notifications}
          WHERE ${notifications.requestId} = ${itemRequests.id}
            AND ${notifications.type} = 'return_delay_follow_up'
          ORDER BY ${notifications.createdAt} DESC
          LIMIT 1
        )`,
        // Handoff / return confirmations
        ownerConfirmedHandoff: itemRequests.ownerConfirmedHandoff,
        borrowerConfirmedHandoff: itemRequests.borrowerConfirmedHandoff,
        handoffConfirmDeadline: itemRequests.handoffConfirmDeadline,
        expiredAt: itemRequests.expiredAt,
        paymentCurrency: itemRequests.paymentCurrency,
         handoffConfirmedAt: itemRequests.handoffConfirmedAt,
        actualHandoffAt: itemRequests.actualHandoffAt,
        actualReturnAt: itemRequests.actualReturnAt,
        ownerConfirmedReturn: itemRequests.ownerConfirmedReturn,
        borrowerConfirmedReturn: itemRequests.borrowerConfirmedReturn,
        returnConditionOk: itemRequests.returnConditionOk,
        returnDisputeTriggered: itemRequests.returnDisputeTriggered,
        returnDisputeReason: itemRequests.returnDisputeReason,
        returnDisputePhotoUrl: itemRequests.returnDisputePhotoUrl,
        returnConditionNotes: itemRequests.returnConditionNotes,
        returnConditionRating: itemRequests.returnConditionRating,
        itemDbId: items.id,
        itemName: items.name,
        itemDescription: items.description,
        itemPhotos: items.photos,
        itemReplacementValue: items.replacementValue,
        itemTier: items.tier,
        itemOriginalValue: items.originalValue,
        itemShareCoinPrice: items.shareCoinPrice,
        itemOwnerId: items.ownerId,
        itemDollarsPrice: items.dollarsPrice,
        itemCategory: items.category,
        itemSecurityDeposit: items.securityDeposit,
        reqId: users.id,
        reqUsername: users.username,
        reqHandle: users.handle,
        reqDisplayName: users.displayName,
        reqIsVerified: users.isVerified,
        reqReputationLevel: users.reputationLevel,
        ownerUsername: sql<string | null>`(SELECT username FROM users WHERE id = ${items.ownerId})`,
        ownerHandle: sql<string | null>`(SELECT handle FROM users WHERE id = ${items.ownerId})`,
        ownerDisplayName: sql<string | null>`(SELECT display_name FROM users WHERE id = ${items.ownerId})`,
        reviewedByCurrentUser: sql<boolean>`EXISTS (
          SELECT 1
          FROM ${userReviews}
          WHERE ${userReviews.transactionId} = ${itemRequests.id}
            AND ${userReviews.reviewerId} = ${req.user.id}
        )`,
      })
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .innerJoin(users, eq(users.id, itemRequests.requesterId))
      .where(
        or(
          eq(items.ownerId, req.user.id),
          eq(itemRequests.requesterId, req.user.id),
        ),
      )
      .orderBy(desc(itemRequests.createdAt));

    // The owner's Accept button is disabled for a pending request while another request on the same item is accepted (or its claim is open).
    const acceptBlockedItems = await itemIdsBlockingAccept(
      rawRows.filter((r) => r.status === "PENDING" && r.itemOwnerId === req.user!.id && r.itemId !== null).map((r) => r.itemId as number),
    );
    const requests = rawRows.map((r) => ({
      acceptBlocked: r.status === "PENDING" && r.itemOwnerId === req.user!.id && r.itemId !== null && acceptBlockedItems.has(r.itemId),
      id: r.id,
      itemId: r.itemId,
      requesterId: r.requesterId,
      requestType: r.requestType,
      status: r.status,
      message: r.message,
      startDate: r.startDate,
      endDate: r.endDate,
      createdAt: r.createdAt,
      deliveryMethod: r.deliveryMethod,
      depositMethod: r.depositMethod,
      // An in-app borrow with no recorded maximum charge (an in-person one switched to in-app by a counter-offer): the borrower must
      // acknowledge it on "Confirm your borrow" before paying. Only the borrower is told; the owner sees nothing extra.
      maxChargeAckNeeded: r.requesterId === req.user.id && r.status === "ACCEPTED" && needsNonReturnTerms(r, { replacementValue: r.itemReplacementValue }),
      deliveryConfirmed: r.deliveryConfirmed,
      deliveryConfirmedAt: r.deliveryConfirmedAt,
      trustDepositAmount: r.trustDepositAmount,
      trustDepositBaseAmount: r.trustDepositBaseAmount,
      trustDiscountPercentage: r.trustDiscountPercentage,
      shareCoinAmount: r.shareCoinAmount,
      depositStatus: r.depositStatus,
      depositCapturedAmount: r.depositCapturedAmount,
      depositRefundedAmount: r.depositRefundedAmount,
      depositRetainedAmount: r.depositRetainedAmount,
      paymentCurrency: recordCurrency(r),
      depositCardLast4: r.depositCardLast4,
      depositCardBrand: r.depositCardBrand,
      depositPhase: depositCopy.depositLifecycleView({ mode: r.depositMode, status: r.depositStatus, amount: r.trustDepositAmount, capturedAmount: r.depositCapturedAmount, refundedAmount: r.depositRefundedAmount, retainedAmount: r.depositRetainedAmount }).phase,
      depositAuthorizationExpiresAt: r.depositAuthorizationExpiresAt,
      depositRenewalStatus: r.depositRenewalStatus,
      depositRenewalAttemptedAt: r.depositRenewalAttemptedAt,
      depositRenewalError: r.depositRenewalError,
      negotiationStatus: r.negotiationStatus,
      counterDeliveryMethod: r.counterDeliveryMethod,
      counterDepositMethod: r.counterDepositMethod,
      counterStartDate: r.counterStartDate,
      counterEndDate: r.counterEndDate,
      counterProposedBy: r.counterProposedBy,
      counterProposedAt: r.counterProposedAt,
      termsAcceptedAt: r.termsAcceptedAt,
      termsDeclinedAt: r.termsDeclinedAt,
      swapOfferedItemIds: r.swapOfferedItemIds,
      swapRequestedItemIds: r.swapRequestedItemIds,
      counterSwapOwnerItemIds: r.counterSwapOwnerItemIds,
      counterSwapRequesterItemIds: r.counterSwapRequesterItemIds,
      counterNote: r.counterNote,
      counterRound: r.counterRound,
      returnDelayNotifiedAt: r.returnDelayNotifiedAt,
      returnDelayFollowUpNotifiedAt: r.returnDelayFollowUpNotifiedAt,
      ownerConfirmedHandoff: r.ownerConfirmedHandoff,
      borrowerConfirmedHandoff: r.borrowerConfirmedHandoff,
      handoffConfirmDeadline: r.handoffConfirmDeadline,
      expiredAt: r.expiredAt,
       actualHandoffAt: r.actualHandoffAt ?? r.handoffConfirmedAt,
      actualReturnAt: r.actualReturnAt,
      ownerConfirmedReturn: r.ownerConfirmedReturn,
      borrowerConfirmedReturn: r.borrowerConfirmedReturn,
      returnConditionOk: r.returnConditionOk,
      returnDisputeTriggered: r.returnDisputeTriggered,
      returnDisputeReason: r.returnDisputeReason,
      returnDisputePhotoUrl: r.returnDisputePhotoUrl,
      returnConditionNotes: r.returnConditionNotes,
      returnConditionRating: r.returnConditionRating,
      item: {
        id: r.itemDbId,
        name: r.itemName,
        description: r.itemDescription,
        photos: r.itemPhotos,
        replacementValue: r.itemReplacementValue,
        tier: r.itemTier,
        originalValue: r.itemOriginalValue,
        shareCoinPrice: r.itemShareCoinPrice,
        ownerId: r.itemOwnerId,
        dollarsPrice: r.itemDollarsPrice,
        category: r.itemCategory,
        securityDeposit: r.itemSecurityDeposit,
      },
      requester: {
        id: r.reqId,
        username: r.reqUsername,
        handle: r.reqHandle,
        displayName: r.reqDisplayName,
        isVerified: r.reqIsVerified,
        reputationLevel: r.reqReputationLevel,
      },
      owner: {
        username: r.ownerUsername,
        handle: r.ownerHandle,
        displayName: r.ownerDisplayName,
      },
      reviewedByCurrentUser: r.reviewedByCurrentUser,
    }));

    // Enrich SWAP requests with offered item details (original + counter items)
    const allOfferedIds = [...new Set(
      requests.flatMap(r => r.requestType === "SWAP" ? [
        ...(r.swapOfferedItemIds ?? []),
        ...(r.swapRequestedItemIds ?? []),
        ...(r.counterSwapOwnerItemIds ?? []),
        ...(r.counterSwapRequesterItemIds ?? []),
      ] : [])
    )];
    const offeredItemsMap = new Map<number, { id: number; name: string; photos: string[]; tier: number | null }>();
    if (allOfferedIds.length > 0) {
      const offeredRows = await db
        .select({ id: items.id, name: items.name, photos: items.photos, tier: items.tier })
        .from(items)
        .where(inArray(items.id, allOfferedIds));
      for (const row of offeredRows) offeredItemsMap.set(row.id, row);
    }
    const listNow = currentTime();
    const enrichedRequests = requests.map(r => {
      const handoffCutoff = (EXPIRABLE_REQUEST_TYPES as readonly string[]).includes(r.requestType)
        ? requestHandoffCutoff(r)
        : null;
      const isOpenForHandoff = (EXPIRABLE_STATUSES as readonly string[]).includes(r.status);
      return {
      ...r,
      // Exact late-handoff cutoff (an ISO instant), shown to people as "Hand off by Oct 4, 11:59 PM".
      // Only an open request has a deadline label; an expired one keeps the instant for history.
      handoffCutoffAt: handoffCutoff && (isOpenForHandoff || r.status === "EXPIRED") ? handoffCutoff.toISOString() : null,
      handoffDeadlineLabel: handoffCutoff && isOpenForHandoff ? handoffDeadlineLabel(handoffCutoff) : null,
      expiredMessage: r.status === "EXPIRED" ? requestExpiredError(handoffCutoff) : null,
      // The borrower can start over from an expired request with the old details prefilled.
      canRequestAgain: r.status === "EXPIRED" && r.requesterId === req.user.id,
      // Same effective start the accept route checks; clients only display it.
      startDatePassed: isStartDatePassed(r.counterStartDate || r.startDate, listNow),
      // isOverdue / isEarlyReturn / daysLate in the request's zone; clients show them as sent.
      ...returnTiming(r, listNow),
      // The start day is still ahead (a rental's pickup has not come yet); startDatePassed says it is behind.
      isBeforeStart: isStartDateUpcoming(r, listNow),
      // For a borrow with a deposit hold: when the Pay deposit button opens (12:00 AM Vancouver time the day before the start), and
      // whether it is still shut. Null for any other request, which can pay at once.
      depositOpensAt: holdDepositOpensAt(r)?.toISOString() ?? null,
      depositNotYetOpen: depositNotYetOpen(r, listNow),
      // Borrows and rentals: when the handoff opens (12:00 AM Vancouver time the day before the start) and whether it is still shut.
      handoffOpensAt: handoffOpensAt(r)?.toISOString() ?? null,
      handoffNotYetOpen: handoffNotYetOpen(r, listNow),
      swapOfferedItems: r.requestType === "SWAP"
        ? (r.swapOfferedItemIds ?? []).map(id => offeredItemsMap.get(id)).filter(Boolean)
        : [],
      swapRequestedItems: r.requestType === "SWAP"
        ? (r.swapRequestedItemIds ?? []).map(id => offeredItemsMap.get(id)).filter(Boolean)
        : [],
      counterSwapOwnerItems: r.requestType === "SWAP"
        ? (r.counterSwapOwnerItemIds ?? []).map(id => offeredItemsMap.get(id)).filter(Boolean)
        : [],
      counterSwapRequesterItems: r.requestType === "SWAP"
        ? (r.counterSwapRequesterItemIds ?? []).map(id => offeredItemsMap.get(id)).filter(Boolean)
        : [],
      };
    });

    // Sort to prioritize verified requesters for pending requests (owner sees verified first)
    const sortedRequests = enrichedRequests.sort((a, b) => {
      // Pending requests with verified requesters should appear first
      if (a.status === 'PENDING' && b.status === 'PENDING') {
        const aVerified = a.requester.isVerified ? 1 : 0;
        const bVerified = b.requester.isVerified ? 1 : 0;
        if (bVerified !== aVerified) return bVerified - aVerified;
      }
      // Then sort by creation date (most recent first)
      return new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime();
    });

    res.json(sortedRequests);
  });

  // Update request status (accept/decline)
  app.patch("/api/requests/:requestId", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const requestId = parseInt(req.params.requestId);
    const { status } = req.body;

    const [request] = await db
      .select()
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(
        and(eq(itemRequests.id, requestId), eq(items.ownerId, req.user.id)),
      )
      .limit(1);

    if (!request) {
      return res.status(404).send("Request not found");
    }

    // Declining answers a request nobody has paid for yet. Once it is accepted (and a deposit may be
    // held) the way out is cancel, which releases and refunds what was charged.
    if (status === "DECLINED" && request.item_requests.status !== "PENDING") {
      return res.status(409).json({
        code: "DECLINE_ONLY_WHEN_PENDING",
        error: "Only a pending request can be declined. Cancel it instead.",
        currentStatus: request.item_requests.status,
      });
    }

    // A PENDING request whose start day is over can no longer be accepted as-is;
    // the owner counters with new dates or declines. Accepting promotes the
    // counter dates when present, so the effective start is the counter's.
    if (status === "ACCEPTED" && request.item_requests.status === "PENDING") {
      const effectiveStart = request.item_requests.counterStartDate || request.item_requests.startDate;
      if (isStartDatePassed(effectiveStart, currentTime())) {
        return res.status(409).json({
          error: REQUEST_DATES_PASSED_MESSAGE,
          code: "REQUEST_DATES_PASSED",
        });
      }
    }

    // An item that has been given away or swapped is gone: nothing can be accepted for it.
    if (status === "ACCEPTED" && request.item_requests.status === "PENDING") {
      const gone = await goneItemFor(request.item_requests);
      if (gone) return res.status(409).json({ error: ITEM_NO_LONGER_AVAILABLE_MESSAGE, code: ITEM_NO_LONGER_AVAILABLE_CODE, itemId: gone.id, itemName: gone.name });
    }

    // An accepted exchange holds its items: refuse to accept one whose items another accepted request already holds.
    if (status === "ACCEPTED" && request.item_requests.status !== "ACCEPTED") {
      const conflict = await findReservationConflict(request.item_requests);
      if (conflict) {
        return res.status(409).json({ error: ITEM_ALREADY_COMMITTED_MESSAGE, code: ITEM_ALREADY_COMMITTED_CODE, conflictingRequestId: conflict.requestId, itemId: conflict.itemId });
      }
    }

    // One accepted request per item: while another request on this item is accepted (through its handoff, loan and return, and any open
    // claim on it) the owner cannot accept this one. Requests can still be made; they wait as pending.
    if (status === "ACCEPTED" && request.item_requests.status !== "ACCEPTED") {
      const blocking = await requestBlockingAccept(request.items.id, requestId);
      if (blocking !== null) {
        return res.status(409).json({ code: ITEM_HAS_ACCEPTED_REQUEST_CODE, error: ITEM_HAS_ACCEPTED_REQUEST_MESSAGE, conflictingRequestId: blocking, itemId: request.items.id });
      }
    }

    // A borrower with an overdue borrow cannot start another.
    if (status === "ACCEPTED" && request.item_requests.requestType === "BORROW") {
      const blockedBorrow = await getBlockingOverdueBorrow(request.item_requests.requesterId);
      if (blockedBorrow) {
        return res.status(403).json(overdueBorrowRestrictionResponse(blockedBorrow));
      }
    }

    // Check for active cooldowns before accepting swaps
    if (status === "ACCEPTED" && request.item_requests.requestType === "SWAP") {
      const cooldownCheck = await CooldownChecker.checkSwapCooldown(
        request.item_requests.requesterId,
        req.user.id
      );
      
      if (cooldownCheck.inCooldown) {
        const timeRemaining = CooldownChecker.getCooldownTimeRemaining(cooldownCheck.cooldownUntil!);
        return res.status(429).json({
          error: `Swap cooldown active. Please wait ${timeRemaining} minutes before swapping with this user again.`,
          cooldownUntil: cooldownCheck.cooldownUntil,
          reason: cooldownCheck.reason
        });
      }
    }

    // ShareCoins: a borrow is paid by the requester, a swap's difference by whichever side's items are worth less. If the
    // owner (who is accepting) would pay and cannot, they get the Not Enough ShareCoins modal; if the other person would
    // pay and cannot, the owner gets only a neutral answer and the payer a private nudge (sharecoin-funds.ts).
    if (status === "ACCEPTED") {
      const fundsBlock = await gateRequestFunds(req.user.id, "accept", request.item_requests, request.items);
      if (fundsBlock) return res.status(fundsBlock.status).json(fundsBlock.body);
    }

    // When accepting, promote any pending counter-proposed dates/methods into the main fields
    const counterPromotionFields =
      status === "ACCEPTED" && request.item_requests.counterStartDate
        ? {
            startDate:      request.item_requests.counterStartDate,
            endDate:        request.item_requests.counterEndDate ?? request.item_requests.endDate,
            deliveryMethod: request.item_requests.counterDeliveryMethod ?? request.item_requests.deliveryMethod,
            depositMethod:  request.item_requests.counterDepositMethod ?? request.item_requests.depositMethod,
          }
        : {};

    // Accepting reserves the payer's ShareCoins in the same transaction as the status change (sharecoin-funds.ts), under a
    // lock on the payer's row. If they cannot be reserved after all (another accept got there first) nothing was changed.
    let updatedRequest: typeof itemRequests.$inferSelect;
    if (status === "ACCEPTED") {
      let accepted: Awaited<ReturnType<typeof acceptWithFunds<typeof itemRequests.$inferSelect>>>;
      try {
        accepted = await acceptWithFunds({
        request: request.item_requests,
        item: request.items,
        borrowAllowance: true,
        commit: async (tx) => {
          // Two accepts for one item take turns on the item's row, so both cannot succeed.
          await assertNoOtherAcceptedRequest(tx, request.items.id, requestId);
          const [row] = await tx
            .update(itemRequests)
            .set({ status, ...counterPromotionFields, acceptedAt: new Date() })
            .where(and(eq(itemRequests.id, requestId), eq(itemRequests.status, request.item_requests.status)))
            .returning();
          return row ?? null;
        },
        });
      } catch (error) {
        if (error instanceof ItemHasAcceptedRequestError) {
          return res.status(409).json({ code: ITEM_HAS_ACCEPTED_REQUEST_CODE, error: ITEM_HAS_ACCEPTED_REQUEST_MESSAGE, conflictingRequestId: error.blockingRequestId, itemId: request.items.id });
        }
        throw error;
      }
      if (!accepted.ok) {
        const block = await acceptFailureResponse({ reason: accepted.reason, actorId: req.user.id, request: request.item_requests, item: request.items });
        return res.status(block.status).json(block.body);
      }
      updatedRequest = accepted.value;
    } else {
      [updatedRequest] = await db
        .update(itemRequests)
        .set({ status, ...counterPromotionFields })
        .where(eq(itemRequests.id, requestId))
        .returning();
    }

    // Generate handoff PIN on acceptance (owner gets a unique 4-digit code to verify the exchange)
    if (status === "ACCEPTED") {
      try { await issueHandoffPin(requestId); } catch (_) {}

      // System message → requester's inbox badge fires immediately on acceptance.
      // Inserted before any early-return paths so it always runs.
      try {
        const _itemShortAcc = request.items.name.length > 30 ? request.items.name.slice(0, 30) + "…" : request.items.name;
        const _typeLabel = request.item_requests.requestType === "GIFT" ? "gift claim" : (request.item_requests.requestType?.toLowerCase() || "request") + " request";
        await db.insert(messages).values({
          content: `✅ Your ${_typeLabel} for "${_itemShortAcc}" was accepted`,
          senderId: req.user.id,
          receiverId: request.item_requests.requesterId,
          messageType: "system",
          requestId,
        });
      } catch (_) {}

      // For BORROW requests where the deposit is exchanged in person, no in-app payment is
      // needed — skip straight to DEPOSIT_CONFIRMED so the handoff PIN flow unlocks immediately.
      if (
        request.item_requests.requestType === "BORROW" &&
        request.item_requests.depositMethod === "in_person"
      ) {
        const [advanced] = await db
          .update(itemRequests)
          .set({ status: "DEPOSIT_CONFIRMED", ...(await inPersonDepositFields(requestId)) })
          .where(eq(itemRequests.id, requestId))
          .returning();
        if (advanced) {
          // This path returns before the "Request accepted" stamp below, so the meet-up question goes out here.
          await postAcceptedMeetupMessage(
            request.items.ownerId!, request.item_requests.requesterId, requestId,
            request.item_requests.requestType, request.item_requests.counterStartDate ?? request.item_requests.startDate,
          );
          return res.json(advanced);
        }
      }
    }

    // Award ShareCoins for successful swaps (with anti-farming protection)
    if (status === "ACCEPTED" && request.item_requests.requestType === "SWAP") {
      try {
        // Run anti-farming detection
        const farmingDetection = await AntiFarmingSystem.detectSwapFarming(
          request.item_requests.requesterId,
          req.user.id,
          request.items.id
        );
        
        // Log detection results
        await db.insert(farmingDetections).values({
          userId1: request.item_requests.requesterId,
          userId2: req.user.id,
          itemId: request.items.id,
          riskLevel: farmingDetection.riskLevel,
          detectionReason: farmingDetection.reason || 'Normal transaction',
          actionTaken: farmingDetection.recommendations.join(', '),
        });
        
        // Apply anti-farming measures
        const measures = await AntiFarmingSystem.applyAntifarmingMeasures(
          farmingDetection,
          request.item_requests.requesterId,
          req.user.id
        );
        
        // Block transaction if critical farming detected
        if (measures.blockTransaction) {
          return res.status(400).json({ 
            error: "Transaction blocked due to suspicious activity. Please contact support if you believe this is an error.",
            riskLevel: farmingDetection.riskLevel
          });
        }
        
        // Apply cooldown if necessary
        if (measures.cooldownHours > 0) {
          const cooldownUntil = new Date(Date.now() + measures.cooldownHours * 60 * 60 * 1000);
          await db.insert(swapCooldowns).values({
            userId1: Math.min(request.item_requests.requesterId, req.user.id),
            userId2: Math.max(request.item_requests.requesterId, req.user.id),
            cooldownUntil,
            reason: farmingDetection.reason || 'Automated farming protection',
          });
        }
        
        // Coins, trust points and achievements are awarded at handoff confirmation
        // (not at acceptance) — see confirm-handoff route below
        if (!measures.awardShareCoins) {
          console.log(`🚫 ShareCoins will not be awarded at handoff due to farming detection (${farmingDetection.riskLevel})`);
        } else {
          console.log(`✅ Swap accepted — coins/milestones deferred to handoff confirmation`);
        }
        
      } catch (error) {
        console.error("Error in swap processing with anti-farming:", error);
        // Don't fail the request acceptance if anti-farming processing fails
      }
    }

    // Log accept/decline as an event in the chat thread
    try {
      if (status === "ACCEPTED" || status === "DECLINED") {
        await logRequestEvent(req.user.id, request.item_requests.requesterId, requestId,
          status === "ACCEPTED" ? "request_accepted" : "request_declined",
          { requestType: request.item_requests.requestType, itemName: request.items.name }
        );
      }
    } catch (_) {}

    // The owner's "When and where can you meet?", after the "Request accepted" stamp so it reads as the first thing said.
    if (status === "ACCEPTED") {
      await postAcceptedMeetupMessage(
        request.items.ownerId!, request.item_requests.requesterId, requestId,
        request.item_requests.requestType, request.item_requests.counterStartDate ?? request.item_requests.startDate,
      );
    }

    // Handle commission for rental transactions
    // NOTE: the platform commission (none until June 1, 2027, then 5%, 4% for Pro) is taken from the owner's earnings at payment time and again recorded at return,
    // the same for everyone. No ShareCoin deduction is made here.
    if (status === "ACCEPTED" && request.item_requests.requestType === "RENT") {
      console.log(`ℹ️ Rental accepted — the platform commission is applied at the payment step`);
    }

    // Notify the requester that their request was accepted or declined
    if (status === "ACCEPTED" || status === "DECLINED") {
      try {
        const requestType = request.item_requests.requestType;
        const itemName = request.items.name;
        const itemShort = itemName.length > 28 ? itemName.slice(0, 28) + "…" : itemName;
        const isGift = requestType === "GIFT";
        const notifTitle = status === "ACCEPTED"
          ? (isGift ? "Gift Accepted! 🎁" : "Request Accepted")
          : "Request Declined";
        const actionWord = isGift ? "gift claim" : requestType.toLowerCase() + " request";
        const notifMessage = status === "ACCEPTED"
          ? `Your ${actionWord} for "${itemShort}" was accepted`
          : `Your ${actionWord} for "${itemShort}" was declined`;
        await db.insert(notifications).values({
          userId: request.item_requests.requesterId,
          type: status === "ACCEPTED" ? "request_accepted" : "request_declined",
          title: notifTitle,
          message: notifMessage,
          itemId: request.items.id,
          requestId,
          isRead: false,
        });
        // Push via WebSocket so the requester's client refreshes immediately
        const requesterWs = connectedClients.get(request.item_requests.requesterId);
        if (requesterWs?.readyState === WebSocket.OPEN) {
          requesterWs.send(JSON.stringify({ type: "notification", requestId }));
        }
        // Native push so requester gets instant alert when app is closed
        sendPushToUser(request.item_requests.requesterId, {
          title: notifTitle,
          body: notifMessage,
          data: { screen: "chat", chatUserId: request.items.ownerId, requestId, itemId: request.items.id },
        }, "requests").catch(() => {});
      } catch (_) {}
    }

    res.json(updatedRequest);
  });

  // =====================================
  // TERMS NEGOTIATION ENDPOINTS
  // =====================================

  // Helper: generate a random 4-digit handoff PIN
  function generateHandoffPin(): string {
    return Math.floor(1000 + Math.random() * 9000).toString();
  }

  // Helper: generate and store a handoff PIN for a newly-accepted request
  async function issueHandoffPin(requestId: number) {
    const pin = generateHandoffPin();
    // The code lives exactly as long as the request can still be fulfilled: it dies
    // at the late-handoff cutoff. Requests without dates keep the 24h default.
    const [pinRequest] = await db
      .select({
        requestType: itemRequests.requestType,
        startDate: itemRequests.startDate,
        endDate: itemRequests.endDate,
        counterStartDate: itemRequests.counterStartDate,
        counterEndDate: itemRequests.counterEndDate,
        acceptedAt: itemRequests.acceptedAt,
        existingPin: itemRequests.handoffPin,
      })
      .from(itemRequests)
      .where(eq(itemRequests.id, requestId))
      .limit(1);
    const oneCode = handoffOneCodeEnabled();
    const handoffCutoff =
      pinRequest && (EXPIRABLE_REQUEST_TYPES as readonly string[]).includes(pinRequest.requestType)
        ? requestHandoffCutoff(pinRequest)
        : null;
    // One code per request: it is valid until the request ends (a swap or gift ends 7 days after acceptance), never regenerated.
    const exchangeEnd = oneCode && pinRequest && (pinRequest.requestType === "SWAP" || pinRequest.requestType === "GIFT")
      ? exchangeExpiryDeadline({ acceptedAt: pinRequest.acceptedAt })
      : null;
    const pinExpiresAt = handoffCutoff ?? exchangeEnd ?? new Date(Date.now() + 24 * 60 * 60 * 1000);
    if (oneCode && pinRequest?.existingPin) {
      // Accepting again (new terms) keeps the code and its tries; only the end of its validity follows the new dates.
      await db.update(itemRequests).set({ pinExpiresAt } as any).where(eq(itemRequests.id, requestId));
      return pinRequest.existingPin;
    }
    await db.update(itemRequests)
      .set({ handoffPin: pin, pinExpiresAt, pinUsed: false, pinAttempts: 0 } as any)
      .where(eq(itemRequests.id, requestId));
    return pin;
  }

  // Helper: log a request lifecycle event as a system message in the chat thread
  async function logRequestEvent(
    senderId: number,
    receiverId: number,
    requestId: number,
    eventType: string,
    metadata: Record<string, unknown>
  ) {
    const labelMap: Record<string, string> = {
      counter_proposed: "New terms proposed",
      terms_accepted: "Terms accepted",
      terms_declined: "Terms declined",
      request_accepted: "Request accepted",
      request_declined: "Request declined",
    };
    const label = labelMap[eventType] || eventType;
    await db.insert(messages).values({
      senderId,
      receiverId,
      content: label,
      messageType: "event",
      metadata: { eventType, ...metadata },
      requestId,
    });
  }

  // When an owner accepts a request, the chat opens with the owner asking where and when to meet, as a normal message from them.
  // A borrow or rental names the day it starts; a gift or swap has no date to name. Never fails the accept.
  async function postAcceptedMeetupMessage(
    ownerId: number,
    requesterId: number,
    requestId: number,
    requestType: string,
    startDate: Date | string | null | undefined,
  ) {
    try {
      const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
      const day = requestType === "BORROW" || requestType === "RENT" ? requestCalendarDay(startDate) : null;
      let content = "When and where can you meet?";
      if (day) {
        const [, m, d] = day.split("-").map(Number);
        const suffix = d % 100 >= 11 && d % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[d % 10] ?? "th";
        content = `When and where can you meet on ${MONTHS[m - 1]} ${d}${suffix}?`;
      }
      await db.insert(messages).values({ senderId: ownerId, receiverId: requesterId, content, requestId });
    } catch (error) {
      console.error("[accept] could not post the meet-up message:", error);
    }
  }

  // Either owner OR requester may propose counter terms
  app.post("/api/requests/:requestId/counter-proposal", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const requestId = parseInt(req.params.requestId);
    const { deliveryMethod, depositMethod, startDate, endDate,
            swapOwnerItemIds, swapRequesterItemIds, counterNote } = req.body;

    if (rejectDisallowedText(res, { counterNote })) return;

    // Load the request with item — user must be owner or requester
    const [request] = await db
      .select()
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(
        and(
          eq(itemRequests.id, requestId),
          or(
            eq(items.ownerId, req.user.id),
            eq(itemRequests.requesterId, req.user.id)
          )
        )
      )
      .limit(1);

    if (!request) {
      return res.status(404).json({ error: "Request not found" });
    }

    if (request.item_requests.status !== "PENDING") {
      return res.status(400).json({ error: "Can only propose changes to pending requests" });
    }

    if (request.item_requests.requestType === "GIFT") {
      return res.status(400).json({ error: "A gift can't be countered. Accept it or decline it." });
    }

    const isRequester = req.user.id === request.item_requests.requesterId;
    const isOwner = req.user.id === request.items.ownerId;
    const isSwap = request.item_requests.requestType === "SWAP";

    if (request.item_requests.requestType === "BORROW") {
      const proposedStart = startDate ?? request.item_requests.startDate;
      const proposedEnd = endDate ?? request.item_requests.endDate;
      const period = validateBorrowPeriod(proposedStart, proposedEnd);
      if (!period.valid) {
        return res.status(400).json({ error: period.error, code: period.code });
      }
    }

    // Every request type: a counter that keeps (or sets) a start day that is
    // already over is rejected, so a stale request needs genuinely new dates.
    {
      const startCheck = validateStartDateNotPast(
        startDate ?? request.item_requests.startDate,
        currentTime(),
      );
      if (!startCheck.valid) {
        return res.status(400).json({ error: startCheck.error, code: startCheck.code });
      }
    }

    {
      const rejection = depositMethodRejection(
        request.item_requests.requestType,
        depositMethod || request.item_requests.depositMethod,
      );
      if (rejection) return res.status(400).json(rejection);
    }

    if (isRequester && request.item_requests.negotiationStatus !== "counter_proposed") {
      return res.status(400).json({ error: "No counter-proposal to respond to with your own counter" });
    }

    // Enforce max 2 counter proposals for all request types
    const currentRound = request.item_requests.counterRound ?? 0;
    if (currentRound >= 2) {
      return res.status(400).json({ error: "Maximum counter proposals (2) reached. Please accept or decline." });
    }

    const newRound = currentRound + 1;

    // ShareCoins: the terms being proposed are checked for whoever would pay under them. If that is the sender they get the
    // Not Enough ShareCoins modal; if it is the other person the counter is sent and their balance is not looked at here.
    {
      const fundsBlock = await gateRequestFunds(req.user.id, "send", request.item_requests, request.items, {
        counterStartDate: startDate ? new Date(startDate) : (request.item_requests.startDate ?? null),
        counterEndDate: endDate ? new Date(endDate) : (request.item_requests.endDate ?? null),
        ...(isSwap ? {
          counterSwapOwnerItemIds: Array.isArray(swapOwnerItemIds) ? swapOwnerItemIds.map(Number) : (request.item_requests.counterSwapOwnerItemIds ?? []),
          counterSwapRequesterItemIds: Array.isArray(swapRequesterItemIds) ? swapRequesterItemIds.map(Number) : (request.item_requests.counterSwapRequesterItemIds ?? []),
        } : {}),
      });
      if (fundsBlock) return res.status(fundsBlock.status).json(fundsBlock.body);
    }

    const swapUpdateFields = isSwap ? {
      counterSwapOwnerItemIds: Array.isArray(swapOwnerItemIds) ? swapOwnerItemIds.map(Number) : (request.item_requests.counterSwapOwnerItemIds ?? []),
      counterSwapRequesterItemIds: Array.isArray(swapRequesterItemIds) ? swapRequesterItemIds.map(Number) : (request.item_requests.counterSwapRequesterItemIds ?? []),
      counterNote: counterNote ?? null,
    } : {};

    const [updated] = await db
      .update(itemRequests)
      .set({
        negotiationStatus: "counter_proposed",
        counterDeliveryMethod: deliveryMethod || request.item_requests.deliveryMethod,
        counterDepositMethod: depositMethod || request.item_requests.depositMethod,
        counterStartDate: startDate ? new Date(startDate) : (request.item_requests.startDate ?? null),
        counterEndDate: endDate ? new Date(endDate) : (request.item_requests.endDate ?? null),
        counterProposedAt: new Date(),
        counterProposedBy: req.user.id,
        counterRound: newRound,
        ...swapUpdateFields,
      })
      .where(eq(itemRequests.id, requestId))
      .returning();

    const otherUserId = isOwner ? request.item_requests.requesterId : request.items.ownerId!;

    // For SWAP counters, also resolve item names for the event metadata
    let swapEventMeta: Record<string, unknown> = {};
    if (isSwap) {
      const allSwapIds = [
        ...(updated.counterSwapOwnerItemIds ?? []),
        ...(updated.counterSwapRequesterItemIds ?? []),
      ].filter(Boolean);
      const swapItemData: Record<number, { name: string; photos: string[]; tier: number | null }> = {};
      if (allSwapIds.length > 0) {
        const swapItems = await db.select({ id: items.id, name: items.name, photos: items.photos, tier: items.tier }).from(items).where(inArray(items.id, allSwapIds));
        for (const si of swapItems) swapItemData[si.id] = { name: si.name, photos: si.photos ?? [], tier: si.tier };
      }
      const ownerIds = updated.counterSwapOwnerItemIds ?? [];
      const requesterIds = updated.counterSwapRequesterItemIds ?? [];
      swapEventMeta = {
        swapOwnerItemIds: ownerIds,
        swapRequesterItemIds: requesterIds,
        swapOwnerItemNames: ownerIds.map(id => swapItemData[id]?.name ?? `Item #${id}`),
        swapRequesterItemNames: requesterIds.map(id => swapItemData[id]?.name ?? `Item #${id}`),
        swapOwnerItemPhotos: ownerIds.map(id => swapItemData[id]?.photos?.[0] ?? null),
        swapRequesterItemPhotos: requesterIds.map(id => swapItemData[id]?.photos?.[0] ?? null),
        swapOwnerItemTiers: ownerIds.map(id => swapItemData[id]?.tier ?? 2),
        swapRequesterItemTiers: requesterIds.map(id => swapItemData[id]?.tier ?? 2),
        counterNote: updated.counterNote,
        counterRound: updated.counterRound,
      };
    }

    // Log event in chat — snapshot original (pre-counter) dates so the chat card can show "Current → Proposed"
    await logRequestEvent(req.user.id, otherUserId, requestId, "counter_proposed", {
      requestType: request.item_requests.requestType,
      deliveryMethod: updated.counterDeliveryMethod,
      depositMethod: updated.counterDepositMethod,
      startDate: updated.counterStartDate,
      endDate: updated.counterEndDate,
      origDeliveryMethod: request.item_requests.deliveryMethod,
      origDepositMethod: request.item_requests.depositMethod ?? "in_app",
      origStartDate: request.item_requests.startDate,
      origEndDate: request.item_requests.endDate,
      proposedByRole: isOwner ? "owner" : "requester",
      ...swapEventMeta,
    });

    // Notify other party
    const _cpItemName1 = request.items.name;
    const _cpType1 = request.item_requests.requestType?.toLowerCase() || "request";
    const _cpItemShort1 = _cpItemName1.length > 30 ? _cpItemName1.slice(0, 30) + "…" : _cpItemName1;
    await db.insert(notifications).values({
      userId: otherUserId,
      type: "terms_counter_proposed",
      title: "New Terms Proposed",
      message: `For ${isSwap ? "swap" : _cpType1} request on "${_cpItemShort1}"`,
      itemId: request.items.id,
      requestId,
    });
    sendPushToUser(otherUserId!, {
      title: "New Terms Proposed",
      body: `For ${isSwap ? "swap" : _cpType1} request on "${_cpItemShort1}"`,
      data: { screen: "chat", chatUserId: req.user.id, requestId, itemId: request.items.id },
    }, "requests").catch(() => {});

    res.json({ success: true, request: updated, message: "Counter-proposal sent" });
  });

  // Respond to a counter-proposal: accept, decline, or counter back
  app.post("/api/requests/:requestId/respond-to-counter", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const requestId = parseInt(req.params.requestId);
    const { accept, counter } = req.body; // accept: bool | counter: { deliveryMethod, depositMethod, startDate, endDate, swapOwnerItemIds, swapRequesterItemIds, counterNote }

    const [request] = await db
      .select()
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(
        and(
          eq(itemRequests.id, requestId),
          or(
            eq(itemRequests.requesterId, req.user.id),
            eq(items.ownerId, req.user.id)
          )
        )
      )
      .limit(1);

    if (!request) {
      return res.status(404).json({ error: "Request not found" });
    }

    if (request.item_requests.negotiationStatus !== "counter_proposed") {
      return res.status(400).json({ error: "No counter-proposal to respond to" });
    }

    const isSwap = request.item_requests.requestType === "SWAP";

    const isRequester = req.user.id === request.item_requests.requesterId;
    const isOwner = req.user.id === request.items.ownerId;
    const otherUserId = isRequester ? request.items.ownerId! : request.item_requests.requesterId;

    // The responder must be the other party from whoever proposed
    if (request.item_requests.counterProposedBy === req.user.id) {
      return res.status(400).json({ error: "You already proposed the current counter. Wait for the other party." });
    }

    // Counter-back
    if (counter) {
      // Enforce max 2 counter proposals for all request types
      const currentRound = request.item_requests.counterRound ?? 0;
      if (currentRound >= 2) {
        return res.status(400).json({ error: "Maximum counter proposals (2) reached. Please accept or decline." });
      }

      const newRound = currentRound + 1;
      if (request.item_requests.requestType === "BORROW") {
        const proposedStart = counter.startDate ?? request.item_requests.counterStartDate ?? request.item_requests.startDate;
        const proposedEnd = counter.endDate ?? request.item_requests.counterEndDate ?? request.item_requests.endDate;
        const period = validateBorrowPeriod(proposedStart, proposedEnd);
        if (!period.valid) {
          return res.status(400).json({ error: period.error, code: period.code });
        }
      }
      // Every request type: same start-day rule as a direct counter-proposal.
      {
        const startCheck = validateStartDateNotPast(
          counter.startDate ?? request.item_requests.counterStartDate ?? request.item_requests.startDate,
          currentTime(),
        );
        if (!startCheck.valid) {
          return res.status(400).json({ error: startCheck.error, code: startCheck.code });
        }
      }
      {
        const rejection = depositMethodRejection(
          request.item_requests.requestType,
          counter.depositMethod || request.item_requests.counterDepositMethod || request.item_requests.depositMethod,
        );
        if (rejection) return res.status(400).json(rejection);
      }
      {
        const fundsBlock = await gateRequestFunds(req.user.id, "send", request.item_requests, request.items, {
          counterStartDate: counter.startDate ? new Date(counter.startDate) : (request.item_requests.counterStartDate ?? null),
          counterEndDate: counter.endDate ? new Date(counter.endDate) : (request.item_requests.counterEndDate ?? null),
          ...(isSwap ? {
            counterSwapOwnerItemIds: Array.isArray(counter.swapOwnerItemIds) ? counter.swapOwnerItemIds.map(Number) : (request.item_requests.counterSwapOwnerItemIds ?? []),
            counterSwapRequesterItemIds: Array.isArray(counter.swapRequesterItemIds) ? counter.swapRequesterItemIds.map(Number) : (request.item_requests.counterSwapRequesterItemIds ?? []),
          } : {}),
        });
        if (fundsBlock) return res.status(fundsBlock.status).json(fundsBlock.body);
      }
      const swapCounterFields = isSwap ? {
        counterSwapOwnerItemIds: Array.isArray(counter.swapOwnerItemIds) ? counter.swapOwnerItemIds.map(Number) : (request.item_requests.counterSwapOwnerItemIds ?? []),
        counterSwapRequesterItemIds: Array.isArray(counter.swapRequesterItemIds) ? counter.swapRequesterItemIds.map(Number) : (request.item_requests.counterSwapRequesterItemIds ?? []),
        counterNote: counter.counterNote ?? null,
      } : {};

      const [updated] = await db
        .update(itemRequests)
        .set({
          negotiationStatus: "counter_proposed",
          counterDeliveryMethod: counter.deliveryMethod || request.item_requests.counterDeliveryMethod,
          counterDepositMethod: counter.depositMethod || request.item_requests.counterDepositMethod,
          counterStartDate: counter.startDate ? new Date(counter.startDate) : (request.item_requests.counterStartDate ?? null),
          counterEndDate: counter.endDate ? new Date(counter.endDate) : (request.item_requests.counterEndDate ?? null),
          counterProposedAt: new Date(),
          counterProposedBy: req.user.id,
          counterRound: newRound,
          ...swapCounterFields,
        })
        .where(eq(itemRequests.id, requestId))
        .returning();

      let swapCounterBackMeta: Record<string, unknown> = {};
      if (isSwap) {
        const allSwapIds2 = [...(updated.counterSwapOwnerItemIds ?? []), ...(updated.counterSwapRequesterItemIds ?? [])].filter(Boolean);
        const swapItemNames2: Record<number, string> = {};
        if (allSwapIds2.length > 0) {
          const swapItems2 = await db.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, allSwapIds2));
          for (const si of swapItems2) swapItemNames2[si.id] = si.name;
        }
        swapCounterBackMeta = {
          swapOwnerItemIds: updated.counterSwapOwnerItemIds,
          swapRequesterItemIds: updated.counterSwapRequesterItemIds,
          swapOwnerItemNames: (updated.counterSwapOwnerItemIds ?? []).map(id => swapItemNames2[id] ?? `Item #${id}`),
          swapRequesterItemNames: (updated.counterSwapRequesterItemIds ?? []).map(id => swapItemNames2[id] ?? `Item #${id}`),
          counterNote: updated.counterNote,
          counterRound: updated.counterRound,
        };
      }

      // Log event in chat — snapshot the PREVIOUS counter's proposed terms as "orig" so the
      // chat card can show "Previous (pending counter) → New proposal"
      await logRequestEvent(req.user.id, otherUserId, requestId, "counter_proposed", {
        requestType: request.item_requests.requestType,
        deliveryMethod: updated.counterDeliveryMethod,
        depositMethod: updated.counterDepositMethod,
        startDate: updated.counterStartDate,
        endDate: updated.counterEndDate,
        origDeliveryMethod: request.item_requests.counterDeliveryMethod ?? request.item_requests.deliveryMethod,
        origDepositMethod: request.item_requests.counterDepositMethod ?? request.item_requests.depositMethod ?? "in_app",
        origStartDate: request.item_requests.counterStartDate ?? request.item_requests.startDate,
        origEndDate: request.item_requests.counterEndDate ?? request.item_requests.endDate,
        proposedByRole: isOwner ? "owner" : "requester",
        ...swapCounterBackMeta,
      });

      const _cpItemName2 = request.items.name;
      const _cpType2 = request.item_requests.requestType?.toLowerCase() || "request";
      const _cpItemShort2 = _cpItemName2.length > 30 ? _cpItemName2.slice(0, 30) + "…" : _cpItemName2;
      await db.insert(notifications).values({
        userId: otherUserId,
        type: "terms_counter_proposed",
        title: "New Terms Proposed",
        message: `For ${isSwap ? "swap" : _cpType2} request on "${_cpItemShort2}"`,
        itemId: request.items.id,
        requestId,
      });
      sendPushToUser(otherUserId!, {
        title: "New Terms Proposed",
        body: `For ${isSwap ? "swap" : _cpType2} request on "${_cpItemShort2}"`,
        data: { screen: "chat", chatUserId: req.user.id, requestId, itemId: request.items.id },
      }, "requests").catch(() => {});

      return res.json({ success: true, request: updated, message: "Counter-proposal sent" });
    }

    if (accept) {
      const finalDeliveryMethod = request.item_requests.counterDeliveryMethod || request.item_requests.deliveryMethod;
      const finalDepositMethod = request.item_requests.counterDepositMethod || request.item_requests.depositMethod;
      const finalStartDate = request.item_requests.counterStartDate || request.item_requests.startDate;
      const finalEndDate = request.item_requests.counterEndDate || request.item_requests.endDate;

      // Same rule as accepting directly: the countered start day is what gets
      // promoted on acceptance, so it must not already be over.
      if (request.item_requests.status === "PENDING" && isStartDatePassed(finalStartDate, currentTime())) {
        return res.status(409).json({
          error: REQUEST_DATES_PASSED_MESSAGE,
          code: "REQUEST_DATES_PASSED",
        });
      }

      // An item that has been given away or swapped is gone: nothing can be accepted for it.
      if (request.item_requests.status === "PENDING") {
        const gone = await goneItemFor(request.item_requests);
        if (gone) return res.status(409).json({ error: ITEM_NO_LONGER_AVAILABLE_MESSAGE, code: ITEM_NO_LONGER_AVAILABLE_CODE, itemId: gone.id, itemName: gone.name });
      }

      // A borrower with an overdue borrow cannot start another.
      if (request.item_requests.requestType === "BORROW") {
        const blockedBorrow = await getBlockingOverdueBorrow(request.item_requests.requesterId);
        if (blockedBorrow) {
          return res.status(403).json(overdueBorrowRestrictionResponse(blockedBorrow));
        }
      }

      // ShareCoins, on the final terms: whoever would pay (the requester for a borrow, the lower-valued side of a swap) is
      // checked whoever clicks Accept. If it is the person accepting they get the Not Enough ShareCoins modal; if it is
      // the other person, the accepter gets only a neutral answer and the payer a private nudge.
      {
        const fundsBlock = await gateRequestFunds(req.user.id, "accept", request.item_requests, request.items);
        if (fundsBlock) return res.status(fundsBlock.status).json(fundsBlock.body);
      }

      // The request is fully accepted when the OWNER accepts a counter (they have final approval authority), and
      // also when the REQUESTER accepts a counter the OWNER proposed: sending it already meant the owner agrees to
      // those terms, so there is nothing left for them to approve. This holds for every request type that can be
      // countered (BORROW, RENT, SWAP). A requester's counter accepted by the owner takes the first path.
      const ownerProposedThisCounter = request.item_requests.counterProposedBy === request.items.ownerId;
      const ownerApprovedInAdvance = !isOwner && ownerProposedThisCounter;
      const requestAccepted = isOwner || ownerApprovedInAdvance;

      if (requestAccepted) {
        const conflict = await findReservationConflict(request.item_requests);
        if (conflict) {
          return res.status(409).json({ error: ITEM_ALREADY_COMMITTED_MESSAGE, code: ITEM_ALREADY_COMMITTED_CODE, conflictingRequestId: conflict.requestId, itemId: conflict.itemId });
        }
      }

      const termsFields = {
        negotiationStatus: "terms_accepted" as const,
        status: requestAccepted ? "ACCEPTED" : request.item_requests.status,
        deliveryMethod: finalDeliveryMethod,
        depositMethod: finalDepositMethod,
        startDate: finalStartDate,
        endDate: finalEndDate,
        termsAcceptedAt: new Date(),
        ...(requestAccepted ? { acceptedAt: new Date() } : {}),
      };
      let updated: typeof itemRequests.$inferSelect;
      if (requestAccepted) {
        // The accept reserves the payer's ShareCoins in the same transaction (sharecoin-funds.ts).
        let accepted: Awaited<ReturnType<typeof acceptWithFunds<typeof itemRequests.$inferSelect>>>;
        try {
          accepted = await acceptWithFunds({
          request: request.item_requests,
          item: request.items,
          borrowAllowance: true,
          commit: async (tx) => {
            if (request.item_requests.status !== "ACCEPTED") await assertNoOtherAcceptedRequest(tx, request.items.id, requestId);
            const [row] = await tx
              .update(itemRequests)
              .set(termsFields)
              .where(and(eq(itemRequests.id, requestId), eq(itemRequests.status, request.item_requests.status)))
              .returning();
            return row ?? null;
          },
          });
        } catch (error) {
          if (error instanceof ItemHasAcceptedRequestError) {
            return res.status(409).json({ code: ITEM_HAS_ACCEPTED_REQUEST_CODE, error: ITEM_HAS_ACCEPTED_REQUEST_OTHER_MESSAGE, conflictingRequestId: error.blockingRequestId, itemId: request.items.id });
          }
          throw error;
        }
        if (!accepted.ok) {
          const block = await acceptFailureResponse({ reason: accepted.reason, actorId: req.user.id, request: request.item_requests, item: request.items });
          return res.status(block.status).json(block.body);
        }
        updated = accepted.value;
      } else {
        [updated] = await db.update(itemRequests).set(termsFields).where(eq(itemRequests.id, requestId)).returning();
      }

      // Generate handoff PIN when owner formally accepts
      if (requestAccepted) {
        try { await issueHandoffPin(requestId); } catch (_) {}
      }

      // If owner accepted, create delivery arrangement so requester can proceed to deposit
      if (requestAccepted && finalDeliveryMethod && finalDepositMethod) {
        try {
          await db.insert(deliveryArrangements).values({
            requestId,
            deliveryType: "SELF_ARRANGE",
            deliveryMethod: finalDeliveryMethod,
            depositMethod: finalDepositMethod,
            securityDeposit: request.items.replacementValue?.toString() || "50",
            status: "PENDING",
          });
        } catch (_) {
          // Arrangement may already exist — ignore duplicate
        }
      }

      const acceptedTerms = {
        deliveryMethod: updated.deliveryMethod,
        depositMethod: updated.depositMethod,
        startDate: updated.startDate,
        endDate: updated.endDate,
      };
      if (ownerApprovedInAdvance) {
        // "You accepted the new terms", then "<owner> accepted the request" (the owner's agreement came with the counter).
        const ownerId = request.items.ownerId!;
        await logRequestEvent(req.user.id, ownerId, requestId, "terms_accepted", { ...acceptedTerms, acceptedByRole: "requester" });
        await logRequestEvent(ownerId, req.user.id, requestId, "request_accepted", { ...acceptedTerms, acceptedByRole: "owner" });
      } else {
        await logRequestEvent(req.user.id, otherUserId, requestId,
          requestAccepted ? "request_accepted" : "terms_accepted",
          { ...acceptedTerms, acceptedByRole: isOwner ? "owner" : "requester" }
        );
      }

      // The lifecycle event above is the canonical chat message. Do not add a
      // second system stamp for the same acceptance/terms action.

      if (requestAccepted) {
        await postAcceptedMeetupMessage(request.items.ownerId!, request.item_requests.requesterId, requestId, request.item_requests.requestType, updated.startDate);
      }

      // Notification message: for in-person BORROW deposit, skip deposit step messaging
      const inPersonBorrowDeposit =
        requestAccepted &&
        request.item_requests.requestType === "BORROW" &&
        finalDepositMethod === "in_person";

      const requesterAcceptedOwnersTerms = ownerApprovedInAdvance
        ? inPersonBorrowDeposit
          ? `"${request.items.name}" — your new terms were accepted. Meet up and exchange the deposit in person.`
          : isSwap
            ? `"${request.items.name}" — your new terms were accepted.`
            : `"${request.items.name}" — your new terms were accepted. The borrower will pay the deposit next.`
        : null;
      await db.insert(notifications).values({
        userId: otherUserId,
        type: requestAccepted && !ownerApprovedInAdvance ? "request_accepted" : "terms_accepted",
        title: requestAccepted && !ownerApprovedInAdvance ? "Request Accepted" : "Terms Accepted",
        message: requesterAcceptedOwnersTerms ?? (requestAccepted
          ? inPersonBorrowDeposit
            ? `"${request.items.name}" — meet up and exchange the deposit in person.`
            : `"${request.items.name}" — pay your deposit to confirm.`
          : "Your terms were accepted. Accept or decline to proceed."),
        itemId: request.items.id,
        requestId,
      });
      // Native push for terms negotiation updates
      const termsTitle = requestAccepted && !ownerApprovedInAdvance ? "Request Accepted" : "Terms Accepted";
      const termsBody = requesterAcceptedOwnersTerms ?? (requestAccepted
        ? inPersonBorrowDeposit
          ? `"${request.items.name}" — meet up and exchange the deposit in person.`
          : `"${request.items.name}" — pay your deposit to confirm.`
        : "Your terms were accepted. Accept or decline to proceed.");
      sendPushToUser(otherUserId, {
        title: termsTitle,
        body: termsBody,
        data: { screen: "chat", chatUserId: req.user.id, requestId, itemId: request.items.id },
      }, "requests").catch(() => {});

      // For BORROW with in-person deposit, skip the in-app deposit step entirely
      let finalRequest = updated;
      if (inPersonBorrowDeposit) {
        const [advanced] = await db
          .update(itemRequests)
          .set({ status: "DEPOSIT_CONFIRMED", ...(await inPersonDepositFields(requestId)) })
          .where(eq(itemRequests.id, requestId))
          .returning();
        if (advanced) finalRequest = advanced;
      }

      return res.json({
        success: true,
        request: finalRequest,
        ownerAccepted: isOwner,
        requestAccepted,
        message: ownerApprovedInAdvance
          ? inPersonBorrowDeposit
            ? "Terms accepted! Meet up and exchange the deposit in person."
            : "Terms accepted! Pay your deposit to confirm."
          : requestAccepted
            ? inPersonBorrowDeposit
              ? "Request accepted! Meet up and exchange the deposit in person."
              : "Request accepted! The requester can now pay their deposit."
            : "You've accepted the new terms. Waiting for owner to accept.",
      });
    } else {
      const [updated] = await db
        .update(itemRequests)
        .set({ negotiationStatus: "terms_declined", status: "CANCELLED", termsDeclinedAt: new Date() })
        .where(eq(itemRequests.id, requestId))
        .returning();
      await releaseHold(db, requestId, "cancelled");

      await logRequestEvent(req.user.id, otherUserId, requestId, "terms_declined", {
        declinedByRole: isOwner ? "owner" : "requester",
      });

      await db.insert(notifications).values({
        userId: otherUserId,
        type: "terms_declined",
        title: "Terms Declined",
        message: "The other party declined. The request has been cancelled.",
        itemId: request.items.id,
        requestId,
      });
      sendPushToUser(otherUserId!, {
        title: "Terms Declined",
        body: "The other party declined. The request has been cancelled.",
        data: { screen: "chat", chatUserId: req.user.id, requestId, itemId: request.items.id },
      }, "requests").catch(() => {});

      return res.json({ success: true, request: updated, message: "Request cancelled" });
    }
  });

  // Fetch swap-eligible items for a user (for counter-proposal item picker)
  // Returns items that are: isAvailable, isSwappable, not in active locked transactions, not archived
  app.get("/api/swap-eligible-items", async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const partnerId = req.query.partnerId ? parseInt(req.query.partnerId as string) : null;
    const userId = partnerId ?? req.user.id;

    // Items held by an accepted request (as the listing item or on either side of an accepted swap) cannot be offered.
    const lockedItemIds = [...(await heldItemIdSet())];

    const eligibleItems = await db
      .select({
        id: items.id,
        name: items.name,
        photos: items.photos,
        tier: items.tier,
        shareCoinPrice: items.shareCoinPrice,
        originalValue: items.originalValue,
        ownerId: items.ownerId,
      })
      .from(items)
      .where(
        and(
          eq(items.ownerId, userId),
          eq(items.isAvailable, true),
          eq(items.isSwappable, true),
          // Swapped or given away: gone, the same rule accepting uses.
          notPassedOnItemSql,
          lockedItemIds.length > 0 ? notInArray(items.id, lockedItemIds) : undefined
        )
      );

    res.json(eligibleItems);
  });

  // A handoff is confirmed only by entering the code (POST /api/requests/:requestId/verify-pin): the owner shows it, the other person
  // enters it. There is no confirmation without the code, for a borrow, rental, swap or gift.
  app.post("/api/requests/:requestId/confirm-gift-handoff", csrfProtection, (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    return res.status(403).json({ code: HANDOFF_PIN_REQUIRED_CODE, error: HANDOFF_PIN_REQUIRED_MESSAGE });
  });

  // Create Stripe payment authorization hold for security deposit
  app.post("/api/stripe/create-deposit-hold", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const dealStripe = (options.stripe ?? stripe) as typeof stripe;
    try {
      const requestId = Number(req.body?.requestId);
      if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid request ID" });
      // An in-app borrow with no recorded maximum charge (switched from in-person by a counter-offer) needs the borrower's acknowledgment first.
      const termsBlock = await ensureNonReturnTerms(requestId, req.user.id, req.body?.replacementValueAcknowledged === true);
      if (termsBlock) return res.status(termsBlock.status).json(termsBlock.body);
      if (!(await cardIsUsableBeforeCharge(dealStripe as any, dbCardStore, req.user.id))) {
        return res.status(400).json({ error: READD_CARD_MESSAGE, code: "CARD_STALE" });
      }
      const result = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${requestId} FOR UPDATE`);
        const [row] = await tx.select({ request: itemRequests, item: items, reputation: users.trustScore })
          .from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).innerJoin(users, eq(users.id, itemRequests.requesterId))
          .where(eq(itemRequests.id, requestId)).limit(1);
        if (!row) return { status: 404, body: { error: "Request not found" } };
        if (row.request.requesterId !== req.user.id || row.request.requestType !== "BORROW" || row.request.status !== "ACCEPTED") {
          return { status: 403, body: { error: "Only the accepted borrower may prepare this deposit" } };
        }
        // A hold is placed late (it lasts about a week): the button opens at 12:00 AM Vancouver time the day before the start date.
        if (depositNotYetOpen(row.request)) {
          const opensAt = holdDepositOpensAt(row.request)!;
          return { status: 409, body: { code: DEPOSIT_NOT_OPEN_CODE, error: depositNotOpenMessage(opensAt), opensAt: opensAt.toISOString() } };
        }
        const calculation = computeAuthoritativeBorrowDeposit(row.item, row.reputation);
        const protectionEnd = requiredDepositProtectionEnd(row.request.endDate);
        // A borrow of 4 days or more takes its deposit as a refundable charge, not a hold (deposit-bands.ts, MAX_HELD_BORROW_DAYS).
        const longBorrow = borrowDepositMode(borrowDays(row.request.startDate, row.request.endDate)) === "refundable_charge";
        if (longBorrow || (protectionEnd && protectionEnd.getTime() > Date.now() + PRECHECK_AUTHORIZATION_WINDOW_HOURS * 3600000)) {
          await tx.update(itemRequests).set({ depositMode: "refundable_charge", depositSelectionState: "consent_required", depositSelectionReason: longBorrow ? "borrow_exceeds_hold_length" : "request_exceeds_authorization_window", depositRequiredProtectionEnd: protectionEnd }).where(eq(itemRequests.id, requestId));
          return { status: 409, body: refundableConsentBody(requestId, calculation.amount, protectionEnd, longBorrow ? "borrow_exceeds_hold_length" : "request_exceeds_authorization_window", "borrow", borrowProcessingFee(calculation.amount, "refundable_charge")) };
        }
        // The borrower's ShareCoins must be reserved for this borrow before a card is touched (normally done at accept).
        {
          const funds = await ensureFundsHeld({ actorId: req.user.id, request: row.request, item: row.item }, tx);
          if (funds.block) return { status: funds.block.status, body: funds.block.body };
        }
        const [userRecord] = await tx.select({ stripeCustomerId: users.stripeCustomerId, stripePaymentMethodId: users.stripePaymentMethodId })
          .from(users).where(eq(users.id, req.user.id)).limit(1);
        if (!userRecord?.stripeCustomerId || !userRecord.stripePaymentMethodId) {
          return { status: 400, body: { error: "No payment method on file. Please add a card in Settings." } };
        }
        const holdCurrency = currencyForNewCharge(row.request);
        await stampPaymentCurrency(tx, requestId, row.request, holdCurrency);
        const holdParameters: Stripe.PaymentIntentCreateParams = {
          amount: calculation.amount * 100,
          currency: holdCurrency,
          capture_method: "manual",
          customer: userRecord.stripeCustomerId,
          payment_method: userRecord.stripePaymentMethodId,
          confirm: true,
          off_session: true,
          metadata: {
            type: "borrow_security_deposit", requestId: String(requestId), userId: String(req.user.id),
            depositAmount: String(calculation.amount),
          },
          description: depositCopy.stripeHoldDescription(requestId),
        };
        let paymentIntent: Stripe.PaymentIntent;
        try {
          ({ paymentIntent } = await prepareDepositAuthorization({
            stripeClient: dealStripe,
            attemptNumber: row.request.depositHoldAttemptNum || 0,
            paymentIntentId: row.request.depositHoldAttemptId,
            // The payload hash keeps a changed card/description/metadata from reusing a key Stripe bound to different parameters.
            keyForAttempt: (number) => depositHoldIdempotencyKey(`borrow-deposit-hold-${requestId}-${calculation.amount * 100}`, holdParameters, number),
            onAttempt: async ({ attemptNumber, paymentIntentId }) => {
              await tx.update(itemRequests).set({
                depositHoldAttemptNum: attemptNumber,
                depositHoldAttemptId: paymentIntentId,
              }).where(eq(itemRequests.id, requestId));
            },
            parameters: holdParameters,
          }));
        } catch (error: any) {
          // Commit the known attempt even after an indeterminate provider error.
          // A retry must inspect/replay that attempt, not create a second hold.
          if (isCardVerificationRequired(error)) {
            req.log.warn({ requestId, userId: req.user.id, stripeCode: error?.code ?? error?.raw?.code }, "deposit hold needs bank verification (3D Secure)");
            return { status: 402, body: { code: CARD_VERIFICATION_REQUIRED_CODE, error: CARD_VERIFICATION_MESSAGE } };
          }
          req.log.error({ err: error, requestId }, "Error preparing borrow deposit");
          return { status: 500, body: publicPaymentFailure(error) };
        }
        if (paymentIntent.status === "requires_action") {
          // The bank wants the cardholder to authenticate: not a short hold window, so no fallback to a charge. Release the attempt.
          try { await dealStripe.paymentIntents.cancel(paymentIntent.id); } catch (_) {}
          req.log.warn({ requestId, userId: req.user.id }, "deposit hold needs bank verification (3D Secure)");
          return { status: 402, body: { code: CARD_VERIFICATION_REQUIRED_CODE, error: CARD_VERIFICATION_MESSAGE } };
        }
        const captureBefore = getPaymentIntentCaptureBefore(paymentIntent);
        if (paymentIntent.status !== "requires_capture" || !captureBefore || (protectionEnd && captureBefore < protectionEnd)) {
          if (paymentIntent.status === "requires_capture") await dealStripe.paymentIntents.cancel(paymentIntent.id);
          await tx.update(itemRequests).set({ depositMode: "refundable_charge", depositSelectionState: "consent_required", depositSelectionReason: "authorization_window_insufficient", depositRequiredProtectionEnd: protectionEnd }).where(eq(itemRequests.id, requestId));
          return { status: 409, body: refundableConsentBody(requestId, calculation.amount, protectionEnd, "authorization_window_insufficient", "borrow", borrowProcessingFee(calculation.amount, "refundable_charge")) };
        }
        await tx.update(itemRequests).set({ depositHoldAttemptId: paymentIntent.id, depositMode: "authorization", depositSelectionState: "hold_attempted", depositSelectionReason: null, depositRequiredProtectionEnd: protectionEnd }).where(eq(itemRequests.id, requestId));
        return { status: 200, body: { paymentIntentId: paymentIntent.id, depositAmount: calculation.amount, baseDepositAmount: calculation.base, discountPercentage: calculation.discount, trustScore: calculation.trust, depositMode: "authorization", captureBefore: captureBefore.toISOString() } };
      });
      res.status(result.status).json(result.body);
    } catch (error: any) {
      console.error("Error creating deposit hold:", error);
      res.status(500).json(publicPaymentFailure(error));
    }
  });

  // Charge platform fee immediately (separate from the authorization hold)
  app.post("/api/stripe/charge-platform-fee", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const dealStripe = (options.stripe ?? stripe) as typeof stripe;
    try {
      const { platformFeeAmount, requestId } = req.body;
      // A borrow's processing fee is the server's: nothing for a held deposit, and for a refundable charge it is charged with the
      // deposit (confirmRefundableDeposit), at the amount worked out from the deposit, never one sent by the app.
      const [feeRequest] = await db.select({ requestType: itemRequests.requestType }).from(itemRequests).where(eq(itemRequests.id, Number(requestId))).limit(1);
      if (feeRequest?.requestType === "BORROW") return res.json({ chargeId: null, amount: 0, waived: false, notRequired: true });
      if (!platformFeeAmount || platformFeeAmount <= 0) {
        return res.status(400).json({ error: "Invalid platform fee amount" });
      }

      const [userRecord] = await db
        .select({ stripeCustomerId: users.stripeCustomerId, stripePaymentMethodId: users.stripePaymentMethodId })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!userRecord?.stripeCustomerId || !userRecord?.stripePaymentMethodId) {
        return res.status(400).json({ error: "No payment method on file. Please add a card in Settings." });
      }
      if (!(await cardIsUsableBeforeCharge(dealStripe as any, dbCardStore, req.user.id))) {
        return res.status(400).json({ error: READD_CARD_MESSAGE, code: "CARD_STALE" });
      }

      // The fee is charged in the request's own currency: a USD request in progress stays USD.
      const feeCurrency = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${Number(requestId)} FOR UPDATE`);
        const [feeRequest] = await tx.select().from(itemRequests).where(eq(itemRequests.id, Number(requestId))).limit(1);
        if (!feeRequest) return PLATFORM_CURRENCY;
        const currency = currencyForNewCharge(feeRequest);
        await stampPaymentCurrency(tx, feeRequest.id, feeRequest, currency);
        return currency;
      });

      // Immediate capture — this is the real charge (not a hold)
      const paymentIntent = await dealStripe.paymentIntents.create({
        // Enforce Stripe's minimum charge (50 cents)
        amount: Math.max(50, Math.round(platformFeeAmount * 100)),
        currency: feeCurrency,
        customer: userRecord.stripeCustomerId,
        payment_method: userRecord.stripePaymentMethodId,
        confirm: true,
        off_session: true,
        metadata: {
          type: "platform_fee",
          request_id: requestId.toString(),
          user_id: req.user.id.toString(),
        },
        description: `ShareSwap platform fee for request #${requestId}`,
      });

      res.json({ chargeId: paymentIntent.id, amount: platformFeeAmount });
    } catch (error: any) {
      console.error("Error charging platform fee:", error);
      res.status(500).json(publicPaymentFailure(error));
    }
  });

  // Capture deposit (charge for damage/non-return)
  app.post("/api/stripe/capture-deposit", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }
    return res.status(410).json({
      error: "Direct deposit capture is disabled. Resolve deposits through the request dispute workflow.",
    });
  });

  // Cancel deposit hold (refund on safe return)
  app.post("/api/stripe/cancel-deposit", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }
    return res.status(410).json({
      error: "Direct deposit cancellation is disabled. Release deposits through the request return or cancellation workflow.",
    });
  });

  // =====================================
  // RENTAL PRICE PREFILL
  // =====================================

  // What the owner's rental rate and security deposit start as: the weekly rate (the category's share of the item's replacement value)
  // and the deposit (the deposit band's share, never more than the item is worth). It uses only the item's own value on the server (the
  // AI value, or the fallback); nothing the app sends, and no default. An item with no value cannot be rented. The owner can edit both.
  app.get("/api/rental-pricing-suggestion", async (req: any, res) => {
    if (!req.isAuthenticated() || !req.user) return res.sendStatus(401);
    try {
      const itemId = parseInt(String(req.query.itemId));
      if (!Number.isInteger(itemId)) return res.status(400).json({ error: "itemId is required" });
      const [item] = await db.select().from(items).where(eq(items.id, itemId));
      if (!item || item.isDeleted) return res.status(404).json({ error: "Item not found" });
      if (item.ownerId !== req.user.id) return res.status(403).json({ error: "You can only price your own items" });
      const value = Number(item.replacementValue);
      if (!(value > 0)) {
        return res.status(409).json({ code: "NO_REPLACEMENT_VALUE", error: "This item has no value yet, so it can't be rented." });
      }
      if (exceedsBorrowRentCap(value)) return res.status(409).json({ code: "OVER_BORROW_RENT_CAP", error: BORROW_RENT_CAP_MESSAGE });
      return res.json({
        currency: item.valuationCurrency,
        valuationSource: item.valuationSource,
        replacementValue: value,
        suggestedWeeklyRate: defaultWeeklyRate(value, item.category || item.itemType),
        suggestedDeposit: defaultRentalDeposit(value),
      });
    } catch (error) {
      console.error("Error calculating rental price prefill:", error);
      res.status(500).json({ error: "Failed to calculate rental prices" });
    }
  });

  // The owner's yes to a value the AI worked out while they were away (the AI could not be reached when they listed): borrow and/or rent go live.
  app.post("/api/items/:id/confirm-valuation", csrfProtection, async (req: any, res) => {
    if (!req.isAuthenticated() || !req.user) return res.sendStatus(401);
    const itemId = parseInt(req.params.id);
    if (!Number.isInteger(itemId)) return res.status(400).json({ error: "Invalid item" });
    const result = await confirmPendingValuation(itemId, req.user.id);
    if (!result.ok) return res.status(result.status).json({ error: result.error, code: result.code });
    return res.json(result.item);
  });

  // =====================================
  // RENTAL BALANCE & PAYOUT ENDPOINTS
  // =====================================

  // The wallet: balance, pending, what is owed from payment disputes, and a page of its history (newest first).
  // ?limit= (default 20, at most 100) and ?cursor= (the nextCursor of the previous page).
  app.get("/api/wallet", async (req, res): Promise<any> => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      return res.json(await getWalletSummary(req.user.id, { limit: parsePageLimit(req.query.limit), cursor: parseCursor(req.query.cursor) }));
    } catch (error) {
      console.error("Error fetching wallet:", error);
      return res.status(500).json({ error: "Failed to fetch wallet" });
    }
  });

  // Get user's rental balance and payout history
  app.get("/api/rental-balance", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      // Get user's balance
      const [user] = await db
        .select({
          rentalBalance: users.rentalBalance,
          pendingRentalBalance: users.pendingRentalBalance,
          stripeConnectedAccountId: users.stripeConnectedAccountId,
        })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      // Get recent payout history
      const payouts = await db
        .select({
          id: rentalPayouts.id,
          requestId: rentalPayouts.requestId,
          amount: rentalPayouts.amount,
          rentalAmount: rentalPayouts.rentalAmount,
          platformFee: rentalPayouts.platformFee,
          processingFee: rentalPayouts.processingFee,
          netAmount: rentalPayouts.netAmount,
          status: rentalPayouts.status,
          disputeStatus: rentalPayouts.disputeStatus,
          releasedAt: rentalPayouts.releasedAt,
          paidOutAt: rentalPayouts.paidOutAt,
          createdAt: rentalPayouts.createdAt,
        })
        .from(rentalPayouts)
        .where(eq(rentalPayouts.userId, req.user.id))
        .orderBy(desc(rentalPayouts.createdAt))
        .limit(50);

      res.json({
        balance: {
          available: parseFloat(user?.rentalBalance || "0"),
          pending: parseFloat(user?.pendingRentalBalance || "0"),
          total: parseFloat(user?.rentalBalance || "0") + parseFloat(user?.pendingRentalBalance || "0"),
        },
        hasConnectedAccount: !!user?.stripeConnectedAccountId,
        payouts,
      });
    } catch (error: any) {
      console.error("Error fetching rental balance:", error);
      res.status(500).json({ error: "Failed to fetch balance" });
    }
  });

  // Request payout to bank account. The wallet balance is reserved atomically before Stripe is called
  // (see rental-payout-service.ts); sending { payoutId } retries an unfinished withdrawal under the same
  // Stripe idempotency key instead of reserving the money again.
  app.post("/api/rental-balance/payout", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const { amount, payoutId } = req.body;
      const payoutStripe = (options.stripe ?? stripe) as PayoutStripeClient;

      const [user] = await db
        .select({
          rentalBalance: users.rentalBalance,
          stripeConnectedAccountId: users.stripeConnectedAccountId,
          email: users.username,
          deletionRequestedAt: users.deletionRequestedAt,
        })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!user?.stripeConnectedAccountId) {
        return res.status(400).json({
          error: "Please set up your payout method first",
          code: "NO_PAYOUT_METHOD"
        });
      }

      let payoutRow: PayoutRow;
      if (payoutId !== undefined && payoutId !== null) {
        const retry = await findRetryablePayout(req.user.id, Number(payoutId), currentTime());
        if ("failure" in retry) {
          const { status, error, code, payoutId: failedId } = retry.failure;
          return res.status(status).json({ error, code, payoutId: failedId });
        }
        payoutRow = retry.row;
      } else {
        const requestedAmount = parseFloat(amount);
        if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
          return res.status(400).json({ error: "Invalid payout amount" });
        }
        const cents = Math.round(requestedAmount * 100);
        // The deletion flow offers a balance of $1 to $10 as a withdrawal with the minimum waived, for the whole balance.
        // Only the server's own record of a deletion request grants it; nothing in the request body can.
        const waived = !!user.deletionRequestedAt && minimumWaiverApplies(cents, Math.round(parseFloat(user.rentalBalance || "0") * 100));
        if (cents < MIN_PAYOUT * 100 && !waived) {
          return res.status(400).json({ error: "Minimum payout amount is $10" });
        }
        const reserved = await reservePayout(req.user.id, cents);
        if (!reserved) {
          return res.status(400).json({ error: "Insufficient balance" });
        }
        payoutRow = reserved;
      }

      const outcome = await sendPayout(payoutRow, user.stripeConnectedAccountId, payoutStripe, currentTime());
      if (!outcome.ok) {
        return res.status(outcome.status).json({ error: outcome.error, code: outcome.code, payoutId: outcome.payoutId });
      }

      const paidAmount = parseFloat(outcome.payout.netAmount);

      // Notify owner
      await db.insert(notifications).values({
        userId: req.user.id,
        type: "payment_received",
        title: "Payout Sent",
        message: `$${paidAmount.toFixed(2)} is on its way — arrives in 2–5 business days.`,
        isRead: false,
      });
      sendPushToUser(req.user.id, {
        title: "Payout Sent",
        body: `$${paidAmount.toFixed(2)} is on its way — arrives in 2–5 business days.`,
        data: { screen: "notifications" },
      }, "payments").catch(() => {});

      res.json({
        success: true,
        message: `$${paidAmount.toFixed(2)} payout initiated. Funds arrive in 2–5 business days.`,
        payout: {
          id: outcome.payout.id,
          amount: paidAmount,
          status: 'paid_out',
          stripeTransferId: outcome.transferId,
          estimatedArrival: new Date(currentTime().getTime() + 4 * 24 * 60 * 60 * 1000),
        },
      });
    } catch (error: any) {
      if (error instanceof RecoveryDebtBlocksWithdrawal) {
        return res.status(403).json({
          error: `You owe ShareSwap $${(error.owedCents / 100).toFixed(2)} (recorded by our team), so withdrawals are paused until it is paid. Your new earnings pay it off first.`,
          code: RECOVERY_DEBT_WITHDRAWAL_CODE,
        });
      }
      console.error("Error processing payout:", error);
      res.status(500).json({ error: "Failed to process payout" });
    }
  });

  // ── Stripe Connect Express ────────────────────────────────────────────────────

  // https pages Stripe sends the user back to after Connect onboarding; they hand the user on to the app.
  const connectTokenSecret = () => process.env.SESSION_SECRET || process.env.REPL_ID || "connect-secret-fallback";
  app.get(CONNECT_RETURN_PATH, connectReturnHandler());
  app.get(CONNECT_REFRESH_PATH, connectRefreshHandler({
    secret: connectTokenSecret,
    baseUrl: (req) => `${req.headers['x-forwarded-proto'] || req.protocol}://${req.headers['x-forwarded-host'] || req.get('host')}`,
    getAccountId: async (userId) => {
      const [u] = await db.select({ id: users.stripeConnectedAccountId }).from(users).where(eq(users.id, userId)).limit(1);
      return u?.id ?? null;
    },
    createLink: (args) => stripe.accountLinks.create({ ...args, type: 'account_onboarding' }),
  }));

  // Create/retrieve a Connect Express account and return the hosted onboarding URL
  app.post("/api/stripe/connect/onboard", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const [user] = await db
        .select({ stripeConnectedAccountId: users.stripeConnectedAccountId, email: users.username, displayName: users.displayName })
        .from(users).where(eq(users.id, req.user.id)).limit(1);

      let accountId = user?.stripeConnectedAccountId;

      if (!accountId) {
        const account = await stripe.accounts.create({
          type: 'express',
          country: 'CA',
          email: user?.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email) ? user.email : undefined,
          capabilities: { transfers: { requested: true } },
          business_type: 'individual',
          settings: { payouts: { schedule: { interval: 'manual' } } },
        });
        accountId = account.id;
        await db.update(users).set({ stripeConnectedAccountId: accountId }).where(eq(users.id, req.user.id));
      }

      // Stripe only takes https URLs: mobile (client: "mobile") gets the API's own return/refresh pages, which hand
      // the user back to the app; web keeps its own pages. Any URL in the request body is ignored.
      const proto = req.headers['x-forwarded-proto'] || req.protocol;
      const host = req.headers['x-forwarded-host'] || req.get('host');
      const { returnUrl, refreshUrl } = connectLinkUrls({ client: req.body?.client, baseUrl: `${proto}://${host}`, userId: req.user.id, secret: connectTokenSecret() });
      const accountLink = await stripe.accountLinks.create({
        account: accountId,
        refresh_url: refreshUrl,
        return_url: returnUrl,
        type: 'account_onboarding',
      });

      res.json({ url: accountLink.url });
    } catch (error: any) {
      console.error("Error creating Stripe Connect onboarding link:", { type: error?.type, code: error?.code, param: error?.param, message: error?.message, requestId: error?.requestId });
      // Stripe Connect not enabled on this platform account
      if (error?.message?.includes('signed up for Connect') || error?.code === 'connect_not_enabled') {
        return res.status(503).json({
          code: "CONNECT_NOT_ENABLED",
          error: "Payout setup is not available right now. Please try again later.",
          message: "Payout setup is not available right now. Please try again later.",
        });
      }
      res.status(500).json({ error: "Failed to start payout setup." });
    }
  });

  // Check Stripe Connect account status
  app.get("/api/stripe/connect/status", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const [user] = await db
        .select({ stripeConnectedAccountId: users.stripeConnectedAccountId })
        .from(users).where(eq(users.id, req.user.id)).limit(1);

      if (!user?.stripeConnectedAccountId) {
        return res.json({ connected: false, payoutsEnabled: false, detailsSubmitted: false, requirementsDue: false, pendingVerification: false });
      }

      try {
        const account = await stripe.accounts.retrieve(user.stripeConnectedAccountId);
        res.json({
          connected: true,
          payoutsEnabled: account.payouts_enabled,
          chargesEnabled: account.charges_enabled,
          detailsSubmitted: account.details_submitted,
          // True only when Stripe is waiting on more information from the user (the app then offers "Finish verification").
          requirementsDue: connectRequirementsDue(account),
          // True when Stripe has something in review.
          pendingVerification: connectPendingVerification(account),
          accountId: account.id,
        });
      } catch (stripeErr: any) {
        if (stripeErr?.code === 'resource_missing') {
          await db.update(users).set({ stripeConnectedAccountId: null }).where(eq(users.id, req.user.id));
          return res.json({ connected: false, payoutsEnabled: false, detailsSubmitted: false, requirementsDue: false, pendingVerification: false });
        }
        throw stripeErr;
      }
    } catch (error: any) {
      console.error("Error fetching Stripe Connect status:", error);
      res.status(500).json({ error: "Failed to fetch payout account status" });
    }
  });

  // =====================================
  // RENTAL TRANSACTION LIFECYCLE ENDPOINTS
  // =====================================

  // Create rental payment hold (deposit + rental fee authorization)
  app.post("/api/rentals/create-payment-hold", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const { requestId, confirmIfSaved } = req.body;

      if (!requestId) {
        return res.status(400).json({ error: "Invalid request parameters" });
      }
      if (await rejectIfHandoffWindowClosed(Number(requestId), res, req.user.id)) return;

      const result = await createRentalPaymentHold({ requestId, userId: req.user.id, confirmIfSaved });
      return res.status(result.status).json(result.body);
    } catch (error: any) {
      console.error("Error creating rental payment hold:", error);
      res.status(500).json(publicPaymentFailure(error));
    }
  });

  // Confirm rental deposit payment
  app.post("/api/requests/:requestId/confirm-rental-deposit", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const requestId = parseInt(req.params.requestId);
      const { paymentIntentId } = req.body;

      if (!paymentIntentId) {
        return res.status(400).json({ error: "Payment intent ID is required" });
      }
      if (await rejectIfHandoffWindowClosed(requestId, res, req.user.id, paymentIntentId)) return;

      const result = await confirmRentalDeposit({ requestId, userId: req.user.id, paymentIntentId });
      // Older core outcomes use top-level error fields; hybrid consent uses an
      // explicit body. Preserve both while clients migrate to the new contract.
      return res.status(result.status).json(result.body ?? result);
    } catch (error: any) {
      if (error?.status) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error("Error confirming rental deposit:", error);
      res.status(500).json({ error: "Failed to confirm rental deposit" });
    }
  });

  // Called only after the requester affirmatively accepts the refundable-deposit
  // disclosure returned by create-payment-hold.
  app.post("/api/requests/:requestId/confirm-refundable-deposit", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = parseInt(req.params.requestId);
      if (!Number.isInteger(requestId)) {
        return res.status(400).json({ error: "Invalid request ID" });
      }
      if (await rejectIfHandoffWindowClosed(requestId, res, req.user.id)) return;
      const termsBlock = await ensureNonReturnTerms(requestId, req.user.id, req.body?.replacementValueAcknowledged === true);
      if (termsBlock) return res.status(termsBlock.status).json(termsBlock.body);
      const result = await confirmRefundableDeposit({ requestId, userId: req.user.id });
      return res.status(result.status).json(result.body);
    } catch (error: any) {
      console.error("Error confirming refundable deposit:", error);
      return res.status(500).json(publicPaymentFailure(error));
    }
  });

  // =====================================
  // BORROW TRANSACTION LIFECYCLE ENDPOINTS
  // =====================================

  // Get request details for deposit modal (after acceptance)
  app.get("/api/requests/:requestId/deposit-details", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const requestId = parseInt(req.params.requestId);
      
      const [request] = await db
        .select({
          request: itemRequests,
          item: items,
          requester: {
            id: users.id,
            username: users.username,
            handle: users.handle,
            trustScore: users.trustScore,
          },
        })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .innerJoin(users, eq(users.id, itemRequests.requesterId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);

      if (!request) {
        return res.status(404).json({ error: "Request not found" });
      }

      // Check if user is the requester
      if (request.request.requesterId !== req.user.id) {
        return res.status(403).json({ error: "Unauthorized" });
      }

      // The requester's trust score; the client works out the deposit discount from its level.
      const trustScore = request.requester.trustScore || 0;
      
      res.json({
        request: request.request,
        item: request.item,
        trustScore,
        deliveryMethod: request.request.deliveryMethod,
        depositMethod: request.request.depositMethod,
      });
    } catch (error: any) {
      console.error("Error fetching deposit details:", error);
      res.status(500).json({ error: "Failed to fetch deposit details" });
    }
  });

  // Pay trust deposit (step 1 after acceptance)
  app.post("/api/requests/:requestId/pay-deposit", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const requestId = parseInt(req.params.requestId);
      if (await rejectIfHandoffWindowClosed(requestId, res, req.user.id, req.body?.paymentIntentId)) return;
      // The trust deposit is a borrow's. A rental pays through /api/rentals/create-payment-hold and confirm-rental-deposit (rental, fee and
      // security deposit in one payment); a swap or gift has no deposit. Checked before anything is recorded, and only for the requester (anyone
      // else falls through to the 403 below).
      {
        const [kind] = await db.select({ requestType: itemRequests.requestType, requesterId: itemRequests.requesterId }).from(itemRequests).where(eq(itemRequests.id, requestId)).limit(1);
        if (kind && kind.requesterId === req.user.id && kind.requestType !== "BORROW") {
          return res.status(400).json({
            code: "TRUST_DEPOSIT_BORROW_ONLY",
            error: kind.requestType === "RENT"
              ? "A rental has no trust deposit. Pay for it with the rental payment, which includes the security deposit."
              : "Only a borrow takes a trust deposit.",
          });
        }
      }
      {
        const termsBlock = await ensureNonReturnTerms(requestId, req.user.id, req.body?.replacementValueAcknowledged === true);
        if (termsBlock) return res.status(termsBlock.status).json(termsBlock.body);
      }
      const { 
        depositAmount, 
        baseDepositAmount, 
        discountPercentage, 
        trustScore,
        paymentIntentId,
        platformFeeChargeId,
      } = req.body;
      
      const [request] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .innerJoin(users, eq(users.id, itemRequests.requesterId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);

      if (!request) {
        return res.status(404).json({ error: "Request not found" });
      }

      // Must be the requester
      if (request.item_requests.requesterId !== req.user.id) {
        return res.status(403).json({ error: "Unauthorized" });
      }

      // Request must be ACCEPTED
      if (request.item_requests.status !== "ACCEPTED") {
        return res.status(400).json({ error: "Request must be accepted before paying deposit" });
      }
      if (paymentIntentId && depositNotYetOpen(request.item_requests)) {
        const opensAt = holdDepositOpensAt(request.item_requests)!;
        return res.status(409).json({ code: DEPOSIT_NOT_OPEN_CODE, error: depositNotOpenMessage(opensAt), opensAt: opensAt.toISOString() });
      }
      const borrowCalculation = request.item_requests.requestType === "BORROW"
        ? computeAuthoritativeBorrowDeposit(request.items, request.users?.trustScore ?? null)
        : null;
      if (borrowCalculation && Number(depositAmount) !== borrowCalculation.amount) {
        return res.status(400).json({ error: "Deposit amount does not match the server-calculated amount" });
      }

      // A borrow's ShareCoins are reserved for it (normally at accept). The amount is the server's, never the client's.
      let heldShareCoins = 0;
      if (request.item_requests.requestType === "BORROW") {
        const funds = await ensureFundsHeld({ actorId: req.user.id, request: request.item_requests, item: request.items });
        if (funds.block) return res.status(funds.block.status).json(funds.block.body);
        heldShareCoins = funds.amount;
      }

      // Read the exact card-network authorization deadline from Stripe. The
      // renewal sweep uses this instead of assuming all holds last seven days.
      let depositAuthorizationExpiresAt: Date | null = null;
      if (paymentIntentId) {
        const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, {
          expand: ["latest_charge"],
        });
        if (paymentIntent.status !== "requires_capture") {
          return res.status(400).json({ error: "Deposit authorization is not active" });
        }
        const requestMetadataId = paymentIntent.metadata.requestId ?? paymentIntent.metadata.request_id;
        const userMetadataId = paymentIntent.metadata.userId ?? paymentIntent.metadata.user_id;
        if (requestMetadataId !== requestId.toString() || userMetadataId !== req.user.id.toString()) {
          return res.status(400).json({ error: "Deposit authorization does not match this request" });
        }
        depositAuthorizationExpiresAt = getPaymentIntentCaptureBefore(paymentIntent);
        const protectionEnd = requiredDepositProtectionEnd(request.item_requests.endDate);
        if (!depositAuthorizationExpiresAt || (protectionEnd && depositAuthorizationExpiresAt < protectionEnd)) {
          await stripe.paymentIntents.cancel(paymentIntentId);
          return res.status(409).json(refundableConsentBody(requestId, borrowCalculation?.amount ?? Number(depositAmount), protectionEnd, "authorization_window_insufficient", "borrow", borrowProcessingFee(borrowCalculation?.amount ?? Number(depositAmount), "refundable_charge")));
        }
      }

      // Update request with deposit info
      const [updated] = await db
        .update(itemRequests)
        .set({
          status: "DEPOSIT_CONFIRMED",
          trustDepositAmount: (borrowCalculation?.amount ?? depositAmount).toString(),
          trustDepositBaseAmount: (borrowCalculation?.base ?? baseDepositAmount)?.toString(),
          trustDiscountPercentage: borrowCalculation?.discount ?? discountPercentage,
          requesterTrustScoreSnapshot: borrowCalculation?.trust ?? trustScore,
          depositStatus: "authorized",
          depositPaymentIntentId: paymentIntentId,
          depositAuthorizedAt: new Date(),
          depositAuthorizationExpiresAt,
          depositMode: "authorization",
          depositSelectionState: "confirmed",
          depositRenewalStatus: paymentIntentId ? "healthy" : null,
          depositRenewalError: null,
          platformFeeChargeId: platformFeeChargeId ?? null,
          shareCoinAmount: heldShareCoins > 0 ? heldShareCoins.toString() : undefined,
        })
        // Conditional so a request that expired (or is being expired) mid-payment is
        // never revived; the fresh authorization is released instead.
        .where(and(
          eq(itemRequests.id, requestId),
          eq(itemRequests.status, "ACCEPTED"),
          isNull(itemRequests.depositOperationToken),
        ))
        .returning();

      if (!updated) {
        await releaseOrphanedHold(requestId, req.user.id, paymentIntentId);
        return res.status(409).json({ error: "This request changed before the deposit could be confirmed. Your card was not charged." });
      }

      // Notify both parties that the deposit authorization is in place (only for in-app Stripe holds)
      if (paymentIntentId) {
        await db.insert(messages).values(depositConfirmedMessage({
          senderId: request.items.ownerId!, receiverId: request.item_requests.requesterId, requestId,
          mode: "authorization", amount: borrowCalculation?.amount ?? Number(depositAmount),
        }));
      }

      res.json({
        success: true,
        request: updated,
        nextStep: "await_handoff",
      });
    } catch (error: any) {
      console.error("Error processing deposit payment:", error);
      res.status(500).json({ error: "Failed to process deposit payment" });
    }
  });

  // Requester withdraws their own PENDING offer (e.g. wrong terms) so they can resend
  app.post("/api/requests/:requestId/withdraw", csrfProtection, async (req: any, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = parseInt(req.params.requestId);
      const [row] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);

      if (!row) return res.status(404).json({ error: "Request not found" });
      if (row.item_requests.requesterId !== req.user.id)
        return res.status(403).json({ error: "Only the requester can withdraw an offer" });
      if (row.item_requests.status !== "PENDING")
        return res.status(400).json({ error: "Can only withdraw pending offers" });

      const [updated] = await db
        .update(itemRequests)
        .set({
          status: "CANCELLED",
          // The cancellation record: a withdrawn PENDING request is free and has no deposit.
          cancelledAt: new Date(),
          cancelledBy: req.user.id,
          cancelledFromStatus: "PENDING",
          cancelReason: "withdrawn",
          cancelledWithPenalty: false,
          cancelDepositState: "none",
        })
        .where(eq(itemRequests.id, requestId))
        .returning();

      // Notify the owner
      await db.insert(notifications).values({
        userId: row.items.ownerId,
        type: "request_withdrawn" as any,
        title: "Offer Withdrawn",
        message: `${publicName(req.user) ?? "Someone"} withdrew their offer for "${row.items.name}".`,
        itemId: row.items.id,
        requestId,
      });

      await logRequestEvent(req.user.id, row.items.ownerId, requestId, "request_cancelled", {
        cancelledByRole: "requester",
        itemName: row.items.name,
      });

      return res.json({
        success: true,
        request: updated,
        prefill: {
          itemId: row.items.id,
          requestType: row.item_requests.requestType,
          startDate: row.item_requests.startDate,
          endDate: row.item_requests.endDate,
          deliveryMethod: row.item_requests.deliveryMethod,
          depositMethod: row.item_requests.depositMethod,
        },
      });
    } catch (err: any) {
      console.error("Error withdrawing request:", err);
      return res.status(500).json({ error: "Failed to withdraw offer" });
    }
  });

  app.post("/api/requests/:requestId/cancel", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const requestId = parseInt(req.params.requestId);
      const { reason } = req.body;

      // BORROW and RENT have their own rules (no penalty; refunds depend on who cancelled): see cancel-service.ts. SWAP and GIFT keep the handler below unchanged.
      if (Number.isInteger(requestId)) {
        const [typed] = await db
          .select({ requestType: itemRequests.requestType })
          .from(itemRequests)
          .where(eq(itemRequests.id, requestId))
          .limit(1);
        if (typed && (CANCELLABLE_REQUEST_TYPES as readonly string[]).includes(typed.requestType)) {
          const result = await cancelBorrowRentRequest(
            {
              requestId,
              actorId: req.user.id,
              reason: req.body?.reason,
            },
            {
              stripe: requestExpiryDeps.stripe,
              onItemFreed: async (itemId, itemName) => { await notifyAvailabilitySubscribers(itemId, itemName); },
              push: (userId, payload) => sendPushToUser(userId, payload, "requests"),
            },
            currentTime(),
          );
          return res.status(result.status).json(result.body);
        }
      }

      const [request] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);

      if (!request) {
        return res.status(404).json({ error: "Request not found" });
      }

      // Check if user is involved in this request
      const isOwner = request.items.ownerId === req.user.id;
      const isRequester = request.item_requests.requesterId === req.user.id;
      
      if (!isOwner && !isRequester) {
        return res.status(403).json({ error: "Unauthorized" });
      }

      // Can only cancel if pre-handoff
      const cancelableStatuses = ["PENDING", "ACCEPTED", "DEPOSIT_CONFIRMED", "HANDOFF_CONFIRMED"];
      if (!cancelableStatuses.includes(request.item_requests.status)) {
        return res.status(400).json({ 
          error: "Cannot cancel request in current status",
          currentStatus: request.item_requests.status
        });
      }

      // A swap or gift can be cancelled by either person while it is accepted, but not once either of them has
      // confirmed the handoff: from then on it finishes, or expires if the other person never confirms.
      if (
        (request.item_requests.requestType === "SWAP" || request.item_requests.requestType === "GIFT") &&
        request.item_requests.status !== "PENDING" &&
        (request.item_requests.ownerConfirmedHandoff || request.item_requests.borrowerConfirmedHandoff)
      ) {
        return res.status(409).json({
          error: "The handoff has already been confirmed, so this can no longer be cancelled.",
          code: "HANDOFF_ALREADY_CONFIRMED",
        });
      }

      const terminalClaim = await claimDepositTerminalAction(requestId, "cancel");
      if (terminalClaim.status !== "claimed") {
        return res.status(409).json({ error: terminalClaim.reason });
      }
      const currentRequest = terminalClaim.request;
      if (!cancelableStatuses.includes(currentRequest.status)) {
        await releaseDepositTerminalClaim(terminalClaim);
        return res.status(409).json({ error: "Request changed before cancellation could complete" });
      }
      try {
        await resolveClaimedDepositIntents(terminalClaim, stripe as any, "cancel");
      } catch (stripeError: any) {
        console.error("Error releasing deposit on cancel:", stripeError);
        await db.update(itemRequests).set({ depositRenewalStatus: "failed" }).where(and(
          eq(itemRequests.id, requestId),
          eq(itemRequests.depositRenewalStatus, "terminal_action"),
          eq(itemRequests.depositOperationToken, terminalClaim.operationToken),
          eq(itemRequests.depositOperationType, terminalClaim.operationType),
        ));
        return res.status(502).json({ error: "Could not release the deposit hold. Please retry." });
      }

      // Update request status to CANCELLED
      const [updated] = await db
        .update(itemRequests)
        .set({
          status: "CANCELLED",
          depositStatus: currentRequest.depositPaymentIntentId ? "released" : null,
          depositReleasedAt: currentRequest.depositPaymentIntentId ? new Date() : null,
          depositPreviousPaymentIntentId: null,
          depositRenewalStatus: null,
          depositOperationToken: null,
          depositOperationType: null,
          // Keep the cancelled thread in the active inbox until the other
          // party reads the cancellation event.
          unarchivedAt: new Date(),
        })
        .where(and(
          eq(itemRequests.id, requestId),
          eq(itemRequests.depositRenewalStatus, "terminal_action"),
          eq(itemRequests.depositOperationToken, terminalClaim.operationToken),
          currentRequest.depositPaymentIntentId
            ? eq(itemRequests.depositPaymentIntentId, currentRequest.depositPaymentIntentId)
            : isNull(itemRequests.depositPaymentIntentId),
        ))
        .returning();
      if (!updated) {
        return res.status(409).json({ error: "Deposit changed before cancellation could complete" });
      }

      // A swap's reserved ShareCoins are free again (a gift holds none).
      await releaseHold(db, requestId, "cancelled");

      // Make item available again
      await db
        .update(items)
        .set({ isAvailable: true, updatedAt: new Date() })
        .where(eq(items.id, request.items.id));
      notifyAvailabilitySubscribers(request.items.id, request.items.name).catch(() => {});

      // Void any held rental payout for this request and reverse the owner's pending balance
      if (request.item_requests.requestType === "RENT") {
        const [heldPayout] = await db
          .select({ id: rentalPayouts.id, netAmount: rentalPayouts.netAmount, userId: rentalPayouts.userId })
          .from(rentalPayouts)
          .where(and(eq(rentalPayouts.requestId, requestId), eq(rentalPayouts.status, "held")))
          .limit(1);

        if (heldPayout) {
          await db
            .update(rentalPayouts)
            .set({ status: "cancelled" })
            .where(eq(rentalPayouts.id, heldPayout.id));

          const reverseAmount = parseFloat(heldPayout.netAmount || "0");
          if (reverseAmount > 0) {
            await db
              .update(users)
              .set({
                pendingRentalBalance: sql`GREATEST(0, COALESCE(${users.pendingRentalBalance}, 0) - ${reverseAmount})`,
              })
              .where(eq(users.id, heldPayout.userId));
          }
          console.log(`Cancelled rental payout of $${reverseAmount.toFixed(2)} for request ${requestId}`);
        }
      }

      const otherPartyId = isOwner ? request.item_requests.requesterId : request.items.ownerId;
      await logRequestEvent(req.user.id, otherPartyId, requestId, "request_cancelled", {
        cancelledByRole: isOwner ? "owner" : "requester",
        itemName: request.items.name,
      });

      const cancelledByLabel = isOwner ? "The owner" : "The borrower";
      const cancelNotice = requestCancelledNotice(request.item_requests.requestType, request.items.name, cancelledByLabel);
      await db.insert(notifications).values({
        userId: otherPartyId,
        type: "request_cancelled",
        title: "Request Cancelled",
        message: cancelNotice,
        itemId: request.items.id,
        requestId,
        isRead: false,
      });
      sendPushToUser(otherPartyId, {
        title: "Request Cancelled",
        body: cancelNotice,
        data: { screen: "chat", chatUserId: req.user.id, requestId, itemId: request.items.id },
      }, "requests").catch(() => {});

      // If a Stripe deposit was held, confirm its release in the chat
      if (request.item_requests.depositPaymentIntentId && request.item_requests.depositMethod !== "in_person") {
        await db.insert(messages).values(depositReleasedMessage({
          senderId: request.items.ownerId!, receiverId: request.item_requests.requesterId, requestId,
          amount: request.item_requests.trustDepositAmount, mode: request.item_requests.depositMode,
        }));
      }

      // Cancelling a swap or a gift is free for everyone, at any time, and refunds nothing because nothing was charged.
      // (BORROW and RENT never reach this handler: cancel-service.ts decides theirs.)
      res.json({
        success: true,
        request: updated,
        depositReleased: !!request.item_requests.depositPaymentIntentId,
        message: request.item_requests.requestType === "SWAP" ? "Swap cancelled." : "Gift cancelled.",
      });
    } catch (error: any) {
      console.error("Error cancelling request:", error);
      res.status(500).json({ error: "Failed to cancel request" });
    }
  });

  // A handoff is confirmed only by entering the code (POST /api/requests/:requestId/verify-pin): the owner shows it, the other person
  // enters it. There is no confirmation without the code, for a borrow, rental, swap or gift.
  app.post("/api/requests/:requestId/handoff", csrfProtection, (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    return res.status(403).json({ code: HANDOFF_PIN_REQUIRED_CODE, error: HANDOFF_PIN_REQUIRED_MESSAGE });
  });

  // Owner fetches their handoff PIN (owner-only, never returned to borrower in regular request payload)
  app.get("/api/requests/:requestId/handoff-pin", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = parseInt(req.params.requestId);
      const [request] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);

      if (!request) return res.status(404).json({ error: "Request not found" });
      if (request.items.ownerId !== req.user.id) return res.status(403).json({ error: "Only the owner can view the Pickup PIN" });
      if (await rejectIfHandoffWindowClosed(requestId, res, req.user.id)) return;

      const pin = (request.item_requests as any).handoffPin;
      const pinExpiresAt = (request.item_requests as any).pinExpiresAt;
      const pinUsed = (request.item_requests as any).pinUsed;

      if (!pin) return res.status(404).json({ error: "No Pickup PIN has been made for this request" });

      // The owner's code stays hidden until the borrower has paid in the app: the deposit hold for a borrow of 3 days or less, the
      // refundable charge for a longer borrow, and the one rental payment (rental + deposit + fees) for a rental.
      const unpaidInApp = request.item_requests.status === "ACCEPTED"
        && ((request.item_requests.depositMethod ?? "in_app") === "in_app")
        && (request.item_requests.requestType === "BORROW" || request.item_requests.requestType === "RENT");
      if (unpaidInApp) {
        const message = isHoldBorrow(request.item_requests) ? OWNER_CODE_WAITING_FOR_HOLD : OWNER_CODE_WAITING_FOR_PAYMENT;
        return res.json({ pin: null, pinExpiresAt, pinUsed, expired: false, waitingForDeposit: true, message });
      }

      // Borrows and rentals cannot be handed off before 12:00 AM (Vancouver time) the day before the start: say when it opens, not the code.
      // (An unpaid in-app deposit keeps its own message above.)
      if (handoffNotYetOpen(request.item_requests)) {
        const opensAt = handoffOpensAt(request.item_requests)!;
        return res.json({ pin: null, pinExpiresAt, pinUsed, expired: false, handoffNotYetOpen: true, handoffOpensAt: opensAt.toISOString(), message: handoffNotOpenMessage(opensAt) });
      }

      const expired = pinExpiresAt && new Date(pinExpiresAt) < new Date();
      return res.json({ pin: expired ? null : pin, pinExpiresAt, pinUsed, expired: !!expired });
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch the Pickup PIN" });
    }
  });

  // What the handoff screens need: the one-code switch, the other person's name
  // ("Ask [owner] for the handoff code") and, during a lockout, when entry opens again. Either person on the request.
  app.get("/api/requests/:requestId/handoff-code-state", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = parseInt(req.params.requestId);
      const [request] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);
      if (!request) return res.status(404).json({ error: "Request not found" });
      const isOwner = request.items.ownerId === req.user.id;
      const isRequester = request.item_requests.requesterId === req.user.id;
      if (!isOwner && !isRequester) return res.status(403).json({ error: "Unauthorized" });
      const otherId = isOwner ? request.item_requests.requesterId : request.items.ownerId;
      const [other] = otherId
        ? await db.select({ displayName: users.displayName, username: users.username }).from(users).where(eq(users.id, otherId)).limit(1)
        : [];
      const lockedUntil: Date | null = (request.item_requests as any).pinLockedUntil ?? null;
      const locked = !!lockedUntil && lockedUntil.getTime() > Date.now() && handoffOneCodeEnabled();
      const opensAt = handoffOpensAt(request.item_requests);
      const notYetOpen = handoffNotYetOpen(request.item_requests);
      res.json({
        ...handoffClientFlags(),
        // When the handoff opens (borrows and rentals only), and whether it is still shut: the screens show "Handoff opens Dec 7." until then.
        handoffOpensAt: opensAt ? opensAt.toISOString() : null,
        handoffNotYetOpen: notYetOpen,
        handoffNotOpenMessage: notYetOpen && opensAt ? handoffNotOpenMessage(opensAt) : null,
        role: isOwner ? "owner" : "requester",
        otherName: publicName(other) || (isOwner ? "the requester" : "the owner"),
        locked,
        lockedUntil: locked ? lockedUntil : null,
        minutesRemaining: locked ? Math.max(1, Math.ceil((lockedUntil!.getTime() - Date.now()) / 60_000)) : 0,
      });
    } catch (error) {
      res.status(500).json({ error: "Failed to load the handoff state" });
    }
  });

  // Should this person be asked to leave a review for a completed request they were not watching when it completed (for example the
  // owner when the other person entered the handoff code)? Same rules as the chat's own prompt: both people are asked, whatever the
  // request type (the owner's condition rating at a return is separate from a review of the borrower). Not once they have
  // reviewed, and only inside the review window that "Leave a review" in the inbox uses.
  app.get("/api/requests/:requestId/review-status", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = parseInt(req.params.requestId);
      const [row] = await db.select().from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(eq(itemRequests.id, requestId)).limit(1);
      if (!row) return res.status(404).json({ error: "Request not found" });
      const isOwner = row.items.ownerId === req.user.id;
      const isRequester = row.item_requests.requesterId === req.user.id;
      if (!isOwner && !isRequester) return res.status(403).json({ error: "Unauthorized" });
      const completedAt = ["COMPLETED", "COMPLETED_EARLY"].includes(row.item_requests.status) ? deriveCompletedAt(row.item_requests as any) : null;
      const reviewed = (await reviewedRequestIds(req.user.id, [requestId])).has(requestId);
      const inWindow = !!completedAt && Date.now() <= completedAt.getTime() + REVIEW_WINDOW_DAYS * 24 * 3_600_000;
      res.json({ reviewed, shouldPrompt: inWindow && !reviewed });
    } catch (error) {
      res.status(500).json({ error: "Failed to load the review status" });
    }
  });

  // Borrower verifies handoff PIN — on success, completes the handoff immediately
  app.post("/api/requests/:requestId/verify-pin", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const requestId = parseInt(req.params.requestId);
      const { pin } = req.body;
      // A dead code gets a clear "this request expired" answer, not a generic invalid-code one.
      if (await rejectIfHandoffWindowClosed(requestId, res, req.user.id)) return;

      const [request] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);

      if (!request) return res.status(404).json({ error: "Request not found" });

      const isBorrower = request.item_requests.requesterId === req.user.id;
      if (!isBorrower) return res.status(403).json({ error: "Only the borrower can enter the Pickup PIN" });

      const requestType = request.item_requests.requestType;
      const isNoDepositType = requestType === "GIFT" || requestType === "SWAP";
      const validStatuses = ["DEPOSIT_CONFIRMED", "AWAITING_HANDOFF_CONFIRM"];
      // GIFT and SWAP skip the deposit step — they stay at ACCEPTED until handoff
      if (!validStatuses.includes(request.item_requests.status) && !(isNoDepositType && request.item_requests.status === "ACCEPTED")) {
        return res.status(400).json({ error: "Handoff already completed or not ready" });
      }

      // Not before 12:00 AM (Vancouver time) the day before the start. Checked before the code, so a try now does not count as a wrong code.
      if (handoffNotYetOpen(request.item_requests)) {
        const opensAt = handoffOpensAt(request.item_requests)!;
        return res.status(409).json({ code: HANDOFF_NOT_OPEN_CODE, error: handoffNotOpenMessage(opensAt), handoffOpensAt: opensAt.toISOString() });
      }

      const storedPin = (request.item_requests as any).handoffPin;
      const pinExpiresAt = (request.item_requests as any).pinExpiresAt;
      const pinUsed = (request.item_requests as any).pinUsed;
      const pinAttempts = (request.item_requests as any).pinAttempts ?? 0;

      const oneCode = handoffOneCodeEnabled();
      const lockedUntil: Date | null = (request.item_requests as any).pinLockedUntil ?? null;
      const lockoutBody = (until: Date) => {
        const minutes = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60_000));
        return { error: `Too many tries. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`, rateLimited: true, lockedUntil: until, minutesRemaining: minutes };
      };
      if (oneCode) {
        // 5 wrong tries lock entry for 15 minutes; then the same code works again.
        if (lockedUntil && lockedUntil.getTime() > Date.now()) return res.status(429).json(lockoutBody(lockedUntil));
      } else if (pinAttempts >= 5) {
        // Rate limit: max 5 attempts
        return res.status(429).json({ error: "Too many incorrect attempts. Please use the manual confirmation flow.", rateLimited: true });
      }

      // Check expiry
      if (!storedPin || (pinExpiresAt && new Date(pinExpiresAt) < new Date())) {
        return res.status(400).json({ error: "This Pickup PIN has expired", expired: true });
      }

      if (pinUsed) {
        return res.status(400).json({ error: "This Pickup PIN has already been used", alreadyUsed: true });
      }

      // Validate PIN
      if (pin !== storedPin) {
        if (oneCode) {
          // One statement, so simultaneous wrong tries cannot slip past the fifth: the fifth sets the lock and starts the count over.
          const [counted] = await db.update(itemRequests).set({
            pinAttempts: sql`CASE WHEN COALESCE(${itemRequests.pinAttempts}, 0) + 1 >= ${HANDOFF_CODE_MAX_TRIES} THEN 0 ELSE COALESCE(${itemRequests.pinAttempts}, 0) + 1 END`,
            pinLockedUntil: sql`CASE WHEN COALESCE(${itemRequests.pinAttempts}, 0) + 1 >= ${HANDOFF_CODE_MAX_TRIES} THEN now() + ${HANDOFF_CODE_LOCKOUT_MINUTES} * interval '1 minute' ELSE ${itemRequests.pinLockedUntil} END`,
          } as any).where(eq(itemRequests.id, requestId)).returning({ attempts: itemRequests.pinAttempts, lockedUntil: itemRequests.pinLockedUntil });
          if (counted?.lockedUntil && counted.lockedUntil.getTime() > Date.now()) return res.status(429).json(lockoutBody(counted.lockedUntil));
          return res.status(400).json({ error: "That Pickup PIN didn't match", incorrect: true, attemptsRemaining: HANDOFF_CODE_MAX_TRIES - (counted?.attempts ?? 0) });
        }
        await db.update(itemRequests).set({ pinAttempts: pinAttempts + 1 } as any).where(eq(itemRequests.id, requestId));
        const remaining = 5 - (pinAttempts + 1);
        return res.status(400).json({ error: "That Pickup PIN didn't match", incorrect: true, attemptsRemaining: remaining });
      }

      // ✅ Correct PIN — complete the handoff immediately
      const now = new Date();
      const ownerId = request.items.ownerId!;
      const borrowerId = request.item_requests.requesterId;
      const isGiftPin = requestType === "GIFT";
      const isSwapPin = requestType === "SWAP";
      const isGiftOrSwapPin = isGiftPin || isSwapPin;

      // GIFT / SWAP → mark as COMPLETED immediately; BORROW/RENT → IN_PROGRESS (period begins)
      const newStatus = isGiftOrSwapPin ? "COMPLETED" : "IN_PROGRESS";

      // Claim the handoff first, with a conditional update, so it is decided before any
      // ShareCoins move. If the deadline expiry (or a second redemption of the same code)
      // got there first this matches no row and nothing below runs.
      const [claimedHandoff] = await db.update(itemRequests).set({
        status: newStatus,
        handoffConfirmedAt: now,
        ...(isGiftOrSwapPin ? { completedAt: now } : { borrowPeriodStartedAt: now }),
        actualHandoffAt: now,
        shareCoinsCharged: !isGiftOrSwapPin,
        shareCoinsChargedAt: isGiftOrSwapPin ? null : now,
        depositStatus: isGiftOrSwapPin ? null : "held",
        ownerConfirmedHandoff: true,
        ownerConfirmedHandoffAt: now,
        borrowerConfirmedHandoff: true,
        borrowerConfirmedHandoffAt: now,
        pinUsed: true,
        confirmationMethod: "pin",
      } as any).where(and(
        eq(itemRequests.id, requestId),
        eq(itemRequests.status, request.item_requests.status),
        isNull(itemRequests.depositOperationToken),
        sql`${itemRequests.pinUsed} IS NOT TRUE`,
      )).returning({ id: itemRequests.id });
      if (!claimedHandoff) {
        return res.status(409).json({ error: "This request changed before the Pickup PIN could be used. Please refresh and try again." });
      }

      // A borrow or rental gets its Return PIN now (a gift or a swap has no return). Without one the return uses the old flow.
      if (!isGiftOrSwapPin) await createReturnPin(requestId);

      // For BORROW, charge/earn ShareCoins at handoff
      // Use counter-proposed dates if present — they are the agreed-upon dates after negotiation
      if (requestType === "BORROW") {
        const effectiveStart3 = request.item_requests.counterStartDate || request.item_requests.startDate;
        const effectiveEnd3   = request.item_requests.counterEndDate   || request.item_requests.endDate;
        // ShareCoin amount is always based on the original booked period — never adjusted for early/late handoff
        const shareCoinAmount = calcBorrowShareCoinCost(
          parseFloat(request.items.shareCoinPrice || "0"),
          effectiveStart3,
          effectiveEnd3,
        );
        if (shareCoinAmount > 0) {
          await settleBorrowAtHandoff({
            requestId, borrowerId, ownerId, itemId: request.items.id, itemName: request.items.name, amount: shareCoinAmount, reason: "handoff_pin",
          });
          const coinLabel = `${shareCoinAmount} ShareCoin${shareCoinAmount !== 1 ? "s" : ""}`;
          await db.insert(messages).values({ content: `🪙 ${coinLabel} charged`, senderId: ownerId, receiverId: borrowerId, messageType: "system", requestId, metadata: { visibleToUserId: borrowerId } });
          if (ownerId) await db.insert(messages).values({ content: `🪙 ${coinLabel} earned`, senderId: ownerId, receiverId: borrowerId, messageType: "system", requestId, metadata: { visibleToUserId: ownerId } });
        }
      }

      await db.update(items).set({ isAvailable: false }).where(eq(items.id, request.items.id));

      // For swaps via PIN: mark primary item and all offered/counter items as swapped + unavailable
      if (isSwapPin) {
        await db.update(items).set({ isSwapped: true }).where(eq(items.id, request.items.id));
        const swapOfferedIds: number[] = [
          ...((request.item_requests.swapOfferedItemIds as number[] | null) ?? []),
          ...((request.item_requests.counterSwapOwnerItemIds as number[] | null) ?? []),
          ...((request.item_requests.counterSwapRequesterItemIds as number[] | null) ?? []),
        ].filter((id) => typeof id === "number");
        if (swapOfferedIds.length > 0) {
          await db.update(items).set({ isAvailable: false, isSwapped: true }).where(inArray(items.id, swapOfferedIds));
        }
      }

      // System messages
      if (isGiftPin) {
        // The gift is finished like any completed gift: other requests for it declined, the giver's first-gift bonus, trust points, referrals,
        // badges and the completion messages (finishCompletedGift posts them, so nothing more is said here).
        try {
          await finishCompletedGift({ requestId, giverId: ownerId, receiverId: borrowerId!, itemId: request.items.id, itemName: request.items.name });
        } catch (giftRewardError) {
          console.error("Error finishing a gift at the code handoff:", giftRewardError);
        }
      } else if (isSwapPin) {
        await db.insert(messages).values({
          content: `🔄 Swap confirmed with the Pickup PIN — items successfully exchanged!`,
          senderId: ownerId, receiverId: borrowerId, messageType: "system", requestId,
        });

        // The swap is finished: the other requests for its items are declined, then the bonuses, offset, points, badges.
        await finishCompletedSwap({
          requestId, ownerId, requesterId: borrowerId!, itemId: request.item_requests.itemId!, itemName: request.items.name,
          swapOfferedItemIds: request.item_requests.swapOfferedItemIds as number[] | null,
          counterSwapOwnerItemIds: request.item_requests.counterSwapOwnerItemIds as number[] | null,
          counterSwapRequesterItemIds: request.item_requests.counterSwapRequesterItemIds as number[] | null,
        }, { reason: "handoff_pin" });
      } else {
        const periodType = requestType === "RENT" ? "rental" : "borrow";
        await db.insert(messages).values({ content: `🤝 Handoff confirmed with the Pickup PIN — ${periodType} period has started`, senderId: ownerId, receiverId: borrowerId, messageType: "system", requestId });
        // For RENT: release rental earnings to owner at handoff (not at return)
        if (requestType === 'RENT' && request.item_requests.rentalAmount) {
          try {
            await releaseHeldRentalPayout({ requestId, ownerId, itemId: request.items.id, itemName: request.items.name, logTag: "PIN Handoff", stripe: stripe as any });
          } catch (rentalPayoutErr) {
            console.error("Error releasing rental payment at PIN handoff:", rentalPayoutErr);
          }
        }
      }

      const _hn = (s: string) => s.length > 20 ? s.slice(0, 20) + "…" : s;
      const _handoffMsg = isGiftPin
        ? `Gifted "${_hn(request.items.name)}" — handoff confirmed with the Pickup PIN.`
        : isSwapPin
        ? `Swapped "${_hn(request.items.name)}" — handoff confirmed with the Pickup PIN.`
        : `Received "${_hn(request.items.name)}" with the Pickup PIN. ${requestType === "RENT" ? "Rental" : "Borrow"} period started.`;
      await db.insert(notifications).values([
        { userId: ownerId, type: "handoff_confirmed", title: "Handoff Confirmed", message: _handoffMsg, itemId: request.items.id, requestId },
        { userId: borrowerId, type: "handoff_confirmed", title: "Handoff Confirmed", message: _handoffMsg, itemId: request.items.id, requestId },
      ]);

      res.json({ success: true, confirmed: true, message: isGiftPin ? "Gift confirmed with the Pickup PIN!" : isSwapPin ? "Swap confirmed with the Pickup PIN!" : "Handoff confirmed with the Pickup PIN!" });
    } catch (error: any) {
      console.error("Error verifying handoff PIN:", error);
      res.status(500).json({ error: "Failed to verify the Pickup PIN" });
    }
  });

  const requireSignedIn = (req: any, res: any, next: any) =>
    req.isAuthenticated() ? next() : res.sendStatus(401);

  // Auto-advance handoffs that have passed their deadline (called by client-side polling by signed-in users,
  // at most once a minute each). It cancels an in-app deposit that was not paid within 48 hours.
  app.post("/api/requests/check-handoff-deadlines", csrfProtection, requireSignedIn, handoffSweepLimiter, async (req, res) => {
    try {
      const now = new Date();

      // Same switch as the server timer: a job_switches row wins, then HANDOFF_DEADLINE_SWEEP_MODE, else dry-run.
      // A switch that cannot be read acts as off. Only live changes anything; dry-run reports what would change in the log
      // (SWAP included: see HANDOFF_SWEEP_REQUEST_TYPES).
      const decision = await resolveJobSwitch(HANDOFF_DEADLINES_JOB, resolveHandoffSweepMode(process.env.HANDOFF_DEADLINE_SWEEP_MODE));
      if (!decision.ok) console.error(`[handoff-deadlines] could not read the ${HANDOFF_DEADLINES_JOB} switch; the endpoint did nothing: ${decision.error}`);
      const mode = decision.ok ? decision.mode : "off";
      if (mode !== "live") {
        const result = mode === "dry-run"
          ? await runHandoffDeadlineSweep("dry-run", undefined, { now, requestTypes: HANDOFF_SWEEP_REQUEST_TYPES })
          : null;
        res.json({
          success: true, mode,
          depositExpiredCount: 0,
          ...(result ? { wouldChangeCount: result.candidates.length } : {}),
        });
        return;
      }

      // ── The 48h deposit-payment timeout ──
      // Shared with the server interval; see handoff-deadline-service.ts.
      const { depositExpiredCount } = await processHandoffDeadlines({ now, requestTypes: HANDOFF_SWEEP_REQUEST_TYPES });

      res.json({ success: true, mode, depositExpiredCount });
    } catch (error: any) {
      console.error("Error checking handoff deadlines:", error);
      res.status(500).json({ error: "Failed to check handoff deadlines" });
    }
  });

  // Borrower follows up after an accepted extension when the revised due date
  // may still be missed. The extension itself records the one trust-score
  // communication credit; this endpoint only keeps the owner informed.
  app.post("/api/requests/:requestId/notify-delay", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const requestId = parseInt(req.params.requestId);
      if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

      const result = await db.transaction(async (tx) => {
        // Lock the request for the full check-and-create sequence so parallel
        // taps cannot create duplicate follow-up notifications or messages.
        await tx.execute(sql`
          SELECT 1 FROM ${itemRequests}
          WHERE ${itemRequests.id} = ${requestId}
          FOR UPDATE
        `);
        const [request] = await tx
          .select()
          .from(itemRequests)
          .where(eq(itemRequests.id, requestId))
          .limit(1);
        if (!request) return { status: 404, error: "Request not found" };
        if (request.requesterId !== req.user.id) {
          return { status: 403, error: "Only the borrower can notify about delays" };
        }
        if (request.status !== "IN_PROGRESS") {
          return { status: 400, error: "Cannot notify delay in current status" };
        }

        const [requestItem] = await tx
          .select({ ownerId: items.ownerId })
          .from(items)
          .where(eq(items.id, request.itemId))
          .limit(1);
        if (!requestItem?.ownerId) return { status: 404, error: "Item owner not found" };

        const [acceptedExtension] = await tx
          .select({ id: extensionRequests.id })
          .from(extensionRequests)
          .where(
            and(
              eq(extensionRequests.requestId, requestId),
              eq(extensionRequests.status, "accepted"),
            ),
          )
          .limit(1);
        if (!acceptedExtension) {
          return {
            status: 400,
            error: "Request a short extension first. A follow-up notice is available only after the owner accepts it.",
          };
        }

        const now = new Date();

        const [existingFollowUp] = await tx
          .select({ id: notifications.id })
          .from(notifications)
          .where(
            and(
              eq(notifications.requestId, requestId),
              eq(notifications.userId, requestItem.ownerId),
              eq(notifications.type, "return_delay_follow_up"),
            ),
          )
          .limit(1);
        if (existingFollowUp) {
          return {
            status: 409,
            error: "The owner has already been updated about this extended return date.",
          };
        }

        // Preserve an earlier extension credit. This only repairs older
        // in-progress extensions that predate the new request-time credit.
        const [updated] = await tx
          .update(itemRequests)
          .set({
            returnDelayNotifiedAt: request.returnDelayNotifiedAt ?? now,
            returnDelayReason: request.returnDelayReason ?? "Borrower requested an extension in advance",
          })
          .where(eq(itemRequests.id, requestId))
          .returning();

        const dueStr = request.endDate
          ? new Date(`${requestCalendarDay(request.endDate)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
          : "the due date";
        const borrowerName = publicName(req.user) || "The borrower";
        const notificationTitle = "Return may still be late";
        const notificationMessage = `${borrowerName} let you know they may miss the extended return date of ${dueStr}.`;
        const [delayNotification] = await tx.insert(notifications).values({
          userId: requestItem.ownerId,
          type: "return_delay_follow_up",
          title: notificationTitle,
          message: notificationMessage,
          itemId: request.itemId,
          requestId,
          isRead: false,
        }).returning();
        const [delayMessage] = await tx.insert(messages).values({
          content: `⏰ I may still be running late after the extension ending ${dueStr}. I'll return this as soon as possible — thanks for your understanding!`,
          senderId: request.requesterId,
          receiverId: requestItem.ownerId,
          requestId,
          messageType: "text",
        }).returning();

        return {
          updated,
          request,
          ownerId: requestItem.ownerId,
          delayNotification,
          delayMessage,
          notificationTitle,
          notificationMessage,
        };
      });

      if ("error" in result) return res.status(result.status).json({ error: result.error });

      sendFrame(result.ownerId, { type: "new_message", message: result.delayMessage });
      sendFrame(result.ownerId, { type: "new_notification", notification: result.delayNotification });
      sendPushToUser(
        result.ownerId,
        {
          title: result.notificationTitle,
          body: result.notificationMessage,
          data: {
            screen: "chat",
            chatUserId: result.request.requesterId,
            requestId,
            itemId: result.request.itemId,
          },
        },
        "requests",
      ).catch(() => {});

      res.json({
        success: true,
        request: result.updated,
        message: "The owner has been updated. Your original extension request already counts as advance notice.",
      });
    } catch (error: any) {
      console.error("Error recording delay notification:", error);
      res.status(500).json({ error: "Failed to record delay notification" });
    }
  });

  // Borrower initiates return
  app.post("/api/requests/:requestId/return", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const requestId = parseInt(req.params.requestId);
      if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

      const result = await db.transaction(async (tx) => {
        // Return initiation shares the request-row lock with extension and
        // follow-up mutations. Whichever lifecycle action obtains it first
        // establishes the definitive order of events.
        await tx.execute(sql`
          SELECT 1 FROM ${itemRequests}
          WHERE ${itemRequests.id} = ${requestId}
          FOR UPDATE
        `);
        const [request] = await tx
          .select()
          .from(itemRequests)
          .innerJoin(items, eq(items.id, itemRequests.itemId))
          .where(eq(itemRequests.id, requestId))
          .limit(1);
        if (!request) return { status: 404, error: "Request not found" };
        if (request.item_requests.requesterId !== req.user.id) {
          return { status: 403, error: "Unauthorized" };
        }
        if (request.item_requests.status !== "IN_PROGRESS") {
          return { status: 400, error: "Request is not in progress" };
        }
        // A request with a Return PIN is handed back by typing it (POST /api/requests/:id/return-pin/verify), never by marking it returned alone.
        const [returnPinRow] = await tx.select().from(returnPins).where(eq(returnPins.requestId, requestId)).limit(1);
        if (usesReturnPin(returnPinRow)) {
          return { status: 409, error: "Enter the Return PIN to return this item." };
        }
        if (
          e2eTestModeEnabled() &&
          req.get("x-e2e-simulate-failure") === "borrower-return-request"
        ) {
          return { status: 500, error: "Return request could not be saved" };
        }

        const isEarlyReturn = returnTiming(request.item_requests, currentTime()).isEarlyReturn;

        // Returning takes precedence over any unanswered extension, and both
        // the cancellation and status transition commit together.
        await tx
          .update(extensionRequests)
          .set({ status: "declined", respondedAt: new Date() })
          .where(
            and(
              eq(extensionRequests.requestId, requestId),
              eq(extensionRequests.status, "pending"),
            ),
          );

        const [updated] = await tx
          .update(itemRequests)
          .set({
            status: "RETURN_REQUESTED",
            returnRequestedAt: new Date(),
            isEarlyReturn,
            // Waiting on the owner now: no overdue stage, banners or reminders until they confirm or say it was not received.
            overdueStage: "ACTIVE",
            overdueStageChangedAt: new Date(),
          })
          .where(and(eq(itemRequests.id, requestId), eq(itemRequests.status, "IN_PROGRESS")))
          .returning();
        if (!updated) {
          throw Object.assign(new Error("Request is no longer in progress."), { status: 409 });
        }

        const ownerId = request.items.ownerId!;
        const returnInitiatedTitle = isEarlyReturn ? "EARLY RETURN INITIATED" : "Return initiated";
        const returnInitiatedMessage = isEarlyReturn
          ? `"${request.items.name}" is being returned early. Confirm receipt in chat.`
          : `"${request.items.name}" has been returned. Confirm receipt in chat.`;
        await tx.insert(notifications).values({
          userId: ownerId,
          type: "return_initiated",
          title: returnInitiatedTitle,
          message: returnInitiatedMessage,
          itemId: request.items.id,
          requestId,
          isRead: false,
        });

        const [returnMsg] = await tx.insert(messages).values({
          content: isEarlyReturn
            ? `📦 Item marked as returned early — owner confirmation required.`
            : `📦 Item marked as returned — owner confirmation required.`,
          senderId: request.item_requests.requesterId,
          receiverId: ownerId,
          messageType: "system",
          requestId,
        }).returning();

        return {
          updated, isEarlyReturn, ownerId, returnMsg,
          ownerPush: {
            title: returnInitiatedTitle, body: returnInitiatedMessage,
            data: { screen: "chat", chatUserId: request.item_requests.requesterId, requestId, itemId: request.items.id },
          },
        };
      });

      if ("error" in result) return res.status(result.status).json({ error: result.error });

      // Push via WebSocket so the owner's client immediately invalidates /api/requests
      // and shows the Confirm Return button without waiting for the 20s poll cycle.
      sendFrame(result.ownerId, { type: "new_message", message: result.returnMsg });
      // Native push, same words as the notification, so the owner hears about it with the app closed.
      sendPushToUser(result.ownerId, result.ownerPush, "requests").catch(() => {});

      res.json({
        success: true,
        request: result.updated,
        isEarlyReturn: result.isEarlyReturn,
        message: result.isEarlyReturn
          ? "EARLY RETURN INITIATED. Waiting for lender confirmation."
          : "Return initiated. Waiting for lender confirmation.",
      });
    } catch (error: any) {
      console.error("Error initiating return:", error);
      res.status(error.status || 500).json({ error: error.message || "Failed to initiate return" });
    }
  });

  // ── Private evidence uploads (see private-files.ts): readable only by the uploader, the parties it is attached to, and admins ──
  const privateUpload = (path: string, purpose: PrivateFilePurpose, label: string) =>
    app.post(path, csrfProtection, upload.single("photo"), async (req, res) => {
      if (!req.isAuthenticated()) return res.sendStatus(401);
      if (!req.file) return res.status(400).json({ error: "No photo provided" });
      try {
        const url = await savePrivateUpload((req.user as { id: number }).id, req.file, purpose);
        return res.json({ url });
      } catch (err) {
        console.error(`${label} upload error:`, err);
        return res.status(500).json({ error: "Failed to upload photo" });
      }
    });
  privateUpload("/api/uploads/dispute-photo", "return_dispute", "Return dispute photo");
  privateUpload("/api/uploads/dispute-evidence", "dispute_evidence", "Dispute evidence");
  privateUpload("/api/uploads/claim-evidence", "claim_evidence", "Claim evidence");
  addConditionPhotoRoutes(app, { csrfProtection, upload });
  addReturnPinRoutes(app, {
    csrfProtection,
    now: () => currentTime(),
    sendFrame: (userId, frame) => sendFrame(userId, frame),
    sendPush: (userId, payload) => sendPushToUser(userId, payload as any, "requests"),
    // A deposit handled in person has nothing to wait for: the return is completed the moment the PIN is typed.
    completeReturn: (requestId) => confirmApprovedReturn({ requestId, unrated: true, stripeClient: (options.stripe ?? stripe) as any, onCompleted: runConfirmedReturnPostEffects }),
  });

  const servePrivateFile: express.RequestHandler = async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const file = await readPrivateUpload(String(req.params.token), req.user as { id: number; isAdmin?: boolean | null });
      if (!file) return res.status(404).json({ message: "File not found" });
      res.set({ "Content-Type": file.contentType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" });
      return res.send(file.body);
    } catch (err) {
      console.error("Private file error:", err);
      return res.status(500).json({ message: "Failed to load the file" });
    }
  };
  app.get("/api/private-files/:token", servePrivateFile);
  app.get("/api/dispute-evidence/files/:token", servePrivateFile);

  // The borrower marked the item returned but the owner never received it: back to in progress, borrower told.
  app.post("/api/requests/:requestId/return-not-received", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }
    try {
      const requestId = parseInt(req.params.requestId);
      const [request] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);
      if (!request) {
        return res.status(404).json({ error: "Request not found" });
      }
      if (request.items.ownerId !== req.user.id) {
        return res.status(403).json({ error: "Unauthorized" });
      }
      if (request.item_requests.status !== "RETURN_REQUESTED") {
        return res.status(400).json({ error: "No return pending" });
      }
      // The borrower typed the Return PIN, which only the owner has: "not received" does not apply. The owner confirms, or opens a dispute.
      if ((await getReturnPin(requestId))?.enteredAt) {
        return res.status(409).json({ error: "This item was returned with the Return PIN. Confirm the return, or open a dispute to report a problem." });
      }
      const [updated] = await db
        .update(itemRequests)
        // Back with the borrower: restore the overdue stage the deadline puts it in now (ACTIVE if it is not late).
        .set({ status: "IN_PROGRESS", returnRequestedAt: null, isEarlyReturn: false, overdueStage: currentOverdueStage(request.item_requests, currentTime()), overdueStageChangedAt: currentTime() })
        .where(and(eq(itemRequests.id, requestId), eq(itemRequests.status, "RETURN_REQUESTED")))
        .returning();
      if (!updated) {
        return res.status(409).json({ error: "The return changed. Refresh and try again." });
      }
      const notReceivedMessage = `The owner hasn't received "${request.items.name}". Please arrange the return and mark it returned again.`;
      await db.insert(notifications).values({
        userId: request.item_requests.requesterId,
        type: "return_not_received",
        title: "Return not received",
        message: notReceivedMessage,
        itemId: request.items.id,
        requestId,
        isRead: false,
      });
      sendPushToUser(request.item_requests.requesterId!, {
        title: "Return not received",
        body: notReceivedMessage,
        data: { screen: "chat", chatUserId: req.user.id, requestId, itemId: request.items.id },
      }, "requests").catch(() => {});
      return res.json({ success: true });
    } catch (error) {
      console.error("return-not-received error:", error);
      return res.status(500).json({ error: "Could not update the return" });
    }
  });

  app.post("/api/requests/:requestId/confirm-return", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const requestId = parseInt(req.params.requestId);
      const { conditionRating, conditionNotes, sameCondition, triggerDispute, disputePhotoUrl } = req.body;
      // Confirming a return as Damaged or Poor (the apps send triggerDispute for it) needs a photo of the damage, whatever the deposit.
      const reportedDamaged = triggerDispute === true || triggerDispute === "true" || ((sameCondition === false || sameCondition === "false") && Number(conditionRating) <= 2);
      if (reportedDamaged && !disputePhotoUrl) {
        return res.status(400).json({ code: "RETURN_DAMAGE_PHOTO_REQUIRED", error: "Add at least one photo of the damage to report the item as damaged or in poor condition." });
      }
      // The photo is private evidence: it must be one this member uploaded for a return report.
      if (disputePhotoUrl && !(await allUploadedBy([String(disputePhotoUrl)], (req.user as { id: number }).id, "return_dispute"))) {
        return res.status(400).json({ error: "The photo must be one you uploaded for this report." });
      }
      
      const [request] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);

      if (!request) {
        return res.status(404).json({ error: "Request not found" });
      }

      // Must be the owner
      if (request.items.ownerId !== req.user.id) {
        return res.status(403).json({ error: "Unauthorized" });
      }

      // A completed return owned by this service is idempotently retryable.
      // Other terminal states retain the existing "no return pending" response.
      const isAlreadyCompleted = ["COMPLETED", "COMPLETED_EARLY"].includes(request.item_requests.status);
      const returnPinRow = await getReturnPin(requestId);
      // A Return PIN return with a deposit paid in person is completed the moment the PIN is typed. The owner can still rate the condition
      // here, once: the rating, notes and photo are saved. No claim is possible (the deposit is not ours), so nothing else happens.
      if (isAlreadyCompleted && returnPinRow?.enteredAt && request.item_requests.depositMethod === "in_person") {
        if (request.item_requests.returnConditionRating == null) {
          const rating = sameCondition === false || sameCondition === "false" ? Number(conditionRating) || 1 : 5;
          await db.update(itemRequests).set({
            returnConditionRating: rating, returnConditionNotes: conditionNotes ?? null, returnConditionOk: !(sameCondition === false || sameCondition === "false"),
            ...(disputePhotoUrl ? { returnDisputePhotoUrl: String(disputePhotoUrl) } : {}),
          }).where(and(eq(itemRequests.id, requestId), isNull(itemRequests.returnConditionRating)));
        }
        return res.json({ success: true, ratingSaved: true, alreadyCompleted: true, depositReleased: false, message: "Thanks. The condition is saved." });
      }
      if (request.item_requests.status !== "RETURN_REQUESTED" && !(isAlreadyCompleted && !triggerDispute)) {
        return res.status(400).json({ error: "No return pending" });
      }
      if (
        request.item_requests.status === "RETURN_REQUESTED" &&
        e2eTestModeEnabled() &&
        req.get("x-e2e-simulate-failure") === "owner-return-confirmation"
      ) {
        return res.status(500).json({ error: "Return could not be saved" });
      }
      // A physical return stops overdue/non-return escalation, but an existing
      // damage/loss claim remains protected for review. Do not race it with a
      // terminal cancel/refund operation.
      const activeClaim = request.item_requests.status === "RETURN_REQUESTED"
        ? await db.transaction(async tx => {
            await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${requestId} FOR UPDATE`);
            const [claim] = await tx.select({ id: securityClaims.id }).from(securityClaims)
              .where(and(eq(securityClaims.requestId, requestId), inArray(securityClaims.status, ["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW", "APPROVED", "PROCESSING"]))).limit(1);
            if (claim) {
              const [currentRequest] = await tx.select({ actualReturnAt: itemRequests.actualReturnAt })
                .from(itemRequests).where(eq(itemRequests.id, requestId)).limit(1);
              const actualReturnAt = currentRequest?.actualReturnAt || new Date();
              await tx.update(itemRequests).set({
                overdueStage: "RETURNED_PENDING_REVIEW",
                overdueStageChangedAt: new Date(),
                actualReturnAt,
              })
                .where(eq(itemRequests.id, requestId));
            }
            return claim;
          })
        : undefined;
      if (activeClaim) {
        return res.json({ success: true, returnedPendingReview: true, message: depositCopy.RETURN_RECORDED_WITH_CLAIM });
      }
      // A deposit paid in person has no payment intent, so a claim can neither be opened nor charged.
      // The return is still confirmed below; the owner is told to settle any damage directly.
      const inPersonClaimBlocked = !!triggerDispute && request.item_requests.depositMethod === "in_person";
      // A deposit hold that has been released, or is past its claim deadline, has nothing left to capture: no claim is created. The return is
      // still confirmed with the condition and notes the owner gave (so they can leave a review), and they are told why.
      const heldNoClaimMessage = triggerDispute && !inPersonClaimBlocked ? releasedHoldNoClaimMessage(request.item_requests as any, new Date()) : null;
      // In the 48 hours of a Return PIN return, a damage report that cannot open its claim must not confirm the return or refund the deposit:
      // the owner is told and can try again before the deadline.
      if (triggerDispute && returnPinRow?.enteredAt && request.item_requests.status === "RETURN_REQUESTED" && (heldNoClaimMessage || inPersonClaimBlocked)) {
        const until = returnPinRow.refundDueAt ? ` Try again before ${formatReportBy(returnPinRow.refundDueAt)}.` : "";
        return res.status(409).json({ error: `The claim could not be opened, so the return was not confirmed and the deposit was not refunded.${until}` });
      }
      // Handle dispute if owner reports damage
      if (triggerDispute && !inPersonClaimBlocked && !heldNoClaimMessage) {
        const terminalClaim = await claimDepositTerminalAction(requestId, "dispute");
        if (terminalClaim.status !== "claimed") {
          return res.status(409).json({ error: terminalClaim.reason });
        }
        const currentRequest = terminalClaim.request;
        if (currentRequest.status !== "RETURN_REQUESTED") {
          await releaseDepositTerminalClaim(terminalClaim);
          return res.status(409).json({ error: "Request changed before the return could complete" });
        }
        // Update request to DISPUTED status, hold deposit
        const [disputed] = await db
          .update(itemRequests)
          .set({
            status: "DISPUTED",
            returnConfirmedAt: new Date(),
            returnConditionRating: conditionRating || 1,
            returnConditionNotes: conditionNotes,
            returnDisputeTriggered: true,
            returnDisputeReason: conditionNotes || "Item returned in damaged condition",
            returnDisputePhotoUrl: disputePhotoUrl || null,
            depositStatus: "disputed",
            depositRenewalStatus: "healthy",
            depositOperationToken: null,
            depositOperationType: null,
          })
          .where(and(
            eq(itemRequests.id, requestId),
            eq(itemRequests.depositRenewalStatus, "terminal_action"),
            eq(itemRequests.depositOperationToken, terminalClaim.operationToken),
            currentRequest.depositPaymentIntentId
              ? eq(itemRequests.depositPaymentIntentId, currentRequest.depositPaymentIntentId)
              : isNull(itemRequests.depositPaymentIntentId),
          ))
          .returning();
        if (!disputed) {
          return res.status(409).json({ error: "Deposit changed before the dispute could open" });
        }
          // Keep legacy DISPUTED visibility while making the report an actual
          // claim; only a later admin decision can make it settlement-eligible.
          const requestedAmount = Number(currentRequest.trustDepositAmount || 0);
          let disputeClaimId: number | null = null;
          if (requestedAmount > 0) {
            const [disputeClaim] = await db.insert(securityClaims).values({
              requestId, ownerId: request.items.ownerId!, borrowerId: request.item_requests.requesterId,
              claimType: "damage", reason: conditionNotes || "Item returned in damaged condition",
              evidence: disputePhotoUrl ? [disputePhotoUrl] : [], requestedAmount: requestedAmount.toFixed(2),
              depositPaymentIntentId: currentRequest.depositPaymentIntentId,
              status: "CUSTOMER_RESPONSE_PENDING", borrowerNotifiedAt: new Date(),
              responseDeadlineAt: new Date(Date.now() + OVERDUE_POLICY.borrowerResponseHours * 3_600_000),
            }).returning({ id: securityClaims.id });
            disputeClaimId = disputeClaim.id;
          }
          // Reporting damage opens a claim: the deposit is charged now (never earlier).
          // On failure the claim stays open and capture is retried by admin paths.
          if (disputeClaimId) await captureDepositForOpenedClaim(disputeClaimId, requestId);
          if (disputeClaimId) void pushClaimOpenedToBorrower(disputeClaimId);

        // Mark item as unavailable until dispute resolved
        await db
          .update(items)
          .set({ isAvailable: false })
          .where(eq(items.id, request.items.id));

        // Create notification for borrower about the dispute
        await db.insert(notifications).values({
          userId: request.item_requests.requesterId,
          type: "dispute_opened",
          title: "Dispute Opened",
          message: depositCopy.disputeOpenedNotice(request.items.name.length > 20 ? request.items.name.slice(0, 20) + "…" : request.items.name),
          requestId: request.item_requests.id,
          itemId: request.items.id,
        });
        // A damage report with a deposit opens a claim, and the borrower was already pushed about that claim above: one push, not two.
        if (!disputeClaimId) {
          sendPushToUser(request.item_requests.requesterId!, {
            title: "Dispute Opened",
            body: depositCopy.disputeOpenedNotice(request.items.name.length > 20 ? request.items.name.slice(0, 20) + "…" : request.items.name),
            data: { screen: "chat", chatUserId: request.items.ownerId, requestId, itemId: request.items.id },
          }, "requests").catch(() => {});
        }

        // System message scoped to the request thread
        const ownerId_disp = request.items.ownerId!;
        const borrowerId_disp = request.item_requests.requesterId;
        await db.insert(messages).values({
          content: depositCopy.DISPUTE_OPENED_CHAT,
          senderId: ownerId_disp,
          receiverId: borrowerId_disp,
          messageType: "system",
          requestId,
        });

        return res.json({
          success: true,
          request: disputed,
          disputeOpened: true,
          message: depositCopy.DISPUTE_OPENED_RESPONSE,
        });
      }

      const result = await confirmApprovedReturn({
        requestId,
        conditionRating,
        conditionNotes,
        sameCondition,
        stripeClient: (options.stripe ?? stripe) as any,
        onCompleted: runConfirmedReturnPostEffects,
        beforeFinalization: e2eTestModeEnabled() &&
          req.get("x-e2e-simulate-failure") === "owner-return-finalization"
          ? () => { throw new Error("Simulated owner return finalization failure"); }
          : undefined,
      });
      if (result.status === "not_found") return res.status(404).json({ error: result.error });
      if (result.status === "conflict") return res.status(409).json({ error: result.error });
      if (result.status === "pending") {
        return res.status(503).json({
          error: result.error,
          returnRecoveryPending: true,
          depositReleased: result.depositReleased,
        });
      }
      const isEarlyReturn = result.request.isEarlyReturn || false;
      const inPerson = result.request.depositMethod === "in_person";
      const returnMessage = isEarlyReturn
        ? (inPerson ? "Item returned early." : "Item returned early. Deposit hold lifted.")
        : (inPerson ? "Return confirmed!" : "Return confirmed! Deposit hold lifted.");
      const noClaimReason = inPersonClaimBlocked ? depositCopy.IN_PERSON_DEPOSIT_NO_CLAIM : heldNoClaimMessage;
      const claimNotOpened = noClaimReason ? { claimNotOpened: true, claimNotOpenedReason: noClaimReason } : {};
      return res.json({
        success: true,
        request: result.request,
        depositReleased: true,
        isEarlyReturn,
        message: noClaimReason ? `${returnMessage} ${noClaimReason}` : returnMessage,
        ...claimNotOpened,
        recovered: result.recovered,
        alreadyCompleted: result.alreadyCompleted,
      });
    } catch (error: any) {
      console.error("Error confirming return:", error);
      res.status(500).json({ error: "Failed to confirm return" });
    }
  });

  // ── Uber Direct routes ──────────────────────────────────────────────────────

  // Check if Uber Direct is configured
  app.get("/api/uber/status", (req, res) => {
    res.json({ configured: COURIER_AVAILABLE && uberDirect.isConfigured() });
  });

  // Get a real-time delivery quote
  app.post("/api/uber/quote", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    { const blocked = courierBlocked(); if (blocked) return res.status(blocked.status).json(blocked.body); }

    if (!uberDirect.isConfigured()) {
      return res.status(503).json({ error: "Delivery is not available right now." });
    }

    const { pickupAddress, dropoffAddress, pickupPhone, dropoffPhone, manifestValueCents } = req.body;

    if (!pickupAddress || !dropoffAddress) {
      return res.status(400).json({ error: "pickupAddress and dropoffAddress are required" });
    }

    try {
      const quote = await uberDirect.getDeliveryQuote({
        pickupAddress,
        dropoffAddress,
        pickupPhone,
        dropoffPhone,
        manifestValueCents,
      });
      res.json(quote);
    } catch (err: any) {
      console.error("[Uber Direct] Quote error:", err.message);
      res.status(502).json({ error: err.message });
    }
  });

  // Create a delivery (called after acceptance + deposit payment)
  app.post("/api/uber/create-delivery", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    { const blocked = courierBlocked(); if (blocked) return res.status(blocked.status).json(blocked.body); }

    if (!uberDirect.isConfigured()) {
      return res.status(503).json({ error: "Delivery is not available right now." });
    }

    const {
      quoteId,
      pickupName, pickupAddress, pickupPhone,
      dropoffName, dropoffAddress, dropoffPhone,
      itemDescription, itemReference,
      requestId,
    } = req.body;

    try {
      const delivery = await uberDirect.createDelivery({
        quoteId, pickupName, pickupAddress, pickupPhone,
        dropoffName, dropoffAddress, dropoffPhone,
        itemDescription, itemReference,
      });

      // Persist the delivery ID + tracking URL on the arrangement
      if (requestId) {
        await db
          .update(deliveryArrangements)
          .set({
            uberDeliveryId: delivery.id,
            uberTrackingUrl: delivery.trackingUrl,
            status: "CONFIRMED",
          })
          .where(eq(deliveryArrangements.requestId, requestId));
      }

      res.json(delivery);
    } catch (err: any) {
      console.error("[Uber Direct] Create delivery error:", err.message);
      res.status(502).json({ error: err.message });
    }
  });

  // Handoff-time delivery quote (sender-only, no transaction status change)
  // Helper: compute platform delivery fee for the user ($1.50 or $0 if Pro with quota remaining)
  async function getDeliveryPlatformFee(userId: number): Promise<{ platformFee: number; proDeliveriesUsed: number; proDeliveriesLimit: number; isPro: boolean }> {
    const PRO_LIMIT = 5;
    const [userRow] = await db
      .select({ subscriptionTier: users.subscriptionTier, proDeliveryCount: users.proDeliveryCount, proDeliveryResetAt: users.proDeliveryResetAt })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    const isPro = userRow?.subscriptionTier === "pro";
    if (!isPro) return { platformFee: 1.50, proDeliveriesUsed: 0, proDeliveriesLimit: PRO_LIMIT, isPro: false };

    // Reset monthly count if a new calendar month has started
    const now = new Date();
    const resetAt = userRow.proDeliveryResetAt ? new Date(userRow.proDeliveryResetAt) : new Date(0);
    const isNewMonth = now.getFullYear() !== resetAt.getFullYear() || now.getMonth() !== resetAt.getMonth();
    let usedCount = Number(userRow.proDeliveryCount || 0);
    if (isNewMonth) {
      usedCount = 0;
      await db.update(users).set({ proDeliveryCount: 0, proDeliveryResetAt: now }).where(eq(users.id, userId));
    }

    const platformFee = usedCount < PRO_LIMIT ? 0 : 1.50;
    return { platformFee, proDeliveriesUsed: usedCount, proDeliveriesLimit: PRO_LIMIT, isPro: true };
  }

  app.post("/api/uber/handoff-quote", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    { const blocked = courierBlocked(); if (blocked) return res.status(blocked.status).json(blocked.body); }
    const { requestId, pickupAddress, dropoffAddress } = req.body;
    if (!requestId || !pickupAddress || !dropoffAddress) {
      return res.status(400).json({ error: "requestId, pickupAddress and dropoffAddress are required" });
    }
    const userId = (req.user as any).id;
    const [request] = await db
      .select({ requesterId: itemRequests.requesterId })
      .from(itemRequests)
      .where(eq(itemRequests.id, requestId))
      .limit(1);
    if (!request) return res.status(404).json({ error: "Request not found" });
    if (request.requesterId !== userId) return res.status(403).json({ error: "Only the borrower can book a delivery" });

    const { platformFee, proDeliveriesUsed, proDeliveriesLimit, isPro } = await getDeliveryPlatformFee(userId);

    if (!uberDirect.isConfigured()) {
      return res.json({ uberFee: 12.00, platformFee, totalFee: 12.00 + platformFee, eta: "~30 min", quoteId: `sim_${Date.now()}`, proDeliveriesUsed, proDeliveriesLimit, isPro });
    }
    try {
      const quote = await uberDirect.getDeliveryQuote({ pickupAddress, dropoffAddress });
      const uberFee = quote.fee || 10;
      res.json({ uberFee, platformFee, totalFee: uberFee + platformFee, eta: "~30 min", quoteId: quote.id || `q_${Date.now()}`, proDeliveriesUsed, proDeliveriesLimit, isPro });
    } catch (err: any) {
      console.error("[Uber Direct] Handoff quote error:", err.message, "— falling back to simulated quote");
      res.json({ uberFee: 12.00, platformFee, totalFee: 12.00 + platformFee, eta: "~30 min", quoteId: `sim_${Date.now()}`, proDeliveriesUsed, proDeliveriesLimit, isPro });
    }
  });

  // Book handoff delivery (sender-only, charges Stripe saved card, no status change)
  app.post("/api/uber/book-handoff-delivery", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    { const blocked = courierBlocked(); if (blocked) return res.status(blocked.status).json(blocked.body); }
    const { requestId, pickupAddress, dropoffAddress, quoteId } = req.body;
    if (!requestId || !pickupAddress || !dropoffAddress) {
      return res.status(400).json({ error: "requestId, pickupAddress and dropoffAddress are required" });
    }
    const userId = (req.user as any).id;

    // Verify caller is the borrower/requester for this request
    const [reqRow] = await db
      .select({ ownerId: items.ownerId, itemName: items.name, requesterId: itemRequests.requesterId })
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(eq(itemRequests.id, requestId))
      .limit(1);
    if (!reqRow) return res.status(404).json({ error: "Request not found" });
    if (reqRow.requesterId !== userId) return res.status(403).json({ error: "Only the borrower can book a delivery" });

    const { platformFee, proDeliveriesUsed, proDeliveriesLimit, isPro } = await getDeliveryPlatformFee(userId);

    if (!uberDirect.isConfigured()) {
      const trackingUrl = `https://track.uber.com/sim/${Date.now()}`;
      await db.insert(deliveryArrangements).values({
        requestId,
        deliveryType: "uber_direct",
        status: "CONFIRMED",
        uberTrackingUrl: trackingUrl,
        deliveryMargin: platformFee.toFixed(2),
      }).onConflictDoUpdate({
        target: deliveryArrangements.requestId,
        set: { uberTrackingUrl: trackingUrl, status: "CONFIRMED", deliveryMargin: platformFee.toFixed(2) },
      });
      // Increment Pro delivery count even in sim mode
      if (isPro && platformFee === 0 && proDeliveriesUsed < proDeliveriesLimit) {
        await db.update(users).set({ proDeliveryCount: proDeliveriesUsed + 1 }).where(eq(users.id, userId));
      }
      return res.json({ trackingUrl, platformFee, proDeliveriesUsed: isPro ? proDeliveriesUsed + (platformFee === 0 ? 1 : 0) : 0, proDeliveriesLimit });
    }

    try {
      const [requesterProfile] = await db
        .select({ stripeCustomerId: users.stripeCustomerId })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      let trackingUrl: string;
      try {
        const delivery = await uberDirect.createDelivery({
          quoteId,
          pickupAddress,
          dropoffAddress,
          itemDescription: reqRow.itemName,
          itemReference: `req-${requestId}`,
        });
        trackingUrl = delivery.trackingUrl;

        // Charge platform fee via Stripe if applicable
        if (platformFee > 0 && requesterProfile?.stripeCustomerId) {
          const stripe = await getUncachableStripeClient();
          const paymentMethods = await stripe.paymentMethods.list({ customer: requesterProfile.stripeCustomerId, type: "card" });
          if (paymentMethods.data.length > 0) {
            await stripe.paymentIntents.create({
              amount: Math.round(platformFee * 100),
              currency: PLATFORM_CURRENCY,
              customer: requesterProfile.stripeCustomerId,
              payment_method: paymentMethods.data[0].id,
              confirm: true,
              off_session: true,
              description: `ShareSwap private courier fee — request #${requestId}`,
            });
          }
        }

        // Increment Pro delivery count if this was a free delivery
        if (isPro && platformFee === 0 && proDeliveriesUsed < proDeliveriesLimit) {
          await db.update(users).set({ proDeliveryCount: proDeliveriesUsed + 1 }).where(eq(users.id, userId));
        }

        await db.insert(deliveryArrangements).values({
          requestId,
          deliveryType: "uber_direct",
          uberDeliveryId: delivery.id,
          uberTrackingUrl: trackingUrl,
          status: "CONFIRMED",
          deliveryMargin: platformFee.toFixed(2),
        }).onConflictDoUpdate({
          target: deliveryArrangements.requestId,
          set: { uberDeliveryId: delivery.id, uberTrackingUrl: trackingUrl, status: "CONFIRMED", deliveryMargin: platformFee.toFixed(2) },
        });
      } catch (apiErr: any) {
        console.error("[Uber Direct] Book handoff delivery error:", apiErr.message, "— falling back to simulated booking");
        trackingUrl = `https://track.uber.com/sim/${Date.now()}`;
        await db.insert(deliveryArrangements).values({
          requestId,
          deliveryType: "uber_direct",
          uberTrackingUrl: trackingUrl,
          status: "CONFIRMED",
          deliveryMargin: platformFee.toFixed(2),
        }).onConflictDoUpdate({
          target: deliveryArrangements.requestId,
          set: { uberTrackingUrl: trackingUrl, status: "CONFIRMED", deliveryMargin: platformFee.toFixed(2) },
        });
      }

      res.json({ trackingUrl });
    } catch (err: any) {
      console.error("[Uber Direct] Book handoff delivery unexpected error:", err.message);
      res.status(500).json({ error: "Failed to book delivery" });
    }
  });

  // Get live delivery status
  app.get("/api/uber/delivery/:deliveryId", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);

    if (!uberDirect.isConfigured()) {
      return res.status(503).json({ error: "Delivery is not available right now." });
    }

    try {
      const status = await uberDirect.getDeliveryStatus(req.params.deliveryId);
      res.json(status);
    } catch (err: any) {
      console.error("[Uber Direct] Status error:", err.message);
      res.status(502).json({ error: err.message });
    }
  });

  // ── Delivery arrangements ────────────────────────────────────────────────────

  // Create or update delivery arrangement with delivery/deposit method choices
  app.post("/api/delivery-arrangements", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const {
        requestId,
        deliveryMethod,
        depositMethod,
        uberQuoteFee,
        uberQuoteId,
        pickupAddress,
        dropoffAddress,
        depositAmount,
        depositProcessingFee,
        stripePaymentIntentId,
      } = req.body;

      // Courier delivery is not available yet: only in-person arrangements can be made.
      if (deliveryMethod && deliveryMethod !== "in_person") {
        const blocked = courierBlocked();
        if (blocked) return res.status(blocked.status).json(blocked.body);
      }

      // Verify the request belongs to the user
      const [request] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);

      if (!request) {
        return res.status(404).json({ error: "Request not found" });
      }

      // Check if user is either owner or requester
      const isOwner = request.items.ownerId === req.user.id;
      const isRequester = request.item_requests.requesterId === req.user.id;

      if (!isOwner && !isRequester) {
        return res.status(403).json({ error: "Unauthorized" });
      }

      // Calculate fees (frontend already calculated depositProcessingFee, so we use it directly)
      const deliveryMargin = deliveryMethod === 'shareswap_delivery' && uberQuoteFee ? 2.00 : null;
      const totalDeliveryFee = uberQuoteFee && deliveryMargin ? uberQuoteFee + deliveryMargin : null;
      const finalDepositProcessingFee = depositProcessingFee || (depositMethod === 'shareswap_deposit' && depositAmount ? depositAmount * 0.05 : null);

      // Check if arrangement already exists
      const [existingArrangement] = await db
        .select()
        .from(deliveryArrangements)
        .where(eq(deliveryArrangements.requestId, requestId))
        .limit(1);

      if (existingArrangement) {
        // Update existing arrangement
        const [updated] = await db
          .update(deliveryArrangements)
          .set({
            deliveryMethod,
            depositMethod,
            deliveryMargin: deliveryMargin?.toString(),
            totalDeliveryFee: totalDeliveryFee?.toString(),
            uberDeliveryFee: uberQuoteFee?.toString(),
            uberQuoteId: uberQuoteId || null,
            pickupAddress: pickupAddress || null,
            deliveryAddress: dropoffAddress || null,
            depositProcessingFee: finalDepositProcessingFee?.toString(),
            securityDeposit: depositAmount?.toString(),
            stripePaymentIntentId,
            stripeDepositStatus: stripePaymentIntentId ? 'authorized' : null,
          })
          .where(eq(deliveryArrangements.id, existingArrangement.id))
          .returning();

        res.json(updated);
      } else {
        // Create new arrangement
        const [newArrangement] = await db
          .insert(deliveryArrangements)
          .values({
            requestId,
            deliveryType: deliveryMethod === 'shareswap_delivery' ? 'UBER_DIRECT' : 'SELF_ARRANGE',
            deliveryMethod,
            depositMethod,
            deliveryMargin: deliveryMargin?.toString(),
            totalDeliveryFee: totalDeliveryFee?.toString(),
            uberDeliveryFee: uberQuoteFee?.toString(),
            uberQuoteId: uberQuoteId || null,
            pickupAddress: pickupAddress || null,
            deliveryAddress: dropoffAddress || null,
            depositProcessingFee: finalDepositProcessingFee?.toString(),
            securityDeposit: depositAmount?.toString(),
            stripePaymentIntentId,
            stripeDepositStatus: stripePaymentIntentId ? 'authorized' : null,
            status: "PENDING",
          })
          .returning();

        res.json(newArrangement);
      }
    } catch (error: any) {
      console.error("Error creating delivery arrangement:", error);
      res.status(500).json({ error: "Failed to create delivery arrangement." });
    }
  });

  // Get user notifications
  app.get("/api/notifications", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const userNotifications = await db
        .select()
        .from(notifications)
        .where(eq(notifications.userId, req.user.id))
        .orderBy(desc(notifications.createdAt))
        .limit(20);

      res.json(userNotifications.map(compactNotificationCopy));
    } catch (error) {
      console.error("Error fetching notifications:", error);
      res.status(500).json({ error: "Failed to fetch notifications" });
    }
  });

  // Transaction detail page — full request with joined item and users
  app.get("/api/item-requests/:id", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const requestId = parseInt(req.params.id);
    if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });

    try {
      const ownerAlias = alias(users, "owner");
      const requesterAlias = alias(users, "requester");

      const [row] = await db
        .select({
          // Core request fields
          id: itemRequests.id,
          requestType: itemRequests.requestType,
          status: itemRequests.status,
          message: itemRequests.message,
          startDate: itemRequests.startDate,
          endDate: itemRequests.endDate,
          createdAt: itemRequests.createdAt,
          deliveryMethod: itemRequests.deliveryMethod,
          depositMethod: itemRequests.depositMethod,
          negotiationStatus: itemRequests.negotiationStatus,
          termsAcceptedAt: itemRequests.termsAcceptedAt,
          termsDeclinedAt: itemRequests.termsDeclinedAt,
          counterProposedAt: itemRequests.counterProposedAt,
          // Deposit
          trustDepositAmount: itemRequests.trustDepositAmount,
          trustDepositBaseAmount: itemRequests.trustDepositBaseAmount,
          trustDiscountPercentage: itemRequests.trustDiscountPercentage,
          depositStatus: itemRequests.depositStatus,
          depositCapturedAmount: itemRequests.depositCapturedAmount,
          depositRefundedAmount: itemRequests.depositRefundedAmount,
          depositRetainedAmount: itemRequests.depositRetainedAmount,
          depositCardLast4: itemRequests.depositCardLast4,
          depositCardBrand: itemRequests.depositCardBrand,
          depositMode: itemRequests.depositMode,
          depositAuthorizedAt: itemRequests.depositAuthorizedAt,
          depositReleasedAt: itemRequests.depositReleasedAt,
          // Rental
          rentalAmount: itemRequests.rentalAmount,
          rentalProcessingFee: itemRequests.rentalProcessingFee,
          // Handoff
          confirmationMethod: itemRequests.confirmationMethod,
          handoffConfirmedAt: itemRequests.handoffConfirmedAt,
          borrowPeriodStartedAt: itemRequests.borrowPeriodStartedAt,
          actualHandoffAt: itemRequests.actualHandoffAt,
          actualReturnAt: itemRequests.actualReturnAt,
          handoffDisputeTriggered: itemRequests.handoffDisputeTriggered,
          handoffDisputeAt: itemRequests.handoffDisputeAt,
          handoffProofOwner: itemRequests.handoffProofOwner,
          handoffProofBorrower: itemRequests.handoffProofBorrower,
          // Return
          returnRequestedAt: itemRequests.returnRequestedAt,
          returnConfirmedAt: itemRequests.returnConfirmedAt,
          returnConditionOk: itemRequests.returnConditionOk,
          returnConditionNotes: itemRequests.returnConditionNotes,
          returnConditionRating: itemRequests.returnConditionRating,
          returnDisputeTriggered: itemRequests.returnDisputeTriggered,
          returnDisputeReason: itemRequests.returnDisputeReason,
          // Item
          itemId: items.id,
          itemName: items.name,
          itemDescription: items.description,
          itemPhotos: items.photos,
          itemCategory: items.category,
          itemReplacementValue: items.replacementValue,
          itemTier: items.tier,
          // Owner user
          ownerId: ownerAlias.id,
          ownerUsername: ownerAlias.username,
          ownerHandle: ownerAlias.handle,
          ownerDisplayName: ownerAlias.displayName,
          ownerIsVerified: ownerAlias.isVerified,
          ownerReputationLevel: ownerAlias.reputationLevel,
          ownerTrustScore: ownerAlias.trustScore,
          ownerAvatar: ownerAlias.avatarUrl,
          // Requester user
          requesterId: requesterAlias.id,
          requesterUsername: requesterAlias.username,
          requesterHandle: requesterAlias.handle,
          requesterDisplayName: requesterAlias.displayName,
          requesterIsVerified: requesterAlias.isVerified,
          requesterReputationLevel: requesterAlias.reputationLevel,
          requesterTrustScore: requesterAlias.trustScore,
          requesterAvatar: requesterAlias.avatarUrl,
        })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .innerJoin(ownerAlias, eq(ownerAlias.id, items.ownerId))
        .innerJoin(requesterAlias, eq(requesterAlias.id, itemRequests.requesterId))
        .where(
          and(
            eq(itemRequests.id, requestId),
            or(
              eq(items.ownerId, req.user.id),
              eq(itemRequests.requesterId, req.user.id)
            )
          )
        )
        .limit(1);

      if (!row) return res.status(404).json({ error: "Transaction not found" });
      res.json({
        ...row,
        depositPhase: depositCopy.depositLifecycleView({
          mode: (row as any).depositMode, status: row.depositStatus, amount: (row as any).trustDepositAmount,
          capturedAmount: row.depositCapturedAmount, refundedAmount: row.depositRefundedAmount, retainedAmount: row.depositRetainedAmount,
        }).phase,
      });
    } catch (error) {
      console.error("Error fetching item request detail:", error);
      res.status(500).json({ error: "Failed to fetch transaction" });
    }
  });

  // ── Extension Requests ──────────────────────────────────────────────────────

  // Claims deliberately use their own state machine; none of these endpoints
  // capture, cancel, or refund a deposit.
  app.get("/api/requests/:id/lifecycle", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const requestId = Number(req.params.id);
    const [request] = await db.select({ request: itemRequests, ownerId: items.ownerId })
      .from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(eq(itemRequests.id, requestId)).limit(1);
    if (!request) return res.status(404).json({ error: "Request not found" });
    if (request.request.requesterId !== req.user.id && request.ownerId !== req.user.id && !(req.user as any).isAdmin) return res.sendStatus(403);
    const [claims, events] = await Promise.all([
      db.select().from(securityClaims).where(eq(securityClaims.requestId, requestId)),
      db.select().from(requestLifecycleEvents).where(eq(requestLifecycleEvents.requestId, requestId)).orderBy(asc(requestLifecycleEvents.createdAt)),
    ]);
    const r = request.request;
    // The due day as a calendar date, and the hours since it ended in the request's zone.
    const deadline = returnDueDay(r);
    const deadlineInstant = returnDeadlineInstant(r);
    const lateHours = deadlineInstant ? Math.max(0, Math.floor((currentTime().getTime() - deadlineInstant.getTime()) / 3_600_000)) : 0;
    const lifecycleNow = currentTime();
    const timing = returnTiming(r, lifecycleNow);
    const role = request.ownerId === req.user.id ? "owner" : "borrower";
    const actions = role === "owner"
      ? ["open_claim", "arrange_return"]
      : ["respond_to_claim", "request_extension", "arrange_return"];
    if (role === "owner" && r.status === "RETURN_REQUESTED") {
      // The borrower says it is back: the owner's only choices are to confirm it or say it was not received.
      actions.splice(0, actions.length, "confirm_return");
    }
    res.json({
      lifecycle: {
        requestId: r.id, stage: r.status === "RETURN_REQUESTED" ? "ACTIVE" : (r.overdueStage || "ACTIVE"), deadline, lateHours, ...timing,
        claimDecisionDeadlineAt: r.claimDecisionDeadlineAt,
        settlementStartDeadlineAt: r.settlementStartDeadlineAt,
        role, actions,
        deposit: {
          currency: recordCurrency(r), mode: r.depositMode, status: r.depositStatus, amount: r.trustDepositAmount, expiresAt: r.depositAuthorizationExpiresAt, protectionReviewRequired: r.depositRenewalStatus === "protection_review_required",
          ...depositCopy.depositLifecycleView({
            mode: r.depositMode, status: r.depositStatus, amount: r.trustDepositAmount, capturedAmount: r.depositCapturedAmount,
            refundedAmount: r.depositRefundedAmount, retainedAmount: r.depositRetainedAmount, cardLast4: r.depositCardLast4, cardBrand: r.depositCardBrand,
          }),
          // true while an open claim's deposit charge has not completed (retryable)
          capturePending: r.depositMode === "authorization" && r.depositStatus !== "captured" && claims.some(c => ["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW", "APPROVED", "PROCESSING"].includes(c.status)),
        },
      },
      claims: claims.map(c => ({ id: c.id, claimType: c.claimType, status: c.status, reason: c.reason, evidence: c.evidence, borrowerResponse: c.borrowerResponse, borrowerEvidence: c.borrowerEvidence, requestedAmount: c.requestedAmount, approvedAmount: c.approvedAmount, decisionReason: c.decisionReason, responseDeadlineAt: c.responseDeadlineAt, settlementStatus: c.settlementStatus, createdAt: c.createdAt, decidedAt: c.decidedAt })),
      events: events.map(e => ({ eventType: e.eventType, createdAt: e.createdAt })),
    });
  });

  async function captureDepositForOpenedClaim(claimId: number, requestId: number) {
    try {
      const outcome = await ensureClaimDepositCaptured(claimId, stripe as any);
      if (outcome.status === "captured") {
        return { status: "captured" as const, chargedAmount: outcome.chargedAmount, cardLast4: outcome.cardLast4, cardBrand: outcome.cardBrand };
      }
      console.error(`[claims] deposit capture pending for claim ${claimId}: ${outcome.reason}`);
      const [info] = await db.select({ borrowerId: securityClaims.borrowerId, name: items.name })
        .from(securityClaims).innerJoin(itemRequests, eq(itemRequests.id, securityClaims.requestId))
        .innerJoin(items, eq(items.id, itemRequests.itemId)).where(eq(securityClaims.id, claimId)).limit(1);
      if (info) await db.insert(notifications).values({ userId: info.borrowerId, requestId, ...depositCopy.claimOpenedPendingCharge(info.name) });
      return { status: "pending" as const, chargedAmount: null, cardLast4: null, cardBrand: null, indeterminate: outcome.indeterminate };
    } catch (error) {
      console.error(`[claims] deposit capture failed for claim ${claimId}:`, error);
      return { status: "pending" as const, chargedAmount: null, cardLast4: null, cardBrand: null, indeterminate: false };
    }
  }

  app.post("/api/requests/:id/claims", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const requestId = Number(req.params.id), requestedAmount = Number(req.body.requestedAmount);
    if (!Number.isFinite(requestedAmount) || requestedAmount <= 0 || typeof req.body.reason !== "string" || !req.body.reason.trim())
      return res.status(400).json({ error: "reason and a positive requestedAmount are required" });
    // "missing_components" is the old name of "missing_parts"; app builds that predate the rename still send it.
    const claimType = String(req.body.claimType || "") === "missing_components" ? "missing_parts" : String(req.body.claimType || "");
    if (!["damage", "missing_parts", "lost", "non_return", "other"].includes(claimType) || !Array.isArray(req.body.evidence) || req.body.evidence.length === 0)
      return res.status(400).json({ error: "An allowlisted claimType and nonempty evidence are required" });
    // Files in the evidence list are private uploads of this member's own; a link to a public upload or to someone else's file is refused.
    const fileEntries = (req.body.evidence as unknown[]).filter((e) => typeof e === "string" && /^\/(storage|uploads|api\/private-files|api\/dispute-evidence)\//.test(e)) as string[];
    if (fileEntries.length && !(await allUploadedBy(fileEntries, (req.user as { id: number }).id, "claim_evidence"))) {
      return res.status(400).json({ error: "Evidence photos must be uploaded through the claim evidence upload, by you." });
    }
    try {
      const claim = await db.transaction(async tx => {
        await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${requestId} FOR UPDATE`);
        const [row] = await tx.select({ ownerId: items.ownerId, borrowerId: itemRequests.requesterId, deposit: itemRequests.trustDepositAmount, maxLiability: itemRequests.maxLiabilityAmount, endDate: itemRequests.endDate, returnDeadlineAt: itemRequests.returnDeadlineAt, pi: itemRequests.depositPaymentIntentId, depositMethod: itemRequests.depositMethod, depositStatus: itemRequests.depositStatus, depositOperation: itemRequests.depositRenewalStatus, stage: itemRequests.overdueStage, requestStatus: itemRequests.status, expires: itemRequests.depositAuthorizationExpiresAt, mode: itemRequests.depositMode })
          .from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(eq(itemRequests.id, requestId)).limit(1);
        if (!row) throw Object.assign(new Error("Request not found"), { status: 404 });
        if (row.ownerId !== req.user.id) throw Object.assign(new Error("Only the owner can open a claim"), { status: 403 });
        if (row.depositMethod === "in_person") throw Object.assign(new Error(depositCopy.IN_PERSON_DEPOSIT_NO_CLAIM), { status: 409 });
        if (!row.pi || row.depositOperation === "terminal_action" || !["authorized", "held", "disputed", "SECURED_REFUNDABLE", "secured_refundable"].includes(row.depositStatus || ""))
          throw Object.assign(new Error("No deposit hold or charged deposit is available for this request"), { status: 409 });
        // A claim on a deposit HOLD can only be opened until 24 hours before the hold expires: a claim captures the deposit, and the capture
        // needs time before the hold lapses. After that the hold is released and the owner is not covered.
        const isHold = row.mode === "authorization";
        const holdDeadline = isHold ? holdClaimDeadline({ depositMode: row.mode, depositAuthorizationExpiresAt: row.expires }) : null;
        if (holdDeadline && currentTime().getTime() > holdDeadline.getTime())
          throw Object.assign(new Error(holdClaimDeadlinePassedMessage(holdDeadline)), { status: 409, code: "HOLD_CLAIM_DEADLINE_PASSED" });
        // The stored stage only moves when the overdue sweep runs, so read the stage off the deadline now:
        // the deadline is the end of the due day in the request's zone, and claims open 24 hours after it.
        const deadlineInstant = returnDeadlineInstant(row);
        const claimStage = row.stage === "RETURNED_PENDING_REVIEW" || !deadlineInstant ? row.stage : overdueStageAt(deadlineInstant, currentTime());
        const nonReturn = ["non_return", "lost"].includes(claimType);
        if (nonReturn && row.requestStatus === "RETURN_REQUESTED")
          throw Object.assign(new Error("The borrower says the item was returned. Confirm the return, or tell them it was not received, before opening a non-return claim."), { status: 409 });
        if (nonReturn && !claimAllowedAtStage(claimType, claimStage))
          throw Object.assign(new Error("Non-return claims require the item to be at least 24 hours overdue"), { status: 409 });
        if (!nonReturn && !claimAllowedAtStage(claimType, claimStage))
          throw Object.assign(new Error("Damage/missing claims require return review or the item to be at least 24 hours overdue"), { status: 409 });
        // Damage, missing-parts and other claims are capped at the deposit. A non-return or lost claim may go up to the maximum the
        // borrower acknowledged when they requested the item (the deposit is the ceiling when none was recorded).
        const ceiling = claimCeiling(claimType, Number(row.deposit || 0), row.maxLiability != null ? Number(row.maxLiability) : null);
        if (requestedAmount > ceiling) throw Object.assign(new Error(ceiling > Number(row.deposit || 0) ? "Claim cannot exceed the maximum non-return charge" : "Claim cannot exceed the security deposit"), { status: 400 });
        const [existing] = await tx.select({ id: securityClaims.id }).from(securityClaims).where(and(eq(securityClaims.requestId, requestId), inArray(securityClaims.status, ["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW", "APPROVED", "PROCESSING"]))).limit(1);
        if (existing) throw Object.assign(new Error("An active claim already exists"), { status: 409 });
        const now = new Date();
        const [created] = await tx.insert(securityClaims).values({
          requestId, ownerId: row.ownerId!, borrowerId: row.borrowerId, claimType, reason: req.body.reason.trim(), evidence: req.body.evidence,
          requestedAmount: requestedAmount.toFixed(2), depositPaymentIntentId: row.pi, status: "CUSTOMER_RESPONSE_PENDING",
          borrowerNotifiedAt: now, responseDeadlineAt: new Date(now.getTime() + OVERDUE_POLICY.borrowerResponseHours * 3600_000),
        }).returning();
        if (row.expires) {
          const decisionDeadline = new Date(row.expires.getTime() - OVERDUE_POLICY.claimDecisionBufferHours * 3600_000);
          await tx.update(itemRequests).set({
            claimDecisionDeadlineAt: decisionDeadline,
            settlementStartDeadlineAt: new Date(decisionDeadline.getTime() - OVERDUE_POLICY.CAPTURE_OPERATION_SAFETY_BUFFER_MINUTES * 60_000),
          }).where(eq(itemRequests.id, requestId));
        }
        // A loan that already came back keeps its item unavailable until this claim is resolved.
        await holdItemForOpenClaim(tx, requestId);
        await tx.insert(requestLifecycleEvents).values({ requestId, eventType: "CLAIM_OPENED", actorId: req.user.id, idempotencyKey: `claim-opened-${created.id}`, details: { claimId: created.id } });
        return created;
      });
      // Opening a claim is the explicit trigger that charges the deposit. This
      // runs after the claim row committed (no DB transaction is open across the
      // Stripe call). If it cannot complete the claim stays open with a retryable
      // pending-capture state; the borrower is never shown "charged" without a
      // real capture.
      const depositCapture = await captureDepositForOpenedClaim(claim.id, requestId);
      // The borrower's phone is told as soon as a claim is opened, whether or not the deposit charge has finished.
      void pushClaimOpenedToBorrower(claim.id);
      res.status(201).json({ ...claim, depositCapture });
    } catch (error: any) { res.status(error.status || 500).json({ error: error.message || "Could not open claim" }); }
  });

  // The borrower's side of a claim: a written response and up to 5 evidence photos (private claim-evidence uploads of their own),
  // shown to the admin beside the owner's evidence.
  app.post("/api/claims/:id/respond", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    if (typeof req.body.response !== "string") return res.status(400).json({ error: "response is required" });
    const MAX_CLAIM_RESPONSE_PHOTOS = 5;
    const borrowerEvidence: unknown = req.body.evidence ?? [];
    if (!Array.isArray(borrowerEvidence) || borrowerEvidence.some((e) => typeof e !== "string")) return res.status(400).json({ error: "evidence must be a list of photos" });
    if (borrowerEvidence.length > MAX_CLAIM_RESPONSE_PHOTOS) return res.status(400).json({ error: `Add at most ${MAX_CLAIM_RESPONSE_PHOTOS} photos.` });
    if (borrowerEvidence.length && !(await allUploadedBy(borrowerEvidence as string[], (req.user as { id: number }).id, "claim_evidence"))) {
      return res.status(400).json({ error: "Evidence photos must be uploaded through the claim evidence upload, by you." });
    }
    const [claim] = await db.update(securityClaims).set({ borrowerResponse: req.body.response, borrowerEvidence, borrowerRespondedAt: new Date(), status: "UNDER_REVIEW", updatedAt: new Date() })
      .where(and(eq(securityClaims.id, Number(req.params.id)), eq(securityClaims.borrowerId, req.user.id), eq(securityClaims.status, "CUSTOMER_RESPONSE_PENDING"))).returning();
    if (!claim) return res.status(409).json({ error: "Claim is not awaiting your response" });
    await db.insert(requestLifecycleEvents).values({ requestId: claim.requestId, eventType: "CLAIM_RESPONSE", actorId: req.user.id, idempotencyKey: `claim-response-${claim.id}`, details: {} }).onConflictDoNothing();
    res.json(claim);
  });

  // Dedicated claim queue. Deposit settlement is deliberately a separate,
  // explicit admin action after a decision has been recorded.
  app.get("/api/admin/claims", requireAdmin, async (_req, res) => {
    const claims = await db.select({
      claim: securityClaims,
      depositAmount: itemRequests.trustDepositAmount,
      depositStatus: itemRequests.depositStatus,
      returnDeadline: itemRequests.endDate,
      chargedAmount: itemRequests.depositCapturedAmount,
      refundedAmount: itemRequests.depositRefundedAmount,
      retainedAmount: itemRequests.depositRetainedAmount,
      cardLast4: itemRequests.depositCardLast4,
      cardBrand: itemRequests.depositCardBrand,
    }).from(securityClaims)
      .innerJoin(itemRequests, eq(itemRequests.id, securityClaims.requestId))
      .orderBy(asc(securityClaims.createdAt));
    res.json(claims.map(({ claim, ...request }) => ({ ...claim, ...request })));
  });

  // The pickup condition photos of a claim's request, for the admin reviewing it (private-file URLs, so only people allowed to read them can open them).
  app.get("/api/admin/requests/:requestId/condition-photos", requireAdmin, async (req, res) => {
    const requestId = parseInt(String(req.params.requestId), 10);
    if (!Number.isInteger(requestId)) return res.status(400).json({ error: "Invalid request" });
    return res.json({ photos: await conditionPhotosFor(requestId, null) });
  });

  app.post("/api/admin/claims/:id/decision", requireAdmin, csrfProtection, async (req, res) => {
    const approved = req.body.decision === "approve", amount = Number(req.body.approvedAmount);
    if (!["approve", "reject"].includes(req.body.decision) || (approved && (!Number.isFinite(amount) || amount <= 0)) || typeof req.body.reason !== "string")
      return res.status(400).json({ error: "Valid decision, reason, and approvedAmount are required" });
    // Never trust a client-side cap: the recorded deposit remains the maximum
    // protection available to an approved claim.
    if (approved) {
      const [limit] = await db.select({ deposit: itemRequests.trustDepositAmount, maxLiability: itemRequests.maxLiabilityAmount, claimType: securityClaims.claimType })
        .from(securityClaims).innerJoin(itemRequests, eq(itemRequests.id, securityClaims.requestId))
        .where(eq(securityClaims.id, Number(req.params.id))).limit(1);
      if (!limit) return res.status(404).json({ error: "Claim not found" });
      const deposit = Number(limit.deposit || 0);
      const ceiling = claimCeiling(limit.claimType, deposit, limit.maxLiability != null ? Number(limit.maxLiability) : null);
      if (amount > ceiling) return res.status(400).json({ error: ceiling > deposit ? "Approved amount cannot exceed the maximum non-return charge" : "Approved amount cannot exceed the security deposit" });
    }
    if (approved) {
      // The deposit must really be charged before a claim can retain any of it.
      // Idempotent: a no-op when it was already charged at claim open.
      const ensured = await ensureClaimDepositCaptured(Number(req.params.id), stripe as any);
      if (ensured.status !== "captured") return res.status(409).json({ error: `The security deposit has not been charged yet; retry shortly. ${ensured.reason}` });
    }
    let claim: typeof securityClaims.$inferSelect | undefined;
    try {
      claim = await db.transaction(async tx => {
        const now = new Date();
        await tx.execute(sql`SELECT 1 FROM ${securityClaims} WHERE ${securityClaims.id} = ${Number(req.params.id)} FOR UPDATE`);
        const [current] = await tx.select().from(securityClaims).where(eq(securityClaims.id, Number(req.params.id))).limit(1);
        if (!current || !["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW"].includes(current.status)) throw Object.assign(new Error("Claim is not eligible for decision"), { status: 409 });
        if (current.status === "OPEN") throw Object.assign(new Error("Claim must enter borrower response or review before a decision"), { status: 409 });
        // A pending borrower response cannot be bypassed. Once its server-side
        // deadline passes, explicitly move it to review before deciding.
        if (current.status === "CUSTOMER_RESPONSE_PENDING" && (!current.responseDeadlineAt || current.responseDeadlineAt > now)) {
          throw Object.assign(new Error("Borrower response period has not elapsed"), { status: 409 });
        }
        if (current.status === "CUSTOMER_RESPONSE_PENDING") await tx.update(securityClaims).set({ status: "UNDER_REVIEW", updatedAt: now }).where(eq(securityClaims.id, current.id));
        const [request] = await tx.select({ deadline: itemRequests.claimDecisionDeadlineAt }).from(itemRequests).where(eq(itemRequests.id, current.requestId)).limit(1);
        if (approved && request?.deadline && request.deadline <= now) {
          await tx.update(itemRequests).set({ depositStatus: "EXPIRED_UNSECURED" }).where(eq(itemRequests.id, current.requestId));
          await noteDepositUncollectible(current.requestId, tx, now);
          await tx.update(securityClaims).set({ settlementStatus: "MANUAL_REVIEW", updatedAt: now }).where(eq(securityClaims.id, current.id));
          throw Object.assign(new Error("Claim decision deadline elapsed; manual review required"), { status: 409 });
        }
        const [updated] = await tx.update(securityClaims).set({ status: approved ? "APPROVED" : "REJECTED", approvedAmount: approved ? amount.toFixed(2) : null, decisionReason: req.body.reason, decidedBy: req.user.id, decidedAt: now, updatedAt: now })
          .where(eq(securityClaims.id, current.id)).returning();
        return updated;
      });
    } catch (error: any) { return res.status(error.status || 500).json({ error: error.message || "Could not decide claim" }); }
    if (!claim) return res.status(409).json({ error: "Claim is not eligible for decision" });
    if (!approved) {
      // The claim is resolved (not upheld): the item can be listed again once nothing else holds it.
      await releaseItemAfterClaimClosed(db, claim.requestId).catch((error) => console.error("Could not make the item available after a rejected claim:", error));
      try { await releaseRejectedClaim(claim.id, stripe as any); }
      catch (error: any) { return res.status(409).json({ error: error.message || "Claim rejected but the deposit return requires review" }); }
      // The deposit is back with the renter: if that was the last claim on a disputed borrow or rental, complete it (and pay a rental's owner) now.
      await completeRequestsWithResolvedClaims({ onlyRequestIds: [claim.requestId], stripe: stripe as any });
    }
    res.json(claim);
  });

  app.post("/api/admin/claims/:id/settle", requireAdmin, csrfProtection, async (req, res) => {
    try {
      const settled = await settleApprovedClaim(Number(req.params.id), stripe as any);
      // The claim is settled: if it was the last one on a disputed borrow or rental, complete it (and pay a rental's owner) now.
      const [claim] = await db.select({ requestId: securityClaims.requestId }).from(securityClaims).where(eq(securityClaims.id, Number(req.params.id))).limit(1);
      if (claim) await completeRequestsWithResolvedClaims({ onlyRequestIds: [claim.requestId], stripe: stripe as any });
      res.json(settled);
    }
    catch (error: any) { res.status(409).json({ error: error.message || "Settlement could not be completed" }); }
  });
  app.post("/api/admin/settlement-operations/:id/reconcile", requireAdmin, csrfProtection, async (req, res) => {
    try { res.json(await reconcileSettlementOperation(Number(req.params.id), stripe as any)); }
    catch (error: any) { res.status(409).json({ error: error.message || "Settlement reconciliation is indeterminate" }); }
  });

  // GET pending extension for a request
  app.get("/api/requests/:id/extension", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const requestId = parseInt(req.params.id);
    if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });
    try {
      const [ext] = await db
        .select()
        .from(extensionRequests)
        .where(
          and(
            eq(extensionRequests.requestId, requestId),
            eq(extensionRequests.status, "pending")
          )
        )
        .orderBy(desc(extensionRequests.createdAt))
        .limit(1);
      res.json(ext || null);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch extension request" });
    }
  });

  // POST borrower requests an extension
  app.post("/api/requests/:id/extension", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const requestId = parseInt(req.params.id);
    if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });
    const { days } = req.body;
    const addDays = parseInt(days);
    if (![1, 2, 3].includes(addDays)) return res.status(400).json({ error: "days must be 1, 2, or 3" });

    try {
      const result = await db.transaction(async (tx) => {
        // Serialize extension state transitions with return initiation and
        // concurrent requests for this borrow.
        await tx.execute(sql`
          SELECT 1 FROM ${itemRequests}
          WHERE ${itemRequests.id} = ${requestId}
          FOR UPDATE
        `);

        const [borrow] = await tx
          .select({
            requesterId: itemRequests.requesterId,
            ownerId: items.ownerId,
            itemId: itemRequests.itemId,
            status: itemRequests.status,
            endDate: itemRequests.endDate,
            returnDeadlineAt: itemRequests.returnDeadlineAt,
            itemName: items.name,
            requestType: itemRequests.requestType,
            replacementValue: items.replacementValue,
            category: items.category,
            securityDeposit: items.securityDeposit,
            dollarsPrice: items.dollarsPrice,
          })
          .from(itemRequests)
          .innerJoin(items, eq(items.id, itemRequests.itemId))
          .where(eq(itemRequests.id, requestId))
          .limit(1);

        if (!borrow) return { status: 404, error: "Request not found" };
        if (borrow.requesterId !== req.user.id) return { status: 403, error: "Not your borrow" };
        if (!["IN_PROGRESS", "RETURN_DUE", "OVERDUE_GRACE", "OVERDUE", "SERIOUSLY_OVERDUE"].includes(borrow.status)) {
          return { status: 400, error: "This transaction can no longer be extended" };
        }

        const [alreadyUsed] = await tx
          .select({ id: extensionRequests.id })
          .from(extensionRequests)
          .where(and(eq(extensionRequests.requestId, requestId), eq(extensionRequests.status, "accepted")))
          .limit(1);
        if (alreadyUsed) return { status: 400, error: "Extension already used for this transaction" };
        const deadline = extensionDeadline(borrow);
        if (!deadline) return { status: 400, error: "Borrow has no end date" };

        // A rental can only be extended before its return deadline (the extra days are paid for, and they must continue the rental, not
        // reopen one that is already due). A borrow can be extended before or after the due time: after it, the new date counts from now,
        // so it is never in the past.
        const nowAt = currentTime();
        const pastDue = nowAt.getTime() >= deadline.getTime();
        if (borrow.requestType === "RENT" && pastDue) {
          return { status: 400, error: "A rental can only be extended before its return deadline." };
        }
        const newEnd = new Date(pastDue ? nowAt : deadline);
        newEnd.setUTCDate(newEnd.getUTCDate() + addDays);

        // A rental extension is paid (the item's daily rate x the extra days, plus the processing fee), charged only if the owner accepts;
        // a borrow extension stays free.
        const quote = borrow.requestType === "RENT" ? extensionQuote(borrow, addDays) : null;
        if (borrow.requestType === "RENT" && !quote) return { status: 400, error: "This rental has no rate to price an extension" };

        // A new request replaces an unanswered request; the row lock ensures
        // that the owner cannot accept the replaced request concurrently.
        await tx
          .update(extensionRequests)
          .set({ status: "declined", respondedAt: new Date() })
          .where(and(eq(extensionRequests.requestId, requestId), inArray(extensionRequests.status, ["pending", "payment_failed"])));

        const [ext] = await tx
          .insert(extensionRequests)
          .values({
            requestId,
            borrowerId: req.user.id,
            ownerId: borrow.ownerId,
            requestedEndDate: newEnd,
            previousEndDate: deadline,
            status: "pending",
            message: `+${addDays} day${addDays > 1 ? "s" : ""}`,
            ...(quote ? { rentalAmount: quote.rentalAmount.toFixed(2), processingFee: quote.processingFee.toFixed(2) } : {}),
          })
          .returning();

        // Asking for more time records the one communication credit. Preserve
        // it when a borrower changes an unanswered extension request.
        await tx
          .update(itemRequests)
          .set({
            returnDelayNotifiedAt: sql`COALESCE(${itemRequests.returnDelayNotifiedAt}, NOW())`,
            returnDelayReason: sql`COALESCE(${itemRequests.returnDelayReason}, 'Borrower requested an extension in advance')`,
          })
          .where(eq(itemRequests.id, requestId));

        const borrowerName = publicName(req.user) || "The borrower";
        const [extensionNotification] = await tx.insert(notifications).values({
          userId: borrow.ownerId,
          type: "extension_requested",
          title: "Short Extension Requested",
          message: `${borrowerName.slice(0, 15)} wants +${addDays}d for "${borrow.itemName.length > 18 ? borrow.itemName.slice(0, 18) + "…" : borrow.itemName}" (due ${newEnd.toLocaleDateString("en-US", { month: "short", day: "numeric" })})${quote ? `: $${quote.rentalAmount.toFixed(quote.rentalAmount % 1 === 0 ? 0 : 2)} to earn` : ""}.`,
          itemId: borrow.itemId,
          requestId,
          isRead: false,
        }).returning();

        const [extensionMessage] = await tx.insert(messages).values({
          content: `⏳ Extension requested: +${addDays} day${addDays > 1 ? "s" : ""} (new return date: ${newEnd.toLocaleDateString("en-US", { month: "short", day: "numeric" })})${quote ? `, $${quote.rentalAmount.toFixed(quote.rentalAmount % 1 === 0 ? 0 : 2)}` : ""}`,
          senderId: req.user.id,
          receiverId: borrow.ownerId,
          requestId,
          messageType: "event",
          metadata: {
            eventType: "extension_requested",
            days: addDays,
            requestedEndDate: newEnd.toISOString(),
            extensionId: ext.id,
            ...(quote ? { amount: quote.rentalAmount, processingFee: quote.processingFee } : {}),
          },
        }).returning();

        return { ext, borrow, extensionNotification, extensionMessage };
      });

      if ("error" in result) return res.status(result.status).json({ error: result.error });

      sendFrame(result.borrow.ownerId, { type: "new_message", message: result.extensionMessage });
      sendFrame(result.borrow.ownerId, { type: "new_notification", notification: result.extensionNotification });
      sendPushToUser(
        result.borrow.ownerId,
        {
          title: result.extensionNotification.title,
          body: result.extensionNotification.message,
          data: {
            screen: "chat",
            chatUserId: req.user.id,
            requestId,
            itemId: result.borrow.itemId,
          },
        },
        "requests",
      ).catch(() => {});

      res.json(result.ext);
    } catch (error) {
      console.error("Extension request error:", error);
      res.status(500).json({ error: "Failed to create extension request" });
    }
  });

  // GET the price of 1, 2 and 3 extra days (rentals only; a borrow extension is free)
  app.get("/api/requests/:id/extension-quote", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const requestId = parseInt(req.params.id);
    if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });
    try {
      const [row] = await db
        .select({
          requesterId: itemRequests.requesterId, ownerId: items.ownerId, requestType: itemRequests.requestType,
          replacementValue: items.replacementValue, category: items.category, securityDeposit: items.securityDeposit, dollarsPrice: items.dollarsPrice,
        })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);
      if (!row) return res.status(404).json({ error: "Request not found" });
      if (row.requesterId !== req.user.id && row.ownerId !== req.user.id) return res.status(403).json({ error: "Not your request" });
      if (row.requestType !== "RENT") return res.json({ paid: false, quotes: [] });
      return res.json({ paid: true, quotes: [1, 2, 3].map((d) => extensionQuote(row, d)).filter(Boolean) });
    } catch (error) {
      return res.status(500).json({ error: "Failed to price the extension" });
    }
  });

  // Delivers what a committed extension step produced: the live frames and the pushes.
  // Returns when the pushes are on their way, so a caller that is about to exit (the scheduled script) can wait for them.
  const deliverExtension = (deliveries: ExtensionDelivery[]): Promise<void> => {
    const pushes: Promise<unknown>[] = [];
    for (const d of deliveries) {
      if (d.message) sendFrame(d.userId, { type: "new_message", message: d.message });
      if (d.notification) sendFrame(d.userId, { type: "new_notification", notification: d.notification });
      if (d.push) pushes.push(sendPushToUser(d.userId, { title: d.push.title, body: d.push.body, data: d.push.data }, "requests").catch(() => {}));
    }
    return Promise.all(pushes).then(() => undefined);
  };
  const extensionStripe = () => (options.stripe ?? stripe) as any;

  // POST owner responds to extension (accept / decline). Accepting a rental extension charges the renter's saved card first.
  app.post("/api/requests/:id/extension/respond", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const requestId = parseInt(req.params.id);
    if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });
    const { action } = req.body; // "accept" | "decline"
    if (!["accept", "decline"].includes(action)) return res.status(400).json({ error: "action must be accept or decline" });
    try {
      const out = await respondToExtension({ requestId, userId: req.user.id, action, stripe: extensionStripe(), now: currentTime() });
      deliverExtension(out.deliveries);
      if (!out.ok) return res.status(out.status).json({ error: out.error, ...(out.body ?? {}) });
      return res.json(out.body);
    } catch (error: any) {
      console.error("Extension respond error:", error);
      return res.status(error.status || 500).json({ error: error.message || "Failed to respond to extension" });
    }
  });

  // POST renter retries the payment of an accepted rental extension whose payment failed (after changing their card, or with the same one)
  app.post("/api/requests/:id/extension/retry-payment", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const requestId = parseInt(req.params.id);
    if (isNaN(requestId)) return res.status(400).json({ error: "Invalid id" });
    try {
      const out = await retryExtensionPayment({ requestId, userId: req.user.id, stripe: extensionStripe(), now: currentTime() });
      deliverExtension(out.deliveries);
      if (!out.ok) return res.status(out.status).json({ error: out.error, ...(out.body ?? {}) });
      return res.json(out.body);
    } catch (error: any) {
      console.error("Extension payment retry error:", error);
      return res.status(error.status || 500).json({ error: error.message || "Failed to retry the extension payment" });
    }
  });

  // GET all active extensions (pending + accepted) involving the current user
  app.get("/api/extensions/active", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const exts = await db
        .select()
        .from(extensionRequests)
        .where(
          and(
            or(
              eq(extensionRequests.status, "pending"),
              eq(extensionRequests.status, "accepted"),
              // An accepted rental extension whose payment is being taken or failed: the renter can retry it, the owner sees it is unpaid.
              eq(extensionRequests.status, "charging"),
              eq(extensionRequests.status, "payment_failed")
            ),
            or(
              eq(extensionRequests.borrowerId, req.user.id),
              eq(extensionRequests.ownerId, req.user.id)
            )
          )
        );
      res.json(exts);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch extensions" });
    }
  });

  // Mark notification as read
  app.patch("/api/notifications/:id/read", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const notificationId = parseInt(req.params.id);

    try {
      const [updated] = await db
        .update(notifications)
        .set({ isRead: true })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.userId, req.user.id)
          )
        )
        .returning();

      if (!updated) {
        return res.status(404).json({ error: "Notification not found" });
      }

      res.json(updated);
    } catch (error) {
      console.error("Error marking notification as read:", error);
      res.status(500).json({ error: "Failed to update notification" });
    }
  });

  // Mark all notifications as read
  app.post("/api/notifications/read-all", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      await db
        .update(notifications)
        .set({ isRead: true })
        .where(
          and(
            eq(notifications.userId, req.user.id),
            eq(notifications.isRead, false)
          )
        );

      res.json({ success: true });
    } catch (error) {
      console.error("Error marking all notifications as read:", error);
      res.status(500).json({ error: "Failed to update notifications" });
    }
  });

  // Get unread notification count
  app.get("/api/notifications/unread-count", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const [result] = await db
        .select({ count: sql<number>`count(*)` })
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, req.user.id),
            eq(notifications.isRead, false)
          )
        );

      res.json({ count: result.count });
    } catch (error) {
      console.error("Error fetching unread count:", error);
      res.status(500).json({ error: "Failed to fetch unread count" });
    }
  });

  // Check and generate return reminders for active borrows/rentals.
  // Supplying a user ID scopes the work to their items/borrows; the server-side
  // sweep deliberately evaluates every active transaction.
  async function processReturnReminders(userId?: number): Promise<{ remindersCreated: number }> {
      const now = new Date();
      // DB-only reconciliation of actual, previously persisted authorization
      // deadlines. It cannot renew, capture, cancel, refund, or call Stripe.
      await reconcileClaimDeadlines(now);
      // Admins hear 48 hours before Stripe's evidence deadline, or a disputed rental's deposit authorization, runs out. DB-only.
      try {
        await alertDisputeDeadlines(now);
      } catch (error) {
        console.error("[dispute-alerts] could not check dispute deadlines:", error);
      }
      // "Today" and "two days from now" are calendar days in the request zone. Dates are stored as
      // UTC-midnight timestamps, so the window ends at the UTC midnight of that calendar day.
      const sweepZone = timezoneForRequest();
      const todayStart = startOfLocalDay(now, sweepZone)!;
      const twoDaysFromNow = new Date(`${addCalendarDays(calendarDayInZone(now, sweepZone), 2)}T00:00:00.000Z`);
      const userScope = userId === undefined
        ? sql`TRUE`
        : or(
            eq(itemRequests.requesterId, userId),
            eq(items.ownerId, userId),
          );

      const activeRequests = await db
        .select({
          request: itemRequests,
          item: items,
          owner: users,
        })
        .from(itemRequests)
        .innerJoin(items, eq(itemRequests.itemId, items.id))
        .innerJoin(users, eq(items.ownerId, users.id))
        .where(
          and(
            userScope,
            or(
              and(
                eq(itemRequests.requestType, "BORROW"),
                inArray(itemRequests.status, OVERDUE_SWEEP_BORROW_STATUSES),
              ),
              and(
                eq(itemRequests.requestType, "RENT"),
                eq(itemRequests.status, "IN_PROGRESS"),
              ),
            ),
            isNull(itemRequests.actualReturnAt),
            sql`${itemRequests.endDate} IS NOT NULL AND ${itemRequests.endDate} <= ${twoDaysFromNow}`,
          ),
        );

      let remindersCreated = 0;

      const createReminder = async (
        recipientId: number,
        partnerId: number,
        requestId: number,
        itemId: number,
        type: string,
        title: string,
        message: string,
      ) => {
        const inserted = await db.transaction(async (tx) => {
          await tx.execute(sql`
            SELECT 1 FROM ${itemRequests}
            WHERE ${itemRequests.id} = ${requestId}
            FOR UPDATE
          `);
          const [eligibleRequest] = await tx.select({ id: itemRequests.id })
            .from(itemRequests)
            .where(and(
              eq(itemRequests.id, requestId),
              or(
                and(
                  eq(itemRequests.requestType, "BORROW"),
                  inArray(itemRequests.status, OVERDUE_SWEEP_BORROW_STATUSES),
                ),
                and(
                  eq(itemRequests.requestType, "RENT"),
                  eq(itemRequests.status, "IN_PROGRESS"),
                ),
              ),
              isNull(itemRequests.actualReturnAt),
            ))
            .limit(1);
          if (!eligibleRequest) return false;

          const [existingNotification] = await tx
            .select({ id: notifications.id })
            .from(notifications)
            .where(
              and(
                eq(notifications.userId, recipientId),
                eq(notifications.requestId, requestId),
                eq(notifications.type, type),
                gte(notifications.createdAt, todayStart),
              ),
            )
            .limit(1);
          if (existingNotification) return false;

          await tx.insert(notifications).values({
            userId: recipientId,
            type,
            title,
            message,
            itemId,
            requestId,
            isRead: false,
          });
          return true;
        });
        if (!inserted) return;
        remindersCreated++;

        sendPushToUser(recipientId, {
          title,
          body: message,
          data: { screen: "chat", chatUserId: partnerId, requestId, itemId },
        }, "requests").catch((err) =>
          console.error("[push] return-reminder push failed:", err),
        );
      };

      for (const { request, item, owner } of activeRequests) {
        if (!request.endDate) continue;
        // This sweep has no Stripe dependency and intentionally only records
        // communications/lifecycle state. Financial settlement is reachable
        // solely through an approved claim's explicit settlement endpoint.
        // The return deadline is the END of the due day in the request's zone (not UTC midnight, which is 5 PM the evening before in Vancouver).
        const returnDeadline = returnDeadlineInstant(request)!;
        const nextStage = currentOverdueStage(request, now);
        // A borrow with a deposit HOLD: the owner's messages say by when a claim can still be opened (hold-claim-deadline.ts).
        const holdState = request.requestType === "BORROW" && request.depositMode === "authorization"
          ? holdClaimState(request, now, await openClaimOnRequest(db, request.id))
          : ({ kind: "none" } as const);
        if (nextStage !== (request.overdueStage || "ACTIVE")) {
          const transitionKey = `overdue-stage-${request.id}-${nextStage}-${returnDeadline.toISOString()}`;
          const transitioned = await db.transaction(async tx => {
            await tx.execute(sql`
              SELECT 1 FROM ${itemRequests}
              WHERE ${itemRequests.id} = ${request.id}
              FOR UPDATE
            `);
            const activeStatus = request.requestType === "BORROW"
              ? inArray(itemRequests.status, OVERDUE_SWEEP_BORROW_STATUSES)
              : eq(itemRequests.status, "IN_PROGRESS");
            const [updated] = await tx.update(itemRequests).set({
              overdueStage: nextStage,
              overdueStageChangedAt: now,
              returnDeadlineAt: request.returnDeadlineAt || request.endDate,
            }).where(and(
              eq(itemRequests.id, request.id),
              eq(itemRequests.requestType, request.requestType),
              activeStatus,
              isNull(itemRequests.actualReturnAt),
              or(isNull(itemRequests.overdueStage), ne(itemRequests.overdueStage, nextStage)),
            )).returning({ id: itemRequests.id });
            if (!updated) return false;
            await tx.insert(requestLifecycleEvents).values({
              requestId: request.id, eventType: `OVERDUE_${nextStage}`, idempotencyKey: transitionKey,
              details: { from: request.overdueStage || "ACTIVE", to: nextStage, deadline: returnDeadline.toISOString() },
            }).onConflictDoNothing();
            return true;
          });
          if (transitioned && nextStage !== "ACTIVE") {
            const lateHours = Math.max(0, Math.floor((now.getTime() - returnDeadline.getTime()) / 3_600_000));
            const stageCopy: Record<string, { title: string; borrowerTitle?: string; ownerTitle?: string; borrower: string; owner: string }> = {
              RETURN_DUE: { title: "Return due", borrowerTitle: "Return Item to Owner", ownerTitle: "Get Your Item Back", borrower: `"${item.name}" is due now. Please arrange return.`, owner: `"${item.name}" is due for return.` },
              OVERDUE_GRACE: { title: "Return overdue", borrowerTitle: "Overdue - Return Item to Owner", ownerTitle: "Overdue - Get Your Item Back", borrower: `"${item.name}" is overdue by ${lateHours} hours. Please arrange return.`, owner: `"${item.name}" has not yet been returned. You may now open a non-return claim.` },
              OVERDUE: { title: "Return overdue", borrowerTitle: "Overdue - Return Item to Owner", ownerTitle: "Overdue - Get Your Item Back", borrower: `"${item.name}" is overdue. Arrange return or request an extension.`, owner: `"${item.name}" remains overdue.` },
              SERIOUSLY_OVERDUE: { title: "Final return warning", borrower: `"${item.name}" is significantly overdue. The owner may open a non-return claim.`, owner: `"${item.name}" is significantly overdue; you may report an issue.` },
              NON_RETURN_REVIEW: { title: "Not returned", borrower: `"${item.name}" has not been returned. Please return it as soon as possible. The owner can open a claim against you.`, owner: `"${item.name}" has not been returned. You can open a claim to be compensated.` },
            };
            const copy = stageCopy[nextStage];
            if (copy) await Promise.all([
              createReminder(request.requesterId, owner.id, request.id, item.id, `return_stage_${nextStage.toLowerCase()}_borrower`, copy.borrowerTitle ?? copy.title, copy.borrower),
              createReminder(owner.id, request.requesterId, request.id, item.id, `return_stage_${nextStage.toLowerCase()}_owner`, copy.ownerTitle ?? copy.title, ownerStageMessage(nextStage, item.name, copy.owner, holdState, request.trustDepositAmount)),
            ]);
          }
        }

        const requestZone = timezoneForRequest(request);
        const daysOverdue = daysOverdueAgainstDueDate(now, request.endDate, requestZone);
        const daysUntilReturn = daysOverdue > 0
          ? -daysOverdue
          : calendarDaysUntil(request.endDate, now, requestZone) ?? 0;

        if (
          request.requestType === "BORROW" &&
          isBorrowingRestricted(daysOverdue)
        ) {
          const [borrower] = await db
            .select({ displayName: users.displayName, username: users.username })
            .from(users)
            .where(eq(users.id, request.requesterId))
            .limit(1);
          const borrowerName = publicName(borrower) || "the borrower";
          const serious = isSeriousOverdue(daysOverdue);
          const reminderType = serious
            ? "return_reminder_serious_overdue"
            : "return_reminder_overdue_restricted";
          const borrowerTitle = serious
            ? `Serious overdue: ${daysOverdue}d - Return to Owner`
            : `${daysOverdue}d Overdue - Return to Owner`;
          const ownerTitle = serious
            ? `Serious overdue: ${daysOverdue}d - Get Your Item Back`
            : `${daysOverdue}d Overdue - Get Your Item Back`;

          if (serious) {
            const penalty = await applySeriousOverduePenalty(
              request.requesterId,
              owner.id,
              request.id,
              item.id,
              daysOverdue,
            );
            if (penalty.pointsAwarded !== 0) {
              const penaltyTitle = `Trust score −${Math.abs(penalty.pointsAwarded)}`;
              const penaltyMessage = `"${item.name}" is ${daysOverdue} days overdue. A serious overdue penalty was applied.`;
              await db.insert(notifications).values({
                userId: request.requesterId,
                type: "trust_score_changed",
                title: penaltyTitle,
                message: penaltyMessage,
                itemId: item.id,
                requestId: request.id,
                isRead: false,
              });
              sendPushToUser(request.requesterId, {
                title: penaltyTitle,
                body: penaltyMessage,
                data: { screen: "chat", chatUserId: owner.id, requestId: request.id, itemId: item.id },
              }, "requests").catch(() => {});
            }
          }

          await Promise.all([
            createReminder(
              request.requesterId,
              owner.id,
              request.id,
              item.id,
              reminderType,
              borrowerTitle,
              serious
                ? `"${item.name}" is seriously overdue. Return it to ${publicName(owner) ?? "the owner"} immediately.`
                : `"${item.name}" is ${daysOverdue} days overdue. Return it now before starting another borrow.`,
            ),
            createReminder(
              owner.id,
              request.requesterId,
              request.id,
              item.id,
              reminderType,
              ownerTitle,
              ownerEscalationMessage(
                serious
                  ? `"${item.name}" is seriously overdue with ${borrowerName}. Please coordinate an immediate return.`
                  : `"${item.name}" is ${daysOverdue} days overdue with ${borrowerName}. Please arrange its return.`,
                holdState,
              ),
            ),
          ]);
          continue;
        }

        // Keep the existing due-tomorrow, due-today, and ordinary overdue
        // reminders for the borrower. Owners receive the new two-party
        // escalation only after the 7-day threshold.
        if (userId !== undefined && request.requesterId !== userId) continue;

        if (daysUntilReturn === 1) {
          await createReminder(
            request.requesterId,
            owner.id,
            request.id,
            item.id,
            "return_reminder_tomorrow",
            "Return due tomorrow",
            `"${item.name}" is due back to ${publicName(owner) ?? "the owner"} tomorrow.`,
          );
        } else if (daysUntilReturn === 0) {
          await createReminder(
            request.requesterId,
            owner.id,
            request.id,
            item.id,
            "return_reminder_today",
            "Return due today",
            `"${item.name}" must be returned to ${publicName(owner) ?? "the owner"} today.`,
          );
        } else if (daysOverdue > 0) {
          await createReminder(
            request.requesterId,
            owner.id,
            request.id,
            item.id,
            "return_reminder_overdue",
            `Return overdue by ${daysOverdue}d`,
            `"${item.name}" is ${daysOverdue} day${daysOverdue > 1 ? "s" : ""} overdue. Return to ${publicName(owner) ?? "the owner"} now.`,
          );
        }
      }

      return { remindersCreated };
  }

  // At 7+ days overdue, BORROW reminders escalate to both parties; at 15+
  // they are treated as serious overdue and apply the one-time penalty.
  app.post("/api/notifications/check-return-reminders", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      res.json(await processReturnReminders(req.user.id));
    } catch (error) {
      console.error("Error checking return reminders:", error);
      res.status(500).json({ error: "Failed to check return reminders" });
    }
  });

    // Native clients check on launch, resume, and while active. This sweep only
    // sends reminders; overdue status must never capture or renew a deposit.
  // The in-process timers go through guardedJob (guarded-job.ts): each tick reads the job's kill switch
  // (job_switches, plain job name), fails closed, and records itself as timer:<job>. Return recovery and
  // overdue reminders have no dry-run, so a dry-run switch skips them.
  const runOverdueReminderSweep = guardedJob({
    name: "overdue-reminders",
    envMode: "live",
    supportsDryRun: false,
    run: async () => {
      await processReturnReminders();
    },
  });
  const runReturnRecoverySweep = guardedJob({
    name: "return-recovery",
    envMode: "live",
    supportsDryRun: false,
    run: async () => {
      const result = await recoverPendingApprovedReturns({
        stripeClient: stripe as any,
        onCompleted: runConfirmedReturnPostEffects,
        limit: 3,
      });
      // Approved non-return claims whose charge above the deposit failed or was unconfirmed are tried again here.
      const additional = await retryAdditionalCharges(stripe as any);
      if (additional.checked > 0) console.info("[non-return-recovery] retried additional charges", additional);
      if (result.checked > 0) {
        console.info("[return-recovery] sweep finished", {
          checked: result.checked,
          completed: result.completed,
          pending: result.pending,
        });
      }
      return `checked=${result.checked} completed=${result.completed} pending=${result.pending}`;
    },
  });
  // Sends the summary of report / blocked-deletion alerts that waited out the email limit (moderation-alerts.ts).
  const runAdminAlertSweep = guardedJob({
    name: "admin-alert-summary",
    envMode: "live",
    supportsDryRun: false,
    run: async () => `sent=${(await sweepAdminAlerts()).sent}`,
  });
  // Tells people who could not accept a request because the other person was short of ShareCoins that it can now be
  // accepted (sharecoin-funds.ts). It only sends notifications, so there is no dry run.
  const runFundsRecheckSweep = guardedJob({
    name: "sharecoin-funds-recheck",
    envMode: "live",
    supportsDryRun: false,
    run: async () => {
      // Also frees the coins of any ended request whose own ending did not release them (they are not counted as reserved
      // meanwhile, so this only tidies the record).
      const released = await releaseHoldsOfEndedRequests();
      return `notified=${await notifyUnblockedRequests()} releasedHolds=${released}`;
    },
  });
  // Tells every admin when a sweep that is switched live has not run for 24 hours (sweep-watchdog.ts). It reads only, so
  // there is no dry run; the kill switch (job_switches row "sweep-watchdog") can turn it off.
  const runSweepWatchdog = guardedJob({
    name: SWEEP_WATCHDOG_JOB,
    envMode: "live",
    supportsDryRun: false,
    run: async () => {
      const checks = await checkSweepHeartbeats({ env: process.env });
      return checks.map((c) => `${c.job}=${c.health}${c.alerted ? "(alerted)" : ""}`).join(" ");
    },
  });
  // Borrows and rentals whose claims were all decided are completed first, so the release below sees them (and any it could not pay at once).
  // The release itself is claimed per payout (conditional UPDATE, Stripe idempotency key), so the server's timer and the scheduled script
  // can both run it. Failures are thrown, not swallowed, so the job's run record shows them (the job alerts watch it).
  const earningsReleasePass = async () => {
    await completeRequestsWithResolvedClaims({ stripe: stripe as any });
    return releaseStrandedRentalPayouts({ stripe: stripe as any });
  };
  // Declines the extension requests nobody answered (rental-extensions.ts); each is claimed by a conditional UPDATE inside a transaction, so the
  // server's timer and the scheduled script cannot both decline it or both tell the two people. Throws when one could not be declined.
  const extensionExpiryPass = async () => {
    const { declined, failed, deliveries } = await autoDeclineExpiredExtensions(currentTime());
    await deliverExtension(deliveries);
    if (failed > 0) throw new Error(`${failed} extension request(s) could not be declined`);
    return { declined };
  };
  // The Return PIN's 48-hour timer. confirmApprovedReturn does the refund under one lock per request with one Stripe key per refund, refuses a
  // request with a claim open, and is safe to run again, so a refund that failed stays open and the next run (or return recovery) finishes it.
  // No rating is written. Whatever RETURN_PIN says now, a return already waiting is finished: nothing here reads that switch.
  const returnPinReleaseOne = async (requestId: number): Promise<ReleaseOutcome> => {
    const result = await confirmApprovedReturn({ requestId, unrated: true, stripeClient: (options.stripe ?? stripe) as any, onCompleted: runConfirmedReturnPostEffects });
    if (result.status === "completed") return result.alreadyCompleted ? "busy" : "released";
    if (result.status === "not_found") return "busy";
    if (result.status === "pending") return result.busy ? "busy" : "failed";
    return /fence|snapshot/i.test(result.error) ? "failed" : /claim|dispute/i.test(result.error) ? "claim_open" : "busy";
  };
  const returnPinReleasePass = async (mode: "dry-run" | "live", log: (line: string) => void, scope?: { onlyRequestIds?: number[] }) => {
    const result = await runReturnPinRelease({ now: currentTime(), release: returnPinReleaseOne, dryRun: mode !== "live", log, ...(scope?.onlyRequestIds ? { onlyRequestIds: scope.onlyRequestIds } : {}) });
    if (result.failed > 0) throw new Error(`${result.failed} Return PIN refund(s) failed and stay open to retry`);
    return result;
  };
  options.onScheduledJobs?.({
    runReturnRecovery: async () => {
      const { checked, completed, pending } = await recoverPendingApprovedReturns({
        stripeClient: stripe as any,
        onCompleted: runConfirmedReturnPostEffects,
        limit: 3,
      });
      await retryAdditionalCharges(stripe as any);
      return { checked, completed, pending };
    },
    runOverdueReminders: () => processReturnReminders(),
    runHandoffSweep: (mode, log, scope) =>
      runHandoffDeadlineSweep(mode, log, { requestTypes: HANDOFF_SWEEP_REQUEST_TYPES, ...(scope?.onlyRequestIds ? { onlyRequestIds: scope.onlyRequestIds } : {}) }),
    runExpirySweep: (sweepOptions) => runRequestExpirySweep(requestExpiryDeps, sweepOptions),
    runAccountDeletionSweep: (mode) => finalizeDueDeletions({ ...deletionDeps(), dryRun: mode !== "live" }),
    runEarningsRelease: () => earningsReleasePass(),
    runDepositPaymentReminders: () => sendDepositPaymentReminders(currentTime()),
    runClaimResponseReminders: () => sendClaimResponseReminders(currentTime()),
    runDepositOpenNotifications: () => sendDepositOpenNotifications(currentTime()),
    runExtensionExpiry: () => extensionExpiryPass(),
    runReturnPinRelease: (mode, log, scope) => returnPinReleasePass(mode, log, scope),
  });
  if (
    options.startBackgroundJobs !== false &&
    !e2eTestModeEnabled() &&
    // Only in a deployment or with BACKGROUND_JOBS=on: these act on the database DATABASE_URL names.
    shouldRunBackgroundJobs(process.env)
  ) {
    backgroundJobs.setTimeout(() => {
      void runOverdueReminderSweep();
      backgroundJobs.setInterval(() => void runOverdueReminderSweep(), 6 * 60 * 60 * 1000);
      void runReturnRecoverySweep();
      backgroundJobs.setInterval(() => void runReturnRecoverySweep(), 60 * 1000);
      backgroundJobs.setInterval(() => void runAdminAlertSweep(), 60 * 1000);
      backgroundJobs.setInterval(() => void runFundsRecheckSweep(), 60 * 1000);
      // Borrow and rent saved while the AI could not be reached: value them now that it may be back, then the owner confirms.
      backgroundJobs.setInterval(() => void runPendingValuationSweep().catch((error) => console.error("[valuation] pending sweep failed", error)), 5 * 60 * 1000);
      void runSweepWatchdog();
      backgroundJobs.setInterval(() => void runSweepWatchdog(), SWEEP_WATCHDOG_EVERY_MS);

      // Optional request-expiry sweep, OFF unless EXPIRY_SWEEP_TIMER=on (see request-expiry-timer.ts):
      // expiry is always a dry run; the expiry reminders follow SCHEDULED_JOBS_EXPIRY_REMINDERS (off by default).
      startRequestExpirySweepTimer({
        env: process.env,
        sweep: (options) => runRequestExpirySweep(requestExpiryDeps, options),
        now: currentTime,
        readSwitch: (envMode) => resolveJobSwitch(REQUEST_EXPIRY_JOB, envMode),
        recordRun: timerRunRecorder(),
      });

      // The 48h deposit timeout. HANDOFF_DEADLINE_SWEEP_MODE is the default
      // when no job_switches row exists: "dry-run" (default: logs what it would change), "live", or "off".
      // The timer is always scheduled so a row can turn it on; each tick reads the switch.
      const handoffSweepMode = resolveHandoffSweepMode(process.env.HANDOFF_DEADLINE_SWEEP_MODE);
      if (handoffSweepMode !== "off") console.log(`[handoff-deadlines] server sweep mode: ${handoffSweepMode}`);
      const runHandoffSweep = guardedJob({
        name: HANDOFF_DEADLINES_JOB,
        envMode: handoffSweepMode,
        supportsDryRun: true,
        run: async (mode) => {
          const result = await runHandoffDeadlineSweep(mode, undefined, {
            requestTypes: HANDOFF_SWEEP_REQUEST_TYPES,
          });
          // Rentals whose handoff happened but whose earnings are still held (missed by an earlier build, or by a
          // crash between the handoff and the release) are released on the same switch: dry-run only logs them.
          const recovery = await releaseStrandedRentalPayouts({ dryRun: mode !== "live" });
          return `mode=${mode} candidates=${result.candidates.length} depositCancelled=${result.depositExpiredCount} strandedPayouts=${recovery.found} released=${recovery.released}`;
        },
      });
      void runHandoffSweep();
      backgroundJobs.setInterval(() => void runHandoffSweep(), HANDOFF_SWEEP_INTERVAL_MS);

      // Rental earnings are released to the owner at handoff or EARNINGS_HOLD_DAYS after the renter's charge, whichever is later.
      // This job credits the ones whose hold has passed. It is not behind the handoff sweep's switch (which defaults to dry-run):
      // without it, held earnings would never reach the owner.
      // Extension requests nobody answered by the return deadline they were asked before are declined (and nobody is charged).
      const runExtensionExpiry = guardedJob({
        name: "extension-expiry",
        envMode: "live",
        supportsDryRun: false,
        run: async () => {
          const { declined } = await extensionExpiryPass();
          if (declined > 0) console.log(`[extension-expiry] declined=${declined}`);
          return `declined=${declined}`;
        },
      });
      void runExtensionExpiry();
      backgroundJobs.setInterval(() => void runExtensionExpiry(), EXTENSION_EXPIRY_INTERVAL_MS);

      // Borrows and rentals whose claims were all decided are completed first, so the release below sees them (and any it could not pay at once).
      const runEarningsRelease = guardedJob({
        name: "earnings-release",
        envMode: "live",
        supportsDryRun: false,
        run: async () => {
          const result = await earningsReleasePass();
          if (result.found > 0) console.log(`[earnings-release] found=${result.found} released=${result.released}`);
          return `found=${result.found} released=${result.released}`;
        },
      });
      void runEarningsRelease();
      backgroundJobs.setInterval(() => void runEarningsRelease(), EARNINGS_RELEASE_INTERVAL_MS);

      // Return auto-confirm: an owner who has not confirmed a return 48 hours after the borrower marked it returned has it confirmed
      // for them as "same condition" (deposit released). OFF unless RETURN_AUTO_CONFIRM_MODE is dry-run or live, or a job_switches row
      // named return-auto-confirm says so; a dry run only logs. See return-auto-confirm.ts.
      const returnAutoConfirmMode = resolveReturnAutoConfirmEnvMode(process.env.RETURN_AUTO_CONFIRM_MODE);
      if (returnAutoConfirmMode !== "off") console.log(`[return-auto-confirm] server sweep mode: ${returnAutoConfirmMode}`);
      const runReturnAutoConfirm = guardedJob({
        name: RETURN_AUTO_CONFIRM_JOB,
        envMode: returnAutoConfirmMode,
        supportsDryRun: true,
        run: async (mode) => {
          const result = await runReturnAutoConfirmSweep({
            confirm: (requestId, note) => confirmApprovedReturn({
              requestId, conditionRating: 5, conditionNotes: note, sameCondition: true,
              stripeClient: stripe as any, onCompleted: runConfirmedReturnPostEffects,
            }),
          }, mode, currentTime());
          return `mode=${mode} checked=${result.checked} reminded=${result.reminded} autoConfirmed=${result.autoConfirmed} announced=${result.announced} failed=${result.failed} wouldRemind=${result.wouldRemind} wouldConfirm=${result.wouldConfirm}`;
        },
      });
      void runReturnAutoConfirm();
      backgroundJobs.setInterval(() => void runReturnAutoConfirm(), RETURN_AUTO_CONFIRM_EVERY_MS);

      // Reminds a borrower once when 24 hours are left to respond to a claim. No dry run: a dry-run switch skips it.
      const runClaimResponseReminders = guardedJob({
        name: "claim-response-reminders",
        envMode: "live",
        supportsDryRun: false,
        run: async () => {
          const reminded = await sendClaimResponseReminders(currentTime());
          return `reminded=${reminded}`;
        },
      });
      void runClaimResponseReminders();
      backgroundJobs.setInterval(() => void runClaimResponseReminders(), CLAIM_RESPONSE_REMINDER_EVERY_MS);

      // Tells a borrower "You can now pay the deposit" when the Pay deposit button opens for a borrow with a deposit hold. No dry run.
      const runDepositOpenNotifications = guardedJob({
        name: "deposit-open-notifications",
        envMode: "live",
        supportsDryRun: false,
        run: async () => {
          const sent = await sendDepositOpenNotifications(currentTime());
          return `notified=${sent}`;
        },
      });
      void runDepositOpenNotifications();
      backgroundJobs.setInterval(() => void runDepositOpenNotifications(), DEPOSIT_OPEN_EVERY_MS);

      // Reminds a borrower or renter to pay the deposit 24 hours and 6 hours before an unpaid accepted request is cancelled (48 hours after acceptance).
      const runDepositPaymentReminders = guardedJob({
        name: "deposit-payment-reminders",
        envMode: "live",
        supportsDryRun: false,
        run: async () => {
          const sent = await sendDepositPaymentReminders(currentTime());
          return `reminded=${sent}`;
        },
      });
      void runDepositPaymentReminders();
      backgroundJobs.setInterval(() => void runDepositPaymentReminders(), DEPOSIT_PAYMENT_REMINDER_EVERY_MS);

      // Backstop for "Notify me when available": anyone still subscribed to an item that is back on the shelf and not held by a
      // request is told now, so a path that frees an item without calling the notifier still delivers (availability-subscribers.ts).
      const runMissedAvailabilityNotices = guardedJob({
        name: "availability-notices",
        envMode: "live",
        supportsDryRun: false,
        run: async () => `told=${await sendMissedAvailabilityNotices(currentTime())}`,
      });
      void runMissedAvailabilityNotices();
      backgroundJobs.setInterval(() => void runMissedAvailabilityNotices(), 60_000);

      // Daily: members whose saved card expires within 30 days are told, and members whose card has expired lose the Verified badge and are
      // told (card-expiry-service.ts). The card is refreshed from Stripe first. A dry-run switch only counts; "off" skips the tick.
      const runCardExpirySweep = guardedJob({
        name: CARD_EXPIRY_JOB,
        envMode: "live",
        supportsDryRun: true,
        run: async (mode) => {
          const r = await sweepCardExpiry({ dryRun: mode !== "live", getStripe: async () => (await getStripe()) as any });
          return `mode=${mode} expired=${r.expiredFound} expiring=${r.expiringFound} refreshed=${r.refreshed} cleared=${r.cleared} badgesCleared=${r.badgesCleared} expiredNotices=${r.expiredNotices} warnings=${r.warnings} failed=${r.failed}`;
        },
      });
      backgroundJobs.setTimeout(() => void runCardExpirySweep(), 6 * 60 * 1000);
      backgroundJobs.setInterval(() => void runCardExpirySweep(), CARD_EXPIRY_EVERY_MS);

      // Deletes accounts whose 14-day grace period is over. ACCOUNT_DELETION_FINALIZE_MODE is the default when no
      // job_switches row exists, and it is off unless set: a dry run only counts what it would delete.
      const accountDeletionMode = resolveAccountDeletionEnvMode(process.env.ACCOUNT_DELETION_FINALIZE_MODE);
      if (accountDeletionMode !== "off") console.log(`[account-deletion] finalize job mode: ${accountDeletionMode}`);
      const runAccountDeletionSweep = guardedJob({
        name: ACCOUNT_DELETION_JOB,
        envMode: accountDeletionMode,
        supportsDryRun: true,
        run: async (mode) => {
          const result = await finalizeDueDeletions({ ...deletionDeps(), dryRun: mode !== "live" });
          return `mode=${mode} due=${result.due} deleted=${result.deleted} wouldDelete=${result.wouldDelete} blocked=${result.blocked} busy=${result.busy} failed=${result.failed} connectRetried=${result.connectTried} connectResolved=${result.connectResolved}`;
        },
      });
      void runAccountDeletionSweep();
      backgroundJobs.setInterval(() => void runAccountDeletionSweep(), 60 * 60 * 1000);

      // Daily: public photos older than 24 hours that nothing in the database mentions (a failed save, a cancelled warning, photos an
      // owner removed). ORPHAN_PHOTO_CLEANUP_MODE is the default when no job_switches row exists, and it is a dry run unless set to live.
      const orphanPhotoMode = resolveOrphanPhotoCleanupEnvMode(process.env.ORPHAN_PHOTO_CLEANUP_MODE);
      if (orphanPhotoMode !== "off") console.log(`[orphan-photos] cleanup mode: ${orphanPhotoMode}`);
      const runOrphanPhotoCleanup = guardedJob({
        name: ORPHAN_PHOTO_CLEANUP_JOB,
        envMode: orphanPhotoMode,
        supportsDryRun: true,
        run: async (mode) => {
          const result = await cleanupOrphanPhotos({ dryRun: mode !== "live" });
          return `mode=${mode} listed=${result.listed} old=${result.old} orphans=${result.orphans} deleted=${result.deleted} failed=${result.failed} deferred=${result.deferred}`;
        },
      });
      backgroundJobs.setTimeout(() => void runOrphanPhotoCleanup(), 5 * 60 * 1000);
      backgroundJobs.setInterval(() => void runOrphanPhotoCleanup(), 24 * 60 * 60 * 1000);
    }, 30 * 1000);
  }

  // Connect accounts Stripe would not delete when their owner's account was deleted; the finalize job retries them.
  app.get("/api/admin/connect-cleanup-failures", requireAdmin, async (_req, res) => {
    try {
      const rows = await db
        .select()
        .from(connectCleanupFailures)
        .where(isNull(connectCleanupFailures.resolvedAt))
        .orderBy(connectCleanupFailures.createdAt);
      res.json(rows);
    } catch (err) {
      console.error("Admin connect cleanup failures error:", err);
      res.status(500).json({ message: "Failed to load Stripe cleanup failures" });
    }
  });

  // Get statistics for public display
  app.get("/api/stats", async (req, res) => {
    try {
      // Get total count of shared items
      const [itemsCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(items)
        .where(publiclyVisibleItem());

      // Get total users count
      const [usersCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(users);

      // Get total successful transactions (accepted requests)
      const [transactionsCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .where(eq(itemRequests.status, "ACCEPTED"));

      res.json({
        itemsShared: itemsCount.count,
        totalUsers: usersCount.count,
        successfulTransactions: transactionsCount.count,
      });
    } catch (error) {
      console.error("Error fetching stats:", error);
      res.status(500).send("Error fetching platform statistics");
    }
  });

    // Get user stats for achievements page
  app.get("/api/user-stats", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const userId = req.user.id;

      const completedStatuses = or(eq(itemRequests.status, "COMPLETED"), eq(itemRequests.status, "COMPLETED_EARLY"));

      // Count items borrowed (as requester with BORROW type and COMPLETED status)
      const [borrowedCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .where(and(
          eq(itemRequests.requesterId, userId),
          eq(itemRequests.requestType, "BORROW"),
          completedStatuses
        ));

      // Count items lent (as owner with COMPLETED status)
      const [lentCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(and(
          eq(items.ownerId, userId),
          completedStatuses
        ));

      // Count swaps completed
      const [swapCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .where(and(
          or(
            eq(itemRequests.requesterId, userId),
            sql`${itemRequests.itemId} IN (SELECT id FROM items WHERE owner_id = ${userId})`
          ),
          eq(itemRequests.requestType, "SWAP"),
          completedStatuses
        ));

      // Count gifts given (as owner with GIFT type)
      const [giftCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(and(
          eq(items.ownerId, userId),
          eq(itemRequests.requestType, "GIFT"),
          completedStatuses
        ));

      // Count successful handoffs (only COMPLETED transactions)
      const [handoffCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .where(and(
          or(
            eq(itemRequests.requesterId, userId),
            sql`${itemRequests.itemId} IN (SELECT id FROM items WHERE owner_id = ${userId})`
          ),
          completedStatuses
        ));

      // Fast Responder: 5+ completed requests (as owner) resolved within 48 hours
      const [fastResponderCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(and(
          eq(items.ownerId, userId),
          or(eq(itemRequests.status, "COMPLETED"), eq(itemRequests.status, "COMPLETED_EARLY")),
          sql`item_requests.accepted_at < item_requests.created_at + interval '48 hours'`
        ));

      // Five-Star Neighbour: 5+ reviews received with avg rating >= 4.8
      const [ratingRow] = await db
        .select({
          cnt: sql<number>`count(*)`,
          avg: sql<number>`avg(${userReviews.rating})`
        })
        .from(userReviews)
        .where(eq(userReviews.reviewedUserId, userId));

      // Count successful referrals (friend completed first transaction)
      const [referralCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(referrals)
        .where(and(eq(referrals.referrerId, userId), inArray(referrals.rewardOutcome, COUNTED_OUTCOMES)));

      // Count urgent requests helped (responded to high urgency wishlists within 24 hours)
      // For now, count if user has lent to requests that came from wishlists
      const [urgentCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .innerJoin(wishlists, sql`${wishlists.itemName} ILIKE '%' || ${items.name} || '%'`)
        .where(and(
          eq(items.ownerId, userId),
          or(eq(itemRequests.status, "COMPLETED"), eq(itemRequests.status, "COMPLETED_EARLY")),
          eq(wishlists.urgency, "urgent")
        ));

      // Count reviews left by this user for others
      const [reviewsLeftCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(userReviews)
        .where(eq(userReviews.reviewerId, userId));

      // Count reviews received by this user
      const [reviewsReceivedCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(userReviews)
        .where(and(eq(userReviews.reviewedUserId, userId), isNull(userReviews.hiddenAt)));

      // Count items listed by user
      const [itemsListedCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(items)
        .where(eq(items.ownerId, userId));

      // Count completed transactions in past 7 days
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const [weeklyActivityCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .where(and(
          or(
            eq(itemRequests.requesterId, userId),
            sql`${itemRequests.itemId} IN (SELECT id FROM items WHERE owner_id = ${userId})`
          ),
          or(eq(itemRequests.status, "COMPLETED"), eq(itemRequests.status, "COMPLETED_EARLY")),
          sql`item_requests.created_at >= ${sevenDaysAgo}`,
        ));

      // Count courier deliveries (any side)
      const [courierCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .where(and(
          or(
            eq(itemRequests.requesterId, userId),
            sql`${itemRequests.itemId} IN (SELECT id FROM items WHERE owner_id = ${userId})`
          ),
          or(eq(itemRequests.status, "COMPLETED"), eq(itemRequests.status, "COMPLETED_EARLY")),
          eq(itemRequests.deliveryMethod, "courier"),
        ));

      // Photo Pro: any item owned by user with 5+ photos
      const [photoProRow] = await db
        .select({ cnt: sql<number>`count(*)` })
        .from(items)
        .where(and(eq(items.ownerId, userId), sql`array_length(items.photos, 1) >= 5`));

      // Good Neighbour: same item lent to 3+ distinct borrowers
      const gnResult = await db.execute(sql`
        SELECT COUNT(*) AS cnt FROM (
          SELECT item_requests.item_id FROM item_requests
          INNER JOIN items ON items.id = item_requests.item_id
          WHERE items.owner_id = ${userId}
          AND item_requests.status IN ('COMPLETED','COMPLETED_EARLY')
          GROUP BY item_requests.item_id
          HAVING COUNT(DISTINCT item_requests.requester_id) >= 3
        ) AS subq
      `);
      const goodNeighbourCount = Number((gnResult.rows?.[0] as any)?.cnt || 0);

      // Welcome Wagon: completed txn with a user who joined within 30 days before the transaction
      const wwResult = await db.execute(sql`
        SELECT COUNT(*) AS cnt FROM item_requests ir
        INNER JOIN items i ON i.id = ir.item_id
        WHERE ir.status IN ('COMPLETED','COMPLETED_EARLY')
        AND (
          (i.owner_id = ${userId} AND EXISTS (
            SELECT 1 FROM users u WHERE u.id = ir.requester_id
            AND ir.created_at >= u.created_at
            AND ir.created_at - u.created_at < INTERVAL '30 days'
          ))
          OR
          (ir.requester_id = ${userId} AND EXISTS (
            SELECT 1 FROM users u WHERE u.id = i.owner_id
            AND ir.created_at >= u.created_at
            AND ir.created_at - u.created_at < INTERVAL '30 days'
          ))
        )
      `);
      const welcomeWagonCount = Number((wwResult.rows?.[0] as any)?.cnt || 0);

      // Wishlist item count
      const [wishlistRow] = await db
        .select({ cnt: sql<number>`count(*)` })
        .from(wishlists)
        .where(eq(wishlists.userId, userId));

      // Total ShareCoins ever earned (sum of positive transactions — unaffected by spending)
      const [earnedCoinsRow] = await db
        .select({ total: sql<number>`coalesce(sum(amount), 0)` })
        .from(shareCoinsTransactions)
        .where(and(eq(shareCoinsTransactions.userId, userId), sql`amount > 0`));

      res.json({
        totalBorrowed: Number(borrowedCount?.count || 0),
        totalLent: Number(lentCount?.count || 0),
        totalSwaps: Number(swapCount?.count || 0),
        totalGifts: Number(giftCount?.count || 0),
        successfulHandoffs: Number(handoffCount?.count || 0),
        referrals: Number(referralCount?.count || 0),
        helpedUrgent: Math.min(Number(urgentCount?.count || 0), 1),
        reviewsLeft: Number(reviewsLeftCount?.count || 0),
        reviewsReceived: Number(reviewsReceivedCount?.count || 0),
        itemsListed: Number(itemsListedCount?.count || 0),
        weeklyActivity: Number(weeklyActivityCount?.count || 0),
        fastResponder: Number(fastResponderCount?.count || 0) >= 5,
        fiveStarNeighbour: Number(ratingRow?.cnt || 0) >= 5 && Number(ratingRow?.avg || 0) >= 4.8,
        earlyMember: !!(req.user.createdAt && new Date(req.user.createdAt) < new Date('2026-09-01')),
        courierDeliveries: Number(courierCount?.count || 0),
        totalShareCoinsEarned: Number(earnedCoinsRow?.total || 0),
        wishlistCount: Number(wishlistRow?.cnt || 0),
        goodNeighbour: goodNeighbourCount >= 1,
        photoPro: Number(photoProRow?.cnt || 0) >= 1,
        welcomeWagon: welcomeWagonCount >= 1,
      });
    } catch (error) {
      console.error("Error fetching user stats:", error);
      res.status(500).json({ error: "Failed to fetch user stats" });
    }
  });

  // Activity & Insights dashboard: withdrawn from the product (it was never gated server-side; the web client only
  // showed it to Pro). The handler stays for a possible free relaunch; flip the flag to serve it again.
  const ACTIVITY_DASHBOARD_ENABLED = false;
  if (ACTIVITY_DASHBOARD_ENABLED) app.get("/api/analytics/dashboard", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const userId = req.user.id;
    const completedStatuses = or(eq(itemRequests.status, "COMPLETED"), eq(itemRequests.status, "COMPLETED_EARLY"));

    try {
      const now = new Date();
      // Build last 6 calendar months
      const months: { year: number; month: number }[] = [];
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        months.push({ year: d.getFullYear(), month: d.getMonth() + 1 });
      }
      const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1);
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

      // Monthly completed transactions (as requester OR as owner)
      const activityRows = await db
        .select({
          year: sql<number>`EXTRACT(YEAR FROM ${itemRequests.createdAt})::int`,
          month: sql<number>`EXTRACT(MONTH FROM ${itemRequests.createdAt})::int`,
          count: sql<number>`count(*)`,
        })
        .from(itemRequests)
        .leftJoin(items, eq(items.id, itemRequests.itemId))
        .where(and(
          or(eq(itemRequests.requesterId, userId), eq(items.ownerId, userId)),
          completedStatuses,
          sql`${itemRequests.createdAt} >= ${sixMonthsAgo}`
        ))
        .groupBy(
          sql`EXTRACT(YEAR FROM ${itemRequests.createdAt})`,
          sql`EXTRACT(MONTH FROM ${itemRequests.createdAt})`
        );

      // ShareCoin flow by month
      const coinRows = await db
        .select({
          year: sql<number>`EXTRACT(YEAR FROM ${shareCoinsTransactions.createdAt})::int`,
          month: sql<number>`EXTRACT(MONTH FROM ${shareCoinsTransactions.createdAt})::int`,
          type: shareCoinsTransactions.transactionType,
          total: sql<number>`SUM(ABS(${shareCoinsTransactions.amount}::numeric))`,
        })
        .from(shareCoinsTransactions)
        .where(and(
          eq(shareCoinsTransactions.userId, userId),
          sql`${shareCoinsTransactions.createdAt} >= ${sixMonthsAgo}`
        ))
        .groupBy(
          sql`EXTRACT(YEAR FROM ${shareCoinsTransactions.createdAt})`,
          sql`EXTRACT(MONTH FROM ${shareCoinsTransactions.createdAt})`,
          shareCoinsTransactions.transactionType
        );

      // Rental earnings all time
      const [rentalAll] = await db
        .select({ total: sql<string>`COALESCE(SUM(${itemRequests.rentalAmount}::numeric), 0)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(and(eq(items.ownerId, userId), eq(itemRequests.requestType, "RENT"), completedStatuses));

      // Rental earnings this month
      const [rentalMonth] = await db
        .select({ total: sql<string>`COALESCE(SUM(${itemRequests.rentalAmount}::numeric), 0)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(and(
          eq(items.ownerId, userId),
          eq(itemRequests.requestType, "RENT"),
          completedStatuses,
          sql`${itemRequests.createdAt} >= ${startOfMonth}`
        ));

      // Top 3 most requested items owned by user
      const topItems = await db
        .select({
          name: items.name,
          requests: sql<number>`count(*)`,
        })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(items.ownerId, userId))
        .groupBy(items.name)
        .orderBy(desc(sql`count(*)`))
        .limit(3);

      // Lifetime counts
      const [lifetimeBorrows] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .where(and(eq(itemRequests.requesterId, userId), eq(itemRequests.requestType, "BORROW"), completedStatuses));

      const [lifetimeLends] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(and(eq(items.ownerId, userId), completedStatuses));

      const [lifetimeRentals] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(and(eq(items.ownerId, userId), eq(itemRequests.requestType, "RENT"), completedStatuses));

      // Build month labels
      const monthLabels = months.map(({ year, month }) =>
        new Date(year, month - 1).toLocaleString("en-US", { month: "short" })
      );

      const activityByMonth = months.map(({ year, month }) =>
        Number(activityRows.find(r => r.year === year && r.month === month)?.count || 0)
      );

      const coinsEarnedByMonth = months.map(({ year, month }) =>
        Number(coinRows.find(r => r.year === year && r.month === month && r.type === "EARNED")?.total || 0)
      );
      const coinsSpentByMonth = months.map(({ year, month }) =>
        Number(coinRows.find(r => r.year === year && r.month === month && r.type === "SPENT")?.total || 0)
      );

      res.json({
        monthLabels,
        activityByMonth,
        coinsEarnedByMonth,
        coinsSpentByMonth,
        rentalEarningsAllTime: parseFloat(rentalAll?.total || "0"),
        rentalEarningsThisMonth: parseFloat(rentalMonth?.total || "0"),
        lifetimeBorrows: Number(lifetimeBorrows?.count || 0),
        lifetimeLends: Number(lifetimeLends?.count || 0),
        lifetimeRentals: Number(lifetimeRentals?.count || 0),
        topItems: topItems.map(r => ({ name: r.name, requests: Number(r.requests) })),
      });
    } catch (error) {
      console.error("Analytics dashboard error:", error);
      res.status(500).json({ error: "Failed to fetch analytics" });
    }
  });

  // Get user profile
  app.get("/api/user-profile", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const [user] = await db
        .select({
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          displayNameChangedAt: users.displayNameChangedAt,
          fullName: users.fullName,
          bio: users.bio,
          location: users.location,
          phone: users.phone,
          profilePhoto: users.profilePhoto,
          isVerified: users.isVerified,
          shareCoins: users.shareCoins,
          trustScore: users.trustScore,
          reputationLevel: users.reputationLevel,
          isPremium: users.isPremium,
          createdAt: users.createdAt,
          phoneVerified: users.phoneVerified,
          googleId: users.googleId,
          authProvider: users.authProvider,
          emailVerified: users.emailVerified,
          stripePaymentMethodId: users.stripePaymentMethodId,
          paymentMethodExpMonth: users.paymentMethodExpMonth,
          paymentMethodExpYear: users.paymentMethodExpYear,
          paymentMethodLast4: users.paymentMethodLast4,
          paymentMethodBrand: users.paymentMethodBrand,
          lastActiveAt: users.lastActiveAt,
        })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      // Check ID verification status from verifications table
      const [idVerification] = await db
        .select({ status: verifications.status })
        .from(verifications)
        .where(and(
          eq(verifications.userId, req.user.id),
          eq(verifications.status, "approved")
        ))
        .limit(1);

      const idVerified = !!idVerification;
      const paymentVerified = cardIsUsable({ stripePaymentMethodId: user.stripePaymentMethodId, expMonth: user.paymentMethodExpMonth, expYear: user.paymentMethodExpYear });
      const isVerified = idVerified && paymentVerified;
      const verification = computeVerification({
        emailVerified: user.emailVerified,
        phoneVerified: user.phoneVerified,
        idApproved: idVerified,
        cardOnFile: paymentVerified,
      });

      const uid = req.user.id;
      const [
        completedSharesResult,
        completedBorrows,
        uniqueSenders,
        uniqueRecipients,
        issuesResult,
        activeStatus,
        responseTime,
        reviewStats,
      ] = await Promise.all([
        db.select({ count: sql<number>`count(*)` })
          .from(itemRequests).innerJoin(items, eq(itemRequests.itemId, items.id))
          .where(and(
            or(eq(itemRequests.requesterId, uid), sql`${items.ownerId} = ${uid}`),
            or(eq(itemRequests.status, 'COMPLETED'), eq(itemRequests.status, 'COMPLETED_EARLY'))
          )),
        db.select({ returnConfirmedAt: itemRequests.returnConfirmedAt, endDate: itemRequests.endDate })
          .from(itemRequests)
          .where(and(
            eq(itemRequests.requesterId, uid),
            or(eq(itemRequests.status, 'COMPLETED'), eq(itemRequests.status, 'COMPLETED_EARLY')),
            isNotNull(itemRequests.endDate),
            isNotNull(itemRequests.returnConfirmedAt),
          )),
        db.selectDistinct({ senderId: messages.senderId }).from(messages).where(eq(messages.receiverId, uid)),
        db.selectDistinct({ receiverId: messages.receiverId }).from(messages).where(eq(messages.senderId, uid)),
        db.select({ count: sql<number>`count(*)` })
          .from(rentalReturns)
          .where(and(
            or(eq(rentalReturns.renterId, uid), eq(rentalReturns.ownerId, uid)),
            or(eq(rentalReturns.status, 'DAMAGED'), eq(rentalReturns.status, 'LOST'))
          )),
        Promise.resolve(computeActiveStatus(user.lastActiveAt ?? null)),
        computeResponseTime(uid),
        db.select({ avg: sql<number>`avg(${userReviews.rating})`, cnt: sql<number>`count(*)` })
          .from(userReviews)
          .where(and(eq(userReviews.reviewedUserId, uid), isNull(userReviews.hiddenAt))),
      ]);

      const completedShares = Number(completedSharesResult[0]?.count ?? 0);
      let onTimeReturnRate: number | null = null;
      if (completedBorrows.length > 0) {
        const onTime = completedBorrows.filter(r => r.returnConfirmedAt! <= r.endDate!).length;
        onTimeReturnRate = Math.round((onTime / completedBorrows.length) * 100);
      }
      const senderSet = new Set(uniqueSenders.map(s => s.senderId));
      const recipientSet = new Set(uniqueRecipients.map(r => r.receiverId));
      const repliedCount = [...senderSet].filter(id => recipientSet.has(id)).length;
      const replyRate = senderSet.size > 0 ? Math.round((repliedCount / senderSet.size) * 100) : null;
      const issuesCount = Number(issuesResult[0]?.count ?? 0);

      const reviewCount = Number(reviewStats[0]?.cnt ?? 0);
      const averageRating = reviewCount > 0 && reviewStats[0]?.avg != null
        ? Math.round(Number(reviewStats[0].avg) * 10) / 10
        : null;

      res.json({
        ...user,
        isVerified,
        emailVerified: verification.emailVerified,
        paymentVerified,
        idVerified,
        canSwap: verification.canSwap,
        canClaimGift: verification.canClaimGift,
        canList: verification.canList,
        canBorrow: verification.canBorrow,
        canRent: verification.canRent,
        missing: verification.missing,
        completedShares,
        onTimeReturnRate,
        replyRate,
        issuesCount,
        activeStatus,
        responseTime,
        averageRating,
        reviewCount,
      });
    } catch (error) {
      console.error("Error fetching user profile:", error);
      res.status(500).json({ error: "Failed to fetch user profile" });
    }
  });

  // Update user profile
  app.patch("/api/user-profile", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const { fullName, bio, location, phone, displayName } = req.body;

    // The display name is shown to other users, so it cannot be an email address.
    if (isEmailShaped(displayName)) {
      return res.status(400).json({ error: "Display name can't be an email address." });
    }
    if (rejectDisallowedText(res, { fullName, bio, displayName, location })) return;

    // Enforce 30-day cooldown on display name changes
    if (displayName !== undefined) {
      const [currentUser] = await db
        .select({ displayName: users.displayName, displayNameChangedAt: users.displayNameChangedAt })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (currentUser?.displayNameChangedAt) {
        const daysSinceChange = (Date.now() - new Date(currentUser.displayNameChangedAt).getTime()) / (1000 * 60 * 60 * 24);
        if (daysSinceChange < 30) {
          const nextAllowed = new Date(new Date(currentUser.displayNameChangedAt).getTime() + 30 * 24 * 60 * 60 * 1000);
          return res.status(429).json({
            error: "Display name can only be changed once every 30 days.",
            nextAllowedAt: nextAllowed.toISOString(),
          });
        }
      }
    }

    // Build update object with only provided fields
    const updateData: Partial<{ fullName: string; bio: string; location: string; phone: string; displayName: string; displayNameChangedAt: Date }> = {};
    if (fullName !== undefined) updateData.fullName = fullName;
    if (bio !== undefined) updateData.bio = bio;
    if (location !== undefined) updateData.location = location;
    if (phone !== undefined) updateData.phone = phone;
    if (displayName !== undefined) {
      updateData.displayName = displayName;
      updateData.displayNameChangedAt = new Date();
    }

    // If no fields to update, just return current profile
    if (Object.keys(updateData).length === 0) {
      const [user] = await db
        .select({
          id: users.id,
          username: users.username,
          handle: users.handle,
          displayName: users.displayName,
          fullName: users.fullName,
          bio: users.bio,
          location: users.location,
          phone: users.phone,
          profilePhoto: users.profilePhoto,
          isVerified: users.isVerified,
          shareCoins: users.shareCoins,
          trustScore: users.trustScore,
          reputationLevel: users.reputationLevel,
          isPremium: users.isPremium,
          defaultPostalCode: users.defaultPostalCode,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);
      return res.json(user);
    }

    try {
      const [updatedUser] = await db
        .update(users)
        .set(updateData)
        .where(eq(users.id, req.user.id))
        .returning({
          id: users.id,
          username: users.username,
          handle: users.handle,
          displayName: users.displayName,
          displayNameChangedAt: users.displayNameChangedAt,
          fullName: users.fullName,
          bio: users.bio,
          location: users.location,
          phone: users.phone,
          profilePhoto: users.profilePhoto,
          isVerified: users.isVerified,
          shareCoins: users.shareCoins,
          trustScore: users.trustScore,
          reputationLevel: users.reputationLevel,
          isPremium: users.isPremium,
          defaultPostalCode: users.defaultPostalCode,
          createdAt: users.createdAt,
        });

      if (!updatedUser) {
        return res.status(404).json({ error: "User not found" });
      }

      res.json(updatedUser);
    } catch (error) {
      console.error("Error updating user profile:", error);
      res.status(500).json({ error: "Failed to update user profile" });
    }
  });

  // Get verification nudge status
  app.get("/api/verification-nudge-status", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const [user] = await db
        .select({
          hasSeenNudge: users.hasSeenVerificationNudge,
          stripePaymentMethodId: users.stripePaymentMethodId,
          expMonth: users.paymentMethodExpMonth,
          expYear: users.paymentMethodExpYear,
        })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      const [approvedId] = await db
        .select({ id: verifications.id })
        .from(verifications)
        .where(and(
          eq(verifications.userId, req.user.id),
          eq(verifications.status, "approved")
        ))
        .limit(1);

      const isVerified = !!approvedId && cardIsUsable(user);

      res.json({
        hasSeenNudge: user.hasSeenNudge || false,
        isVerified,
      });
    } catch (error) {
      console.error("Error fetching verification nudge status:", error);
      res.status(500).json({ error: "Failed to fetch verification nudge status" });
    }
  });

  // Dismiss verification nudge
  app.post("/api/verification-nudge-dismiss", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      await db
        .update(users)
        .set({ hasSeenVerificationNudge: true })
        .where(eq(users.id, req.user.id));

      res.json({ success: true });
    } catch (error) {
      console.error("Error dismissing verification nudge:", error);
      res.status(500).json({ error: "Failed to dismiss verification nudge" });
    }
  });

  // Get user's payment method
  app.get("/api/payment-method", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const [user] = await db
        .select({
          stripeCustomerId: users.stripeCustomerId,
          stripePaymentMethodId: users.stripePaymentMethodId,
          last4: users.paymentMethodLast4,
          brand: users.paymentMethodBrand,
          expMonth: users.paymentMethodExpMonth,
          expYear: users.paymentMethodExpYear,
          addedAt: users.paymentMethodAddedAt,
        })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      // Make the stored card match Stripe: drops a card that is gone or on another customer, and picks up a
      // card changed in the billing portal. A Stripe outage just shows what we have.
      if (user.stripePaymentMethodId) {
        try {
          const synced = await syncCardWithStripe(await getStripe(), dbCardStore, req.user.id);
          if (synced.state === "cleared") {
            return res.json({ hasPaymentMethod: false, status: 'missing', paymentMethod: null, needsReadd: true, message: READD_CARD_MESSAGE });
          }
          if (synced.state === "updated") {
            user.last4 = synced.card.paymentMethodLast4;
            user.brand = synced.card.paymentMethodBrand;
            user.expMonth = synced.card.paymentMethodExpMonth;
            user.expYear = synced.card.paymentMethodExpYear;
            // A new expiry (the card updater, or the billing portal) makes an expired card usable again: the badge returns, with no second reward.
            if (cardIsUsable({ stripePaymentMethodId: user.stripePaymentMethodId, expMonth: user.expMonth, expYear: user.expYear })) await completeVerificationIfReady(req.user.id);
          }
        } catch (syncError) {
          console.error("Card sync with Stripe failed; showing stored card:", syncError);
        }
      }

      // Check if payment method exists
      const hasPaymentMethod = !!user.stripePaymentMethodId;
      
      // A card past its expiry month is "expired" (card-usable.ts).
      const isExpired = cardIsExpired({ stripePaymentMethodId: user.stripePaymentMethodId, expMonth: user.expMonth, expYear: user.expYear });

      res.json({
        hasPaymentMethod,
        status: !hasPaymentMethod ? 'missing' : isExpired ? 'expired' : 'verified',
        paymentMethod: hasPaymentMethod ? {
          last4: user.last4,
          brand: user.brand,
          expMonth: user.expMonth,
          expYear: user.expYear,
          addedAt: user.addedAt,
        } : null,
      });
    } catch (error) {
      console.error("Error fetching payment method:", error);
      res.status(500).json({ error: "Failed to fetch payment method" });
    }
  });

  // Create Stripe SetupIntent for adding a new payment method
  app.post("/api/payment-method/setup-intent", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const [user] = await db
        .select({
          id: users.id,
          stripeCustomerId: users.stripeCustomerId,
          username: users.username,
        })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      let customerId = user.stripeCustomerId;
      const stripeInstance = await getStripe();

      const ensureValidCustomer = async (): Promise<string> => {
        if (customerId) {
          try {
            await stripeInstance.customers.retrieve(customerId);
            return customerId!;
          } catch (err: any) {
            if (err?.statusCode === 404 || err?.code === 'resource_missing') {
              console.log(`Stripe customer ${customerId} not found, creating new one for user ${user.id}`);
            } else {
              throw err;
            }
          }
        }
        const customer = await stripeInstance.customers.create({
          metadata: {
            userId: user.id.toString(),
            username: user.username,
          },
        });
        await db
          .update(users)
          .set({ stripeCustomerId: customer.id })
          .where(eq(users.id, req.user.id));
        return customer.id;
      };

      customerId = await ensureValidCustomer();

      const setupIntent = await stripeInstance.setupIntents.create({
        customer: customerId,
        payment_method_types: ['card'],
        metadata: {
          userId: user.id.toString(),
        },
      });

      res.json({
        clientSecret: setupIntent.client_secret,
      });
    } catch (error) {
      console.error("Error creating setup intent:", error);
      res.status(500).json({ error: "Failed to create setup intent" });
    }
  });

  // Create Stripe Checkout Session for adding payment method (hosted page)
  app.post("/api/payment-method/create-checkout-session", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const [user] = await db
        .select({
          id: users.id,
          stripeCustomerId: users.stripeCustomerId,
          username: users.username,
        })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      let customerId = user.stripeCustomerId;

      const stripeInstance = await getStripe();

      const ensureValidCustomer = async (): Promise<string> => {
        if (customerId) {
          try {
            await stripeInstance.customers.retrieve(customerId);
            return customerId!;
          } catch (err: any) {
            if (err?.statusCode === 404 || err?.code === 'resource_missing') {
              console.log(`Stripe customer ${customerId} not found, creating new one for user ${user.id}`);
            } else {
              throw err;
            }
          }
        }
        const customer = await stripeInstance.customers.create({
          metadata: {
            userId: user.id.toString(),
            username: user.username,
          },
        });
        await db
          .update(users)
          .set({ stripeCustomerId: customer.id })
          .where(eq(users.id, req.user.id));
        return customer.id;
      };

      customerId = await ensureValidCustomer();

      const protocol = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers.host;
      const baseUrl = `${protocol}://${host}`;

      const session = await stripeInstance.checkout.sessions.create({
        mode: 'setup',
        customer: customerId,
        payment_method_types: ['card'],
        success_url: `${baseUrl}/payment-methods?setup_success=true&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/payment-methods?setup_success=false`,
        metadata: {
          userId: user.id.toString(),
        },
      });

      res.json({
        url: session.url,
        sessionId: session.id,
      });
    } catch (error: any) {
      console.error("Error creating checkout session:", error);
      const errorMessage = error?.message || error?.raw?.message || "Failed to create checkout session";
      console.error("Stripe error details:", JSON.stringify(error, null, 2));
      res.status(500).json({ error: "Failed to create checkout session", details: errorMessage });
    }
  });

  // Complete payment method setup after Checkout Session
  app.post("/api/payment-method/complete-setup", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const { sessionId } = req.body;

    if (!sessionId) {
      return res.status(400).json({ error: "Session ID is required" });
    }

    try {
      // Retrieve the checkout session
      const stripeInstance = await getStripe();
      const session = await stripeInstance.checkout.sessions.retrieve(sessionId, {
        expand: ['setup_intent', 'setup_intent.payment_method'],
      });

      if (!session.setup_intent || typeof session.setup_intent === 'string') {
        return res.status(400).json({ error: "Invalid session" });
      }

      const setupIntent = session.setup_intent;
      const paymentMethod = setupIntent.payment_method;

      if (!paymentMethod || typeof paymentMethod === 'string') {
        return res.status(400).json({ error: "No payment method found" });
      }

      if (!paymentMethod.card) {
        return res.status(400).json({ error: "Invalid payment method type" });
      }

      // Attach the card to the user's current Stripe customer and make it that customer's default card
      const [user] = await db
        .select({
          existingPaymentMethodId: users.stripePaymentMethodId,
          stripeCustomerId: users.stripeCustomerId,
          email: users.email,
          fullName: users.fullName,
        })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      const { customerId: setupCustomerId, created: setupCustomerCreated } = await ensureUsableCustomer(stripeInstance, user?.stripeCustomerId, {
        email: user?.email || undefined,
        name: user?.fullName || undefined,
        metadata: { userId: String(req.user.id) },
      });
      if (setupCustomerCreated) {
        await db.update(users).set({ stripeCustomerId: setupCustomerId }).where(eq(users.id, req.user.id));
      }
      await attachAsDefault(stripeInstance, setupCustomerId, paymentMethod, user?.existingPaymentMethodId);

      // Save the card; with an approved ID already on file this completes verification (and pays the reward once).
      await db
        .update(users)
        .set({
          stripePaymentMethodId: paymentMethod.id,
          paymentMethodLast4: paymentMethod.card.last4,
          paymentMethodBrand: paymentMethod.card.brand,
          paymentMethodExpMonth: paymentMethod.card.exp_month,
          paymentMethodExpYear: paymentMethod.card.exp_year,
          paymentMethodAddedAt: new Date(),
        })
        .where(eq(users.id, req.user.id));
      const completion = await completeVerificationIfReady(req.user.id);
      if (completion.rewarded) await checkAndAwardAchievements(req.user.id);

      res.json({
        success: true,
        paymentMethod: {
          last4: paymentMethod.card.last4,
          brand: paymentMethod.card.brand,
          expMonth: paymentMethod.card.exp_month,
          expYear: paymentMethod.card.exp_year,
        },
      });
    } catch (error) {
      if (error instanceof CardOwnershipError) return res.status(400).json({ error: error.message });
      console.error("Error completing setup:", error);
      res.status(500).json({ error: "Failed to complete setup" });
    }
  });

  // Save payment method after successful setup
  app.post("/api/payment-method/save", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const { paymentMethodId } = req.body;

    if (!paymentMethodId) {
      return res.status(400).json({ error: "Payment method ID is required" });
    }

    try {
      // Get user's Stripe customer ID and existing payment method
      const [user] = await db
        .select({
          stripeCustomerId: users.stripeCustomerId,
          existingPaymentMethodId: users.stripePaymentMethodId,
          email: users.email,
          fullName: users.fullName,
        })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      const stripeInstance = await getStripe();
      const { customerId: saveCustomerId, created: saveCustomerCreated } = await ensureUsableCustomer(stripeInstance, user.stripeCustomerId, {
        email: user.email || undefined,
        name: user.fullName || undefined,
        metadata: { userId: String(req.user.id) },
      });
      if (saveCustomerCreated) {
        await db.update(users).set({ stripeCustomerId: saveCustomerId }).where(eq(users.id, req.user.id));
      }

      // Retrieve payment method details from Stripe
      const paymentMethod = await stripeInstance.paymentMethods.retrieve(paymentMethodId);

      if (!paymentMethod.card) {
        return res.status(400).json({ error: "Invalid payment method" });
      }

      // Attach it to the user's current customer (if unattached), make it the customer's default card so the
      // billing portal and subscriptions use it, and detach the card it replaces.
      await attachAsDefault(stripeInstance, saveCustomerId, paymentMethod, user.existingPaymentMethodId);

      // Save the card; with an approved ID already on file this completes verification (and pays the reward once).
      await db
        .update(users)
        .set({
          stripePaymentMethodId: paymentMethodId,
          paymentMethodLast4: paymentMethod.card.last4,
          paymentMethodBrand: paymentMethod.card.brand,
          paymentMethodExpMonth: paymentMethod.card.exp_month,
          paymentMethodExpYear: paymentMethod.card.exp_year,
          paymentMethodAddedAt: new Date(),
        })
        .where(eq(users.id, req.user.id));
      const completion = await completeVerificationIfReady(req.user.id);
      if (completion.rewarded) await checkAndAwardAchievements(req.user.id);

      res.json({
        success: true,
        paymentMethod: {
          last4: paymentMethod.card.last4,
          brand: paymentMethod.card.brand,
          expMonth: paymentMethod.card.exp_month,
          expYear: paymentMethod.card.exp_year,
        },
      });
    } catch (error) {
      if (error instanceof CardOwnershipError) return res.status(400).json({ error: error.message });
      console.error("Error saving payment method:", error);
      res.status(500).json({ error: "Failed to save payment method" });
    }
  });

  // Remove payment method
  app.delete("/api/payment-method", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const userId = req.user.id;

      // Check 1: Active borrow or rent (any in-flight transaction)
      const [activeBorrowRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(
          and(
            or(
              eq(itemRequests.requesterId, userId),
              eq(items.ownerId, userId)
            ),
            sql`${itemRequests.status} IN (
              'ACCEPTED','DEPOSIT_PENDING','DEPOSIT_CONFIRMED',
              'HANDOFF_CONFIRMED','IN_PROGRESS'
            )`
          )
        );

      if (Number(activeBorrowRow?.count) > 0) {
        return res.status(400).json({
          error: "You have an active borrow or rental. Complete or cancel it before removing your payment method.",
          code: "ACTIVE_BORROW",
        });
      }

      // Check 2: Pending return
      const [pendingReturnRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(
          and(
            or(
              eq(itemRequests.requesterId, userId),
              eq(items.ownerId, userId)
            ),
            sql`${itemRequests.status} IN ('RETURN_REQUESTED','RETURN_CONFIRMED')`
          )
        );

      if (Number(pendingReturnRow?.count) > 0) {
        return res.status(400).json({
          error: "You have a pending return in progress. Complete the return before removing your payment method.",
          code: "PENDING_RETURN",
        });
      }

      // Check 3: Damage claim (rental return marked as DAMAGED or LOST)
      const [damageRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(rentalReturns)
        .innerJoin(itemRequests, eq(itemRequests.id, rentalReturns.requestId))
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(
          and(
            or(
              eq(itemRequests.requesterId, userId),
              eq(items.ownerId, userId)
            ),
            sql`${rentalReturns.status} IN ('DAMAGED','LOST')`
          )
        );

      if (Number(damageRow?.count) > 0) {
        return res.status(400).json({
          error: "You have an outstanding damage or loss claim. Resolve it before removing your payment method.",
          code: "DAMAGE_CLAIM",
        });
      }

      // Check 4: Unpaid platform commissions
      const [unpaidRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(platformCommissions)
        .where(
          and(
            or(
              eq(platformCommissions.payerId, userId),
              eq(platformCommissions.receiverId, userId)
            ),
            sql`${platformCommissions.status} = 'PENDING'`
          )
        );

      if (Number(unpaidRow?.count) > 0) {
        return res.status(400).json({
          error: "You have an unpaid balance outstanding. Clear it before removing your payment method.",
          code: "UNPAID_BALANCE",
        });
      }

      const [user] = await db
        .select({ stripePaymentMethodId: users.stripePaymentMethodId })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      // Detach from Stripe if exists
      if (user?.stripePaymentMethodId) {
        try {
          const stripeInstance = await getStripe();
          await stripeInstance.paymentMethods.detach(user.stripePaymentMethodId);
        } catch (stripeError) {
          console.error("Error detaching payment method from Stripe:", stripeError);
        }
      }

      // Clear payment method from user record and quietly downgrade verification
      await db
        .update(users)
        .set({
          stripePaymentMethodId: null,
          paymentMethodLast4: null,
          paymentMethodBrand: null,
          paymentMethodExpMonth: null,
          paymentMethodExpYear: null,
          paymentMethodAddedAt: null,
          isVerified: false, // Payment method required for verification
        })
        .where(eq(users.id, req.user.id));

      res.json({ success: true });
    } catch (error) {
      console.error("Error removing payment method:", error);
      res.status(500).json({ error: "Failed to remove payment method" });
    }
  });

  // Mark rental as returned and award ShareCoins
  app.post("/api/rentals/:requestId/return", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const requestId = parseInt(req.params.requestId);
    const { status = "RETURNED", notes = "" } = req.body;

    try {
      // Get rental request details
      const [rental] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(
          and(
            eq(itemRequests.id, requestId),
            eq(itemRequests.requestType, "RENT"),
            eq(itemRequests.status, "ACCEPTED")
          )
        )
        .limit(1);

      if (!rental) {
        return res.status(404).json({ error: "Rental not found or not in progress" });
      }

      // Only owner or renter can mark as returned
      const isOwner = rental.items.ownerId === req.user.id;
      const isRenter = rental.item_requests.requesterId === req.user.id;

      if (!isOwner && !isRenter) {
        return res.status(403).json({ error: "Not authorized to mark this rental as returned" });
      }

      // Check if already returned
      const existingReturn = await db
        .select()
        .from(rentalReturns)
        .where(eq(rentalReturns.requestId, requestId))
        .limit(1);

      if (existingReturn.length > 0) {
        return res.status(400).json({ error: "Rental already marked as returned" });
      }

      // Platform commission (platform-fee.ts): none until June 1, 2027, then 5%, or 4% for a Pro renter, the same for everyone.
      const rentalPrice = parseFloat(rental.items.dollarsPrice || "0");
      // Check renter's subscription tier — Pro pays the reduced platform commission
      const [returnRenterSub] = await db
        .select({ subscriptionTier: users.subscriptionTier })
        .from(users)
        .where(eq(users.id, rental.item_requests.requesterId))
        .limit(1);
      const returnRenterTier = (returnRenterSub as any)?.subscriptionTier || 'free';
      const returnCommissionRate = rentalPlatformFeeRate(returnRenterTier, currentTime());

      const rawCommissionDetails = calculateCommission(rentalPrice, 'RENTAL', false);
      const proAdjustedCommission = returnRenterTier === 'pro'
        ? { ...rawCommissionDetails, commissionAmount: parseFloat((rentalPrice * 0.04).toFixed(2)), platformAmount: parseFloat((rentalPrice * 0.04).toFixed(2)) }
        : rawCommissionDetails;
      const commissionDetails = returnCommissionRate === 0
        ? { ...rawCommissionDetails, commissionAmount: 0, platformAmount: 0 }
        : proAdjustedCommission;
      if (returnCommissionRate > 0 && returnRenterTier === 'pro') {
        console.log(`💎 Pro rate applied at return — ${(returnCommissionRate * 100).toFixed(0)}% commission`);
      }

      // Award ShareCoins to both users for successful rental completion
      const shareCoinsReward = platformConfig.shareCoinsRewards.successfulRental;
      const renterId = rental.item_requests.requesterId;
      const ownerId = rental.items.ownerId;

      let renterShareCoins = 0;
      let ownerShareCoins = 0;

      if (shareCoinsReward > 0) {
        // Award to renter with first-time bonus
        const renterResult = await awardShareCoinsWithFirstTimeBonus(
          renterId,
          'RENT',
          rental.items.name,
          shareCoinsReward
        );
        renterShareCoins = renterResult.totalAwarded;

        // Award to owner (lender) with first-time bonus
        if (ownerId) {
          const ownerResult = await awardShareCoinsWithFirstTimeBonus(
            ownerId,
            'LEND',
            rental.items.name,
            shareCoinsReward
          );
          ownerShareCoins = ownerResult.totalAwarded;

          console.log(`✅ ${platformConfig.messaging.shareCoinsReward}`);
          console.log(`Rental completion: Renter=${renterResult.totalAwarded} (first-time: ${renterResult.isFirstTime}), Owner/Lender=${ownerResult.totalAwarded} (first-time: ${ownerResult.isFirstTime})`);
        }
      }

      // Record rental return with actual ShareCoins awarded (after calculation)
      await db.insert(rentalReturns).values({
        requestId,
        itemId: rental.items.id,
        renterId,
        ownerId,
        commissionCharged: commissionDetails.commissionAmount.toString(),
        shareCoinsAwarded: renterShareCoins + ownerShareCoins,
        status,
        notes,
      });

      // Award additional ShareCoins from user reward fund
      if (commissionDetails.shareCoinsFromReward > 0) {
        const rewardPerUser = Math.floor(commissionDetails.shareCoinsFromReward / 2);
        
        if (rewardPerUser > 0) {
          // Award community reward ShareCoins to both users
          await db.insert(shareCoinsTransactions).values({
            userId: renterId,
            amount: rewardPerUser.toString(),
            description: `Community reward: ${rewardPerUser} ShareCoins from user reward fund`,
            transactionType: "EARNED",
          });

          await db
            .update(users)
            .set({
              shareCoins: sql`share_coins + ${rewardPerUser}`,
            })
            .where(sql`${users.id} = ${renterId}`);

          await db.insert(shareCoinsTransactions).values({
            userId: ownerId,
            amount: rewardPerUser.toString(),
            description: `Community reward: ${rewardPerUser} ShareCoins from user reward fund`,
            transactionType: "EARNED",
          });

          await db
            .update(users)
            .set({
              shareCoins: sql`share_coins + ${rewardPerUser}`,
            })
            .where(sql`${users.id} = ${ownerId}`);

          console.log(`Awarded ${rewardPerUser} bonus ShareCoins to each user from community reward fund`);
        }
      }

      // Update request status
      await db
        .update(itemRequests)
        .set({ status: "COMPLETED" })
        .where(eq(itemRequests.id, requestId));

      // Award trust points for rental completion (no disputes means it completed smoothly)
      try {
        const rentalPoints = await awardRentalCompletionPoints(
          renterId,
          ownerId!,
          requestId,
          rental.items.id,
          false // hadDispute - completed rentals are dispute-free
        );
        // The points actually recorded (scaled down at higher scores); nobody is told +0.
        const rentalNotices = [
          { userId: renterId, points: rentalPoints.renterPoints },
          ...(ownerId ? [{ userId: ownerId, points: rentalPoints.ownerPoints }] : []),
        ].filter((n) => n.points > 0);
        if (rentalNotices.length) {
          await db.insert(notifications).values(rentalNotices.map((n) => (
            { userId: n.userId, type: "trust_score_changed", title: `Trust Score +${n.points}`, message: `Rental completed +${n.points}`, itemId: rental.items.id, requestId, isRead: false }
          )));
        }
      } catch (trustError) {
        console.error("Error awarding rental trust points:", trustError);
      }

      res.json({
        success: true,
        message: "Rental marked as returned successfully",
        renterShareCoins,
        ownerShareCoins,
        communityBonusAwarded: Math.floor(commissionDetails.shareCoinsFromReward / 2),
      });

    } catch (error) {
      console.error("Error processing rental return:", error);
      res.status(500).json({ error: "Failed to process rental return" });
    }
  });

  // Mark borrow as returned and award ShareCoins
  app.post("/api/borrows/:requestId/return", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const requestId = parseInt(req.params.requestId);

    try {
      // Get borrow request details
      const [borrow] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(
          and(
            eq(itemRequests.id, requestId),
            eq(itemRequests.requestType, "BORROW"),
            eq(itemRequests.status, "ACCEPTED")
          )
        )
        .limit(1);

      if (!borrow) {
        return res.status(404).json({ error: "Borrow not found or not in progress" });
      }

      // Only owner or borrower can mark as returned
      const isOwner = borrow.items.ownerId === req.user.id;
      const isBorrower = borrow.item_requests.requesterId === req.user.id;

      if (!isOwner && !isBorrower) {
        return res.status(403).json({ error: "Not authorized to mark this borrow as returned" });
      }

      const borrowerId = borrow.item_requests.requesterId;
      const ownerId = borrow.items.ownerId;

      // Award ShareCoins to borrower with first-time bonus
      const borrowerResult = await awardShareCoinsWithFirstTimeBonus(
        borrowerId,
        'BORROW',
        borrow.items.name,
        1
      );

      // Award ShareCoins to owner (lender) with first-time bonus
      let ownerResult = { totalAwarded: 0, isFirstTime: false };
      if (ownerId) {
        ownerResult = await awardShareCoinsWithFirstTimeBonus(
          ownerId,
          'LEND',
          borrow.items.name,
          1
        );
      }

      console.log(`✅ Borrow completion: Borrower=${borrowerResult.totalAwarded} (first-time: ${borrowerResult.isFirstTime}), Lender=${ownerResult.totalAwarded} (first-time: ${ownerResult.isFirstTime})`);

      // Update request status to COMPLETED
      await db
        .update(itemRequests)
        .set({ status: "COMPLETED" })
        .where(eq(itemRequests.id, requestId));

      res.json({
        success: true,
        message: "Borrow marked as returned successfully",
        borrowerShareCoins: borrowerResult.totalAwarded,
        lenderShareCoins: ownerResult.totalAwarded,
      });

    } catch (error) {
      console.error("Error processing borrow return:", error);
      res.status(500).json({ error: "Failed to process borrow return" });
    }
  });

  // ── Admin: Shared auth guard ──
  function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    if (!(req.user as any).isAdmin) return res.status(403).json({ message: "Admin access required" });
    next();
  }

  // ── Admin: Dashboard stats ──
  app.get("/api/admin/stats", requireAdmin, async (_req, res) => {
    try {
      const [[{ totalUsers }], [{ totalItems }], [{ totalTransactions }], [{ openDisputes }], [{ bannedUsers }], queue] = await Promise.all([
        db.select({ totalUsers: sql<number>`count(*)::int` }).from(users),
        db.select({ totalItems: sql<number>`count(*)::int` }).from(items),
        db.select({ totalTransactions: sql<number>`count(*)::int` }).from(itemRequests),
        db.select({ openDisputes: sql<number>`count(*)::int` }).from(itemRequests).where(eq(itemRequests.status, "DISPUTED")),
        db.select({ bannedUsers: sql<number>`count(*)::int` }).from(users).where(eq(users.accountStatus, "banned")),
        reportQueueStats(),
      ]);
      res.json({ totalUsers, totalItems, totalTransactions, openDisputes, bannedUsers, ...queue });
    } catch (err) {
      console.error("Admin stats error:", err);
      res.status(500).json({ message: "Failed to fetch stats" });
    }
  });

  // ── Admin: List users (search by email / username / handle) ──
  app.get("/api/admin/users", requireAdmin, async (req, res) => {
    try {
      const search = (req.query.search as string || "").trim();
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limit = 30;
      const offset = (page - 1) * limit;

      const where = search
        ? or(
            ilike(users.username, `%${search}%`),
            ilike(users.email, `%${search}%`),
            ilike(users.handle, `%${search}%`),
            ilike(users.displayName, `%${search}%`),
          )
        : undefined;

      const [rows, [{ total }]] = await Promise.all([
        db.select({
          id: users.id,
          username: users.username,
          handle: users.handle,
          displayName: users.displayName,
          email: users.email,
          accountStatus: users.accountStatus,
          isAdmin: users.isAdmin,
          isVerified: users.isVerified,
          isPremium: users.isPremium,
          shareCoins: users.shareCoins,
          trustScore: users.trustScore,
          bannedAt: users.bannedAt,
          banReason: users.banReason,
          createdAt: users.createdAt,
          lastActiveAt: users.lastActiveAt,
        }).from(users).where(where).orderBy(desc(users.createdAt)).limit(limit).offset(offset),
        db.select({ total: sql<number>`count(*)::int` }).from(users).where(where),
      ]);

      res.json({ users: rows, total, page, pages: Math.ceil(total / limit) });
    } catch (err) {
      console.error("Admin users error:", err);
      res.status(500).json({ message: "Failed to fetch users" });
    }
  });

  // ── Admin: Ban user ──
  app.post("/api/admin/users/:id/ban", requireAdmin, csrfProtection, async (req, res) => {
    try {
      const userId = Number.parseInt(String(req.params.id), 10);
      if (!Number.isSafeInteger(userId)) return res.status(400).json({ message: "Invalid user id" });
      const { reason } = req.body as { reason?: string };
      const result = await banUser({ adminId: (req.user as { id: number }).id, userId, reason });
      if (!result.ok) return res.status(result.status).json({ message: result.error });
      return res.json({ success: true });
    } catch (err) {
      console.error("Admin ban error:", err);
      return res.status(500).json({ message: "Failed to ban user" });
    }
  });

  // ── Admin: Unban user ──
  app.post("/api/admin/users/:id/unban", requireAdmin, csrfProtection, async (req, res) => {
    try {
      const userId = Number.parseInt(String(req.params.id), 10);
      if (!Number.isSafeInteger(userId)) return res.status(400).json({ message: "Invalid user id" });
      const result = await unbanUser({ adminId: (req.user as { id: number }).id, userId });
      if (!result.ok) return res.status(result.status).json({ message: result.error });
      return res.json({ success: true });
    } catch (err) {
      console.error("Admin unban error:", err);
      return res.status(500).json({ message: "Failed to unban user" });
    }
  });

  // ── Admin: Stripe disputes (chargebacks). The platform absorbs the loss; see chargeback-policy.ts ──
  app.get("/api/admin/chargebacks", requireAdmin, async (req, res) => {
    try {
      const status = typeof req.query.status === "string" ? req.query.status : undefined;
      return res.json({ disputes: await listPlatformDisputes({ reviewStatus: status }) });
    } catch (err) {
      console.error("Admin disputes list error:", err);
      return res.status(500).json({ message: "Failed to load disputes" });
    }
  });

  // The bundle for submitting evidence to Stripe by hand: what the platform knows plus what the owner sent, with a paste-ready summary.
  app.get("/api/admin/chargebacks/:disputeId/evidence", requireAdmin, async (req, res) => {
    try {
      const bundle = await buildEvidenceBundle(String(req.params.disputeId));
      if (!bundle) return res.status(404).json({ message: "Dispute not found" });
      return res.json(bundle);
    } catch (err) {
      console.error("Admin dispute evidence error:", err);
      return res.status(500).json({ message: "Failed to build the evidence bundle" });
    }
  });

  // An admin has looked at the case: this is what lets the rental's deposit hold be released again.
  app.post("/api/admin/chargebacks/:disputeId/review", requireAdmin, csrfProtection, async (req, res) => {
    try {
      const { note, evidenceSubmittedToStripe, clearBorrowerFlag } = (req.body ?? {}) as { note?: string; evidenceSubmittedToStripe?: boolean; clearBorrowerFlag?: boolean };
      const result = await markDisputeReviewed({
        disputeId: String(req.params.disputeId), adminId: (req.user as { id: number }).id, note: String(note ?? ""),
        evidenceSubmittedToStripe: evidenceSubmittedToStripe === true, clearBorrowerFlag: clearBorrowerFlag === true,
      });
      if (result.status === "not_found") return res.status(404).json({ message: "Dispute not found" });
      if (result.status === "note_required") return res.status(400).json({ message: "A note saying what you checked and decided is required" });
      return res.json({ success: true, status: result.status });
    } catch (err) {
      console.error("Admin dispute review error:", err);
      return res.status(500).json({ message: "Failed to record the review" });
    }
  });

  // The rental ends operationally while the dispute stays open. Only for an expired deposit authorization; no money moves and Stripe is not called.
  app.post("/api/admin/chargebacks/:disputeId/complete-rental", requireAdmin, csrfProtection, async (req, res) => {
    try {
      const { note } = (req.body ?? {}) as { note?: string };
      const result = await completeRentalOperationally({ disputeId: String(req.params.disputeId), adminId: (req.user as { id: number }).id, note: String(note ?? "") });
      if (result.status === "not_found") return res.status(404).json({ message: "Dispute not found" });
      if (result.status === "note_required") return res.status(400).json({ message: "A note saying why the rental is being closed is required" });
      if (result.status === "conflict") return res.status(409).json({ message: result.error });
      return res.json({ success: true, status: result.status });
    } catch (err) {
      console.error("Admin complete rental error:", err);
      return res.status(500).json({ message: "Failed to complete the rental" });
    }
  });

  // Members who cancelled 3 or more accepted requests in the last 30 days. Admin-visible only; nothing happens to them automatically.
  app.get("/api/admin/cancellation-flags", requireAdmin, async (_req, res) => {
    try {
      return res.json({ threshold: CANCELLATION_FLAG_THRESHOLD, windowDays: CANCELLATION_FLAG_WINDOW_DAYS, flags: await listCancellationFlags() });
    } catch (err) {
      console.error("Admin cancellation flags error:", err);
      return res.status(500).json({ message: "Failed to load cancellation flags" });
    }
  });

  app.get("/api/admin/account-flags", requireAdmin, async (_req, res) => {
    try {
      return res.json({ flags: await listOpenAccountFlags() });
    } catch (err) {
      console.error("Admin account flags error:", err);
      return res.status(500).json({ message: "Failed to load account flags" });
    }
  });

  // A recovery debt for PROVEN fraud or misconduct only (false handoff confirmation, fake listings). Never automatic. The reason is
  // required and is shown to the member.
  app.post("/api/admin/members/:id/recovery-debts", requireAdmin, csrfProtection, async (req, res) => {
    try {
      const userId = Number.parseInt(String(req.params.id), 10);
      if (!Number.isSafeInteger(userId)) return res.status(400).json({ message: "Invalid user id" });
      const body = (req.body ?? {}) as { amountCents?: unknown; currency?: unknown; reason?: unknown; requestId?: unknown };
      const requestId = body.requestId == null ? null : Number(body.requestId);
      if (requestId != null && !Number.isSafeInteger(requestId)) return res.status(400).json({ message: "Invalid request id" });
      const result = await createRecoveryDebt({
        adminId: (req.user as { id: number }).id, userId, amountCents: body.amountCents as number,
        currency: typeof body.currency === "string" ? body.currency : undefined, reason: typeof body.reason === "string" ? body.reason : "", requestId,
      });
      if (result.status === "invalid") return res.status(400).json({ message: result.error });
      if (result.status !== "created") return res.status(404).json({ message: result.status === "member_not_found" ? "Member not found" : "Request not found" });
      console.warn(`[recovery-debt] admin ${(req.user as { id: number }).id} recorded debt ${result.debtId} against user ${userId}`);
      return res.status(201).json({ success: true, id: result.id, collectedCents: result.collectedCents, owedCents: result.owedCents });
    } catch (err) {
      console.error("Admin recovery debt error:", err);
      return res.status(500).json({ message: "Failed to record the debt" });
    }
  });

  // ── Owner: evidence for a dispute on a payment they received. They are never charged; this only helps the platform answer Stripe ──
  app.get("/api/disputes/evidence-requests", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      return res.json({ requests: await ownerEvidenceRequests((req.user as { id: number }).id) });
    } catch (err) {
      console.error("Evidence requests error:", err);
      return res.status(500).json({ message: "Failed to load evidence requests" });
    }
  });

  app.post("/api/disputes/:disputeId/evidence", csrfProtection, async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    try {
      const body = (req.body ?? {}) as { note?: unknown; photoUrls?: unknown };
      const result = await submitOwnerEvidence({ disputeId: String(req.params.disputeId), userId: (req.user as { id: number }).id, note: body.note, photoUrls: body.photoUrls });
      if (result.status === "invalid") return res.status(400).json({ message: result.error });
      if (result.status !== "saved") return res.status(404).json({ message: "Dispute not found" });
      return res.status(201).json({ success: true, id: result.id });
    } catch (err) {
      console.error("Dispute evidence error:", err);
      return res.status(500).json({ message: "Failed to save your evidence" });
    }
  });

  // ── Admin: List items (search by name) ──
  app.get("/api/admin/items", requireAdmin, async (req, res) => {
    try {
      const search = (req.query.search as string || "").trim();
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limit = 30;
      const offset = (page - 1) * limit;

      const where = search ? ilike(items.name, `%${search}%`) : undefined;

      const [rows, [{ total }]] = await Promise.all([
        db.select({
          id: items.id,
          name: items.name,
          category: items.category,
          conditionRating: items.conditionRating,
          isAvailable: items.isAvailable,
          moderationStatus: items.moderationStatus,
          moderationNote: items.moderationNote,
          isLendable: items.isLendable,
          isRentable: items.isRentable,
          isGift: items.isGift,
          securityDeposit: items.securityDeposit,
          photos: items.photos,
          createdAt: items.createdAt,
          ownerId: items.ownerId,
          ownerUsername: users.username,
          ownerHandle: users.handle,
          ownerDisplayName: users.displayName,
        }).from(items)
          .leftJoin(users, eq(users.id, items.ownerId))
          .where(where)
          .orderBy(desc(items.createdAt))
          .limit(limit).offset(offset),
        db.select({ total: sql<number>`count(*)::int` }).from(items).where(where),
      ]);

      res.json({ items: rows, total, page, pages: Math.ceil(total / limit) });
    } catch (err) {
      console.error("Admin items error:", err);
      res.status(500).json({ message: "Failed to fetch items" });
    }
  });

  // ── Admin: Remove item (moderation). The owner cannot relist it; restore lifts the removal. ──
  app.post("/api/admin/items/:id/remove", requireAdmin, csrfProtection, async (req, res) => {
    try {
      const itemId = Number.parseInt(String(req.params.id), 10);
      if (!Number.isSafeInteger(itemId)) return res.status(400).json({ message: "Invalid item id" });
      const { note } = req.body as { note?: string };
      const result = await removeItem({ adminId: (req.user as { id: number }).id, itemId, note });
      if (!result.ok) return res.status(result.status).json({ message: result.error });
      return res.json({ success: true });
    } catch (err) {
      console.error("Admin remove item error:", err);
      return res.status(500).json({ message: "Failed to remove item" });
    }
  });

  app.post("/api/admin/items/:id/restore", requireAdmin, csrfProtection, async (req, res) => {
    try {
      const itemId = Number.parseInt(String(req.params.id), 10);
      if (!Number.isSafeInteger(itemId)) return res.status(400).json({ message: "Invalid item id" });
      const { note } = req.body as { note?: string };
      const result = await restoreItem({ adminId: (req.user as { id: number }).id, itemId, note });
      if (!result.ok) return res.status(result.status).json({ message: result.error });
      return res.json({ success: true });
    } catch (err) {
      console.error("Admin restore item error:", err);
      return res.status(500).json({ message: "Failed to restore item" });
    }
  });

  // ── Admin: List transactions (search by ID, user email/username, item name) ──
  app.get("/api/admin/transactions", requireAdmin, async (req, res) => {
    try {
      const search = (req.query.search as string || "").trim();
      const status = (req.query.status as string || "").trim();
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limit = 30;
      const offset = (page - 1) * limit;

      const requester = alias(users, "requester");
      const owner = alias(users, "owner");

      const conditions: any[] = [];
      if (status) conditions.push(eq(itemRequests.status, status));
      if (search) {
        const searchNum = parseInt(search);
        const searchConditions: any[] = [ilike(items.name, `%${search}%`), ilike(requester.username, `%${search}%`), ilike(requester.email, `%${search}%`)];
        if (!isNaN(searchNum)) searchConditions.push(eq(itemRequests.id, searchNum));
        conditions.push(or(...searchConditions));
      }
      const where = conditions.length ? and(...conditions) : undefined;

      const [rows, [{ total }]] = await Promise.all([
        db.select({
          id: itemRequests.id,
          status: itemRequests.status,
          requestType: itemRequests.requestType,
          depositStatus: itemRequests.depositStatus,
          depositMethod: itemRequests.depositMethod,
          depositMode: itemRequests.depositMode,
          trustDepositAmount: itemRequests.trustDepositAmount,
          depositPaymentIntentId: itemRequests.depositPaymentIntentId,
          startDate: itemRequests.startDate,
          endDate: itemRequests.endDate,
          createdAt: itemRequests.createdAt,
          itemId: itemRequests.itemId,
          itemName: items.name,
          requesterId: itemRequests.requesterId,
          requesterUsername: requester.username,
          requesterHandle: requester.handle,
          ownerHandle: owner.handle,
          ownerId: items.ownerId,
          ownerUsername: owner.username,
        }).from(itemRequests)
          .innerJoin(items, eq(items.id, itemRequests.itemId))
          .leftJoin(requester, eq(requester.id, itemRequests.requesterId))
          .leftJoin(owner, eq(owner.id, items.ownerId))
          .where(where)
          .orderBy(desc(itemRequests.createdAt))
          .limit(limit).offset(offset),
        db.select({ total: sql<number>`count(*)::int` })
          .from(itemRequests)
          .innerJoin(items, eq(items.id, itemRequests.itemId))
          .leftJoin(requester, eq(requester.id, itemRequests.requesterId))
          .where(where),
      ]);

      res.json({ transactions: rows, total, page, pages: Math.ceil(total / limit) });
    } catch (err) {
      console.error("Admin transactions error:", err);
      res.status(500).json({ message: "Failed to fetch transactions" });
    }
  });

  // ── Admin: Transaction manual override ──
  app.post("/api/admin/transactions/:id/override", requireAdmin, csrfProtection, async (req, res) => {
    try {
      const requestId = parseInt(req.params.id);
      const { action } = req.body as { action: "complete" | "release_deposit" | "cancel" };

      const [request] = await db.select().from(itemRequests).innerJoin(items, eq(items.id, itemRequests.itemId)).where(eq(itemRequests.id, requestId)).limit(1);
      if (!request) return res.status(404).json({ message: "Transaction not found" });

      if (action === "complete") {
        const terminalClaim = await claimDepositTerminalAction(requestId, "cancel");
        if (terminalClaim.status !== "claimed") return res.status(409).json({ message: terminalClaim.reason });
        // Like a normal return: only the deposit goes back. The processing fee (and any rental in the same payment) stays.
        await resolveClaimedDepositIntents(terminalClaim, (options.stripe ?? stripe) as any, "cancel", { depositOnly: true });
        const [finalized] = await db.update(itemRequests).set({
          status: "COMPLETED",
          depositStatus: terminalClaim.request.depositPaymentIntentId ? "released" : terminalClaim.request.depositStatus,
          depositReleasedAt: terminalClaim.request.depositPaymentIntentId ? new Date() : terminalClaim.request.depositReleasedAt,
          depositPreviousPaymentIntentId: null,
          depositRenewalStatus: null,
          depositOperationToken: null,
          depositOperationType: null,
        }).where(and(
          eq(itemRequests.id, requestId),
          eq(itemRequests.depositRenewalStatus, "terminal_action"),
          eq(itemRequests.depositOperationToken, terminalClaim.operationToken),
          terminalClaim.request.depositPaymentIntentId
            ? eq(itemRequests.depositPaymentIntentId, terminalClaim.request.depositPaymentIntentId)
            : isNull(itemRequests.depositPaymentIntentId),
        )).returning({ id: itemRequests.id });
        if (!finalized) return res.status(409).json({ message: "Deposit operation was superseded" });
        await setItemAvailableUnlessClaimOpen(db, request.item_requests.itemId!, request.item_requests.id);
        notifyAvailabilitySubscribers(request.item_requests.itemId, request.items.name).catch(() => {});
      } else if (action === "release_deposit") {
        const terminalClaim = await claimDepositTerminalAction(requestId, "cancel");
        if (terminalClaim.status !== "claimed") return res.status(409).json({ message: terminalClaim.reason });
        await resolveClaimedDepositIntents(terminalClaim, stripe as any, "cancel");
        const [finalized] = await db.update(itemRequests).set({
          depositStatus: "released",
          depositReleasedAt: new Date(),
          depositPreviousPaymentIntentId: null,
          depositRenewalStatus: null,
          depositOperationToken: null,
          depositOperationType: null,
        }).where(and(
          eq(itemRequests.id, requestId),
          eq(itemRequests.depositRenewalStatus, "terminal_action"),
          eq(itemRequests.depositOperationToken, terminalClaim.operationToken),
          terminalClaim.request.depositPaymentIntentId
            ? eq(itemRequests.depositPaymentIntentId, terminalClaim.request.depositPaymentIntentId)
            : isNull(itemRequests.depositPaymentIntentId),
        )).returning({ id: itemRequests.id });
        if (!finalized) return res.status(409).json({ message: "Deposit operation was superseded" });
      } else if (action === "cancel") {
        const terminalClaim = await claimDepositTerminalAction(requestId, "cancel");
        if (terminalClaim.status !== "claimed") return res.status(409).json({ message: terminalClaim.reason });
        await resolveClaimedDepositIntents(terminalClaim, stripe as any, "cancel");
        const [finalized] = await db.update(itemRequests).set({
          status: "DECLINED",
          depositStatus: terminalClaim.request.depositPaymentIntentId ? "released" : terminalClaim.request.depositStatus ?? undefined,
          depositPreviousPaymentIntentId: null,
          depositRenewalStatus: null,
          depositOperationToken: null,
          depositOperationType: null,
        }).where(and(
          eq(itemRequests.id, requestId),
          eq(itemRequests.depositRenewalStatus, "terminal_action"),
          eq(itemRequests.depositOperationToken, terminalClaim.operationToken),
          terminalClaim.request.depositPaymentIntentId
            ? eq(itemRequests.depositPaymentIntentId, terminalClaim.request.depositPaymentIntentId)
            : isNull(itemRequests.depositPaymentIntentId),
        )).returning({ id: itemRequests.id });
        if (!finalized) return res.status(409).json({ message: "Deposit operation was superseded" });
        await setItemAvailableUnlessClaimOpen(db, request.item_requests.itemId!, request.item_requests.id);
        notifyAvailabilitySubscribers(request.item_requests.itemId, request.items.name).catch(() => {});
      } else {
        return res.status(400).json({ message: "Unknown action" });
      }

      // Support finishing a return (for example a borrower locked out of the Return PIN, or an owner who never showed up) tells both people.
      if (action === "complete" || action === "release_deposit") {
        try {
          const refunded = request.item_requests.depositMethod !== "in_person" && !!request.item_requests.depositPaymentIntentId;
          const name = request.items.name.length > 20 ? `${request.items.name.slice(0, 20)}…` : request.items.name;
          const ownerLine = action === "complete"
            ? `Support completed the return of "${name}".${refunded ? " The deposit was refunded to the borrower." : ""}`
            : `Support released the deposit on "${name}".`;
          const borrowerLine = action === "complete"
            ? `Support completed the return of "${name}".${refunded ? " Your deposit was refunded." : ""}`
            : `Support released your deposit on "${name}".`;
          const parties = [
            { userId: request.items.ownerId, message: ownerLine },
            { userId: request.item_requests.requesterId, message: borrowerLine },
          ].filter((p): p is { userId: number; message: string } => typeof p.userId === "number");
          for (const party of parties) {
            await db.insert(notifications).values({ userId: party.userId, type: "admin_return_completed", title: "Return completed by support", message: party.message, itemId: request.items.id, requestId, isRead: false });
            sendPushToUser(party.userId, { title: "Return completed by support", body: party.message, data: { screen: "chat", requestId, itemId: request.items.id } }, "requests").catch(() => {});
          }
          if (request.items.ownerId && request.item_requests.requesterId) {
            await db.insert(messages).values({ content: `✅ ${action === "complete" ? "Support completed this return." : "Support released the deposit."}${refunded ? " The deposit was refunded." : ""}`, senderId: request.items.ownerId, receiverId: request.item_requests.requesterId, messageType: "system", requestId });
          }
        } catch (noticeError) {
          console.error("Admin override: could not tell both people:", noticeError);
        }
      }

      res.json({ success: true, action });
    } catch (err) {
      console.error("Admin override error:", err);
      res.status(500).json({ message: "Failed to override transaction" });
    }
  });

  // ── Admin: List all return disputes ──
  app.get("/api/admin/disputes", requireAdmin, async (_req, res) => {
    try {
      const disputes = await db
        .select({
          id: itemRequests.id,
          status: itemRequests.status,
          requestType: itemRequests.requestType,
          returnDisputeReason: itemRequests.returnDisputeReason,
          returnDisputePhotoUrl: itemRequests.returnDisputePhotoUrl,
          returnConditionNotes: itemRequests.returnConditionNotes,
          returnConditionRating: itemRequests.returnConditionRating,
          returnConditionOk: itemRequests.returnConditionOk,
          trustDepositAmount: itemRequests.trustDepositAmount,
          depositPaymentIntentId: itemRequests.depositPaymentIntentId,
          depositStatus: itemRequests.depositStatus,
          returnRequestedAt: itemRequests.returnRequestedAt,
          returnConfirmedAt: itemRequests.returnConfirmedAt,
          createdAt: itemRequests.createdAt,
          itemId: itemRequests.itemId,
          requesterId: itemRequests.requesterId,
          itemName: items.name,
          itemImage: items.photos,
          ownerId: items.ownerId,
        })
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.status, "DISPUTED"))
        .orderBy(desc(itemRequests.returnConfirmedAt));

      // Fetch owner + borrower display names
      const userIds = [...new Set(disputes.flatMap(d => [d.ownerId, d.requesterId].filter(Boolean) as number[]))];
      const userRows = userIds.length
        ? await db.select({ id: users.id, displayName: users.displayName, username: users.username }).from(users).where(inArray(users.id, userIds))
        : [];
      const userMap = Object.fromEntries(userRows.map(u => [u.id, publicName(u) || `User ${u.id}`]));

      const result = disputes.map(d => ({
        ...d,
        ownerName: d.ownerId ? userMap[d.ownerId] ?? `User ${d.ownerId}` : "Unknown",
        borrowerName: userMap[d.requesterId] ?? `User ${d.requesterId}`,
        itemImage: Array.isArray(d.itemImage) ? d.itemImage[0] : null,
      }));

      res.json(result);
    } catch (err) {
      console.error("Error fetching disputes:", err);
      res.status(500).json({ error: "Failed to fetch disputes" });
    }
  });

  // ── Admin: Resolve a return dispute ──
  app.post("/api/admin/disputes/:requestId/resolve", requireAdmin, csrfProtection, async (req, res) => {
    const requestId = parseInt(req.params.requestId);
    const { decision, adminNote } = req.body as { decision: "owner" | "borrower"; adminNote?: string };
    if (!decision || !["owner", "borrower"].includes(decision)) {
      return res.status(400).json({ error: "decision must be 'owner' or 'borrower'" });
    }
    try {
      const [request] = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(items.id, itemRequests.itemId))
        .where(eq(itemRequests.id, requestId))
        .limit(1);
      if (!request) return res.status(404).json({ error: "Request not found" });
      if (request.item_requests.status !== "DISPUTED") {
        return res.status(400).json({ error: "Request is not in DISPUTED status" });
      }
      // This route only releases the deposit to the borrower. Awarding any of it to the owner is a security
      // claim decision (approved amount, then settlement); a damage report already opened that claim.
      if (decision === "owner") {
        return res.status(409).json({
          error: "Use the claims flow to award the deposit: approve the security claim with an amount, then settle it.",
        });
      }

      if (request.item_requests.depositStatus === "captured") {
        return res.status(409).json({ error: "The deposit was charged when the claim was opened. Resolve the claim from the claims queue to refund it." });
      }
      const ownerId = request.items.ownerId!;
      const borrowerId = request.item_requests.requesterId;
      const terminalClaim = await claimDepositTerminalAction(requestId, "cancel");
      if (terminalClaim.status !== "claimed") {
        return res.status(409).json({ error: terminalClaim.reason });
      }
      if (terminalClaim.request.status !== "DISPUTED") {
        await releaseDepositTerminalClaim(terminalClaim);
        return res.status(409).json({ error: "Dispute changed before it could be resolved" });
      }
      // Release the deposit to the borrower. A failure (or an unknown Stripe outcome) releases the fence so the
      // request can be retried, and flags the claim for manual review; the Stripe key is deterministic.
      const released = await releaseDisputedDepositToBorrower(terminalClaim, stripe as any);
      if (!released.ok) {
        return res.status(released.indeterminate ? 502 : 409).json({
          error: released.indeterminate
            ? "Stripe did not confirm the release. The request was flagged for manual review; retrying is safe."
            : `The deposit could not be released: ${released.reason}. The request was flagged for manual review and can be retried.`,
        });
      }
      // Request -> COMPLETED and any open claim -> rejected (not upheld) in one transaction.
      const finalized = await finalizeDisputeReleaseToBorrower(terminalClaim, req.user?.id ?? null);
      if (!finalized) return res.status(409).json({ error: "Deposit operation was superseded" });
      await db.update(items).set({ isAvailable: true }).where(eq(items.id, request.items.id));
      notifyAvailabilitySubscribers(request.items.id, request.items.name).catch(() => {});
      // Notify both parties
      await notifyReturnDisputeResolved({ borrowerId, ownerId, itemId: request.items.id, itemName: request.items.name, requestId });

      res.json({ success: true, decision });
    } catch (err) {
      console.error("Error resolving dispute:", err);
      res.status(500).json({ error: "Failed to resolve dispute" });
    }
  });

  // Rental payouts that could not be credited to the wallet (the earnings are not in its currency) and wait for an admin to pay them by hand.
  app.get("/api/admin/payouts-needing-review", requireAdmin, async (_req, res) => {
    try {
      const rows = await db
        .select({ id: rentalPayouts.id, userId: rentalPayouts.userId, requestId: rentalPayouts.requestId, netAmount: rentalPayouts.netAmount, paymentCurrency: itemRequests.paymentCurrency, createdAt: rentalPayouts.createdAt })
        .from(rentalPayouts)
        .leftJoin(itemRequests, eq(itemRequests.id, rentalPayouts.requestId))
        .where(eq(rentalPayouts.status, "needs_review"))
        .orderBy(rentalPayouts.id);
      res.json({ payouts: rows });
    } catch (err) {
      console.error("Error listing payouts needing review:", err);
      res.status(500).json({ error: "Failed to list payouts" });
    }
  });

  // Get farming detection stats (admin endpoint)
  app.get("/api/admin/farming-stats", requireAdmin, async (req, res) => {
    
    try {
      // Get recent farming detections
      const detections = await db
        .select()
        .from(farmingDetections)
        .orderBy(desc(farmingDetections.createdAt))
        .limit(50);
      
      // Get active cooldowns
      const activeCooldowns = await db
        .select()
        .from(swapCooldowns)
        .where(gte(swapCooldowns.cooldownUntil, new Date()))
        .orderBy(desc(swapCooldowns.cooldownUntil));
      
      // Statistics
      const riskLevelCounts = detections.reduce((acc, detection) => {
        acc[detection.riskLevel] = (acc[detection.riskLevel] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);
      
      res.json({
        recentDetections: detections,
        activeCooldowns: activeCooldowns,
        statistics: {
          totalDetections: detections.length,
          riskLevelBreakdown: riskLevelCounts,
          activeCooldownCount: activeCooldowns.length
        }
      });
    } catch (error) {
      console.error("Error fetching farming stats:", error);
      res.status(500).json({ error: "Failed to fetch farming statistics" });
    }
  });

  // Confirm item delivery (recipient confirms they received the item)
  app.post("/api/requests/:requestId/confirm-delivery", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }
    // No screen calls this. A handoff is confirmed only by entering the owner's code (verify-pin), so this route no longer confirms anything.
    return res.status(403).json({ code: HANDOFF_PIN_REQUIRED_CODE, error: HANDOFF_PIN_REQUIRED_MESSAGE });

    const requestId = parseInt(req.params.requestId);

    // Get the request
    const [request] = await db
      .select()
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(eq(itemRequests.id, requestId))
      .limit(1);

    if (!request) {
      return res.status(404).send("Request not found");
    }

    // Only the recipient (requester) can confirm delivery
    if (request.item_requests.requesterId !== req.user.id) {
      return res.status(403).send("Only the recipient can confirm delivery");
    }

    // Only accepted requests can have delivery confirmed
    if (request.item_requests.status !== "ACCEPTED") {
      return res.status(400).send("Request must be accepted to confirm delivery");
    }

    // For in-person, delivery confirmation is automatic at handoff (no-op if already confirmed)
    if (request.item_requests.deliveryMethod === "in_person") {
      if (request.item_requests.deliveryConfirmed) {
        return res.json({ 
          success: true, 
          message: "Delivery already confirmed for in-person handoff.",
          request: request.item_requests 
        });
      }
    }

    // Prevent duplicate confirmations
    if (request.item_requests.deliveryConfirmed) {
      return res.status(400).send("Delivery has already been confirmed");
    }

    // Update delivery confirmation
    const [updated] = await db
      .update(itemRequests)
      .set({ 
        deliveryConfirmed: true,
        deliveryConfirmedAt: new Date()
      })
      .where(eq(itemRequests.id, requestId))
      .returning();

    // Create notification for item owner
    await db.insert(notifications).values({
      userId: request.items.ownerId!,
      type: "delivery_confirmed",
      title: "Delivery Confirmed",
      message: `"${request.items.name.length > 20 ? request.items.name.slice(0, 20) + "…" : request.items.name}" delivered successfully.`,
      itemId: request.items.id,
      requestId: requestId,
      isRead: false,
    });

    const depositMessage = "Handoff confirmed. Trust-deposit is active.";

    res.json({ 
      success: true, 
      message: depositMessage,
      request: updated 
    });
  });

  // Create delivery arrangement
  app.post("/api/requests/:requestId/delivery", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const requestId = parseInt(req.params.requestId);
    const { deliveryType, deliveryAddress, deliveryDate, securityDeposit } =
      req.body;

    const deliveryFee = "0.00";

    const [arrangement] = await db
      .insert(deliveryArrangements)
      .values({
        requestId,
        deliveryType,
        deliveryFee,
        deliveryAddress,
        deliveryDate: new Date(deliveryDate),
        securityDeposit,
        depositPaid: false,
        status: "PENDING",
      })
      .returning();

    res.status(201).json(arrangement);
  });

  // Get user reputation
  app.get("/api/users/:userId/reputation", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const userId = parseInt(req.params.userId);
    const [user] = await db
      .select({
        trustScore: users.trustScore,
        reputationLevel: users.reputationLevel,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      return res.status(404).send("User not found");
    }

    // Get recent reputation activities.
    // Known limit: this is the 10 newest score changes that moved the score (0-point rows such as
    // grace-pass warnings are left out), and there is no paging. The score history pages on web and
    // mobile show exactly this list, so a change older than the 10th newest is not reachable from
    // the apps. Raising or paging this needs a client change on both pages.
    const activities = await db
      .select({
        id: reputationActivities.id,
        userId: reputationActivities.userId,
        activityType: reputationActivities.activityType,
        points: reputationActivities.points,
        itemId: reputationActivities.itemId,
        requestId: reputationActivities.requestId,
        description: reputationActivities.description,
        createdAt: reputationActivities.createdAt,
        itemName: items.name,
        requestEndDate: itemRequests.endDate,
      })
      .from(reputationActivities)
      .leftJoin(itemRequests, eq(itemRequests.id, reputationActivities.requestId))
      .leftJoin(
        items,
        or(
          eq(items.id, reputationActivities.itemId),
          eq(items.id, itemRequests.itemId),
        ),
      )
      .where(
        and(
          eq(reputationActivities.userId, userId),
          ne(reputationActivities.points, 0),
        ),
      )
      .orderBy(desc(reputationActivities.createdAt))
      .limit(10);

    const formattedActivities = activities.map((activity) => {
      const activityDate = activity.createdAt ?? new Date();
      const daysLate = activity.requestEndDate
        ? daysOverdueAgainstDueDate(activityDate, activity.requestEndDate, timezoneForRequest())
        : undefined;

      return {
        ...activity,
        description: formatReputationActivityDescription(activity.activityType, {
          itemName: activity.itemName,
          daysLate,
          existingDescription: activity.description,
        }),
      };
    });

    // Get user reviews
    const reviews = await db
      .select({
        id: userReviews.id,
        rating: userReviews.rating,
        comment: userReviews.comment,
        createdAt: userReviews.createdAt,
        reviewer: {
          id: users.id,
          username: users.username,
          handle: users.handle,
          displayName: users.displayName,
          profilePhoto: users.profilePhoto,
        },
      })
      .from(userReviews)
      .innerJoin(users, eq(users.id, userReviews.reviewerId))
      .where(and(eq(userReviews.reviewedUserId, userId), reviewVisibleSql((req.user as any)?.id)))
      .orderBy(desc(userReviews.createdAt))
      .limit(5);

    res.json({
      ...user,
      reputationLevel: trustLevelForScore(user.trustScore ?? 0),
      recentActivities: formattedActivities,
      reviews,
    });
  });

  // Submit a review for a user
  app.post("/api/users/:userId/reviews", requireEmailVerified, async (req: any, res) => {
    const reviewedUserId = parseInt(req.params.userId);
    const { rating, comment, transactionId, feedbackTags } = req.body;

    if (await usersAreBlocked(req.user.id, reviewedUserId)) {
      return res.status(403).json({ error: "You can't review this user." });
    }
    if (rejectDisallowedText(res, { comment })) return;

    // Verify the transaction exists and involves both users
    const [transaction] = await db
      .select()
      .from(itemRequests)
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(
        and(
          eq(itemRequests.id, transactionId),
          or(
            and(
              eq(itemRequests.requesterId, req.user.id),
              eq(items.ownerId, reviewedUserId),
            ),
            and(
              eq(itemRequests.requesterId, reviewedUserId),
              eq(items.ownerId, req.user.id),
            ),
          ),
        ),
      )
      .limit(1);

    if (!transaction) {
      return res.status(400).send("Invalid transaction");
    }

    // Check if user has already reviewed this transaction
    const [existingReview] = await db
      .select()
      .from(userReviews)
      .where(
        and(
          eq(userReviews.reviewerId, req.user.id),
          eq(userReviews.transactionId, transactionId),
        ),
      )
      .limit(1);

    if (existingReview) {
      return res.status(400).send("You have already reviewed this transaction");
    }

    // Validate feedback tags — all recognized tag types
    const validTags = [
      "reliable", "on_time", "as_described", "great_communication", "well_cared",
      "late_return", "issue_reported", "no_show", "item_not_described",
      "generous_giver", "picked_up_promptly", "item_as_described", "fair_exchange",
    ];
    const cleanedTags: string[] = feedbackTags?.filter((tag: string) => validTags.includes(tag)) || [];

    let persistedReview;
    try {
      persistedReview = await persistReviewAtomically(db, async (tx) => {
        // Create the review and apply required reputation changes in one transaction.
        const [review] = await tx
          .insert(userReviews)
          .values({
            reviewerId: req.user.id,
            reviewedUserId,
            rating,
            comment,
            feedbackTags: cleanedTags.length > 0 ? cleanedTags : null,
            transactionId,
          })
          .returning();

        // --- Compute ALL points upfront so the notification and level-up check are accurate ---
        const reviewPoints = rating === 5 ? 5 : rating === 4 ? 3 : 0;
        const POSITIVE_TAG_POINTS: Record<string, number> = { reliable: 1, on_time: 1, as_described: 1 };
        const positiveTagsAwarded = cleanedTags.filter(t => t in POSITIVE_TAG_POINTS);
        const feedbackTagPoints = positiveTagsAwarded.reduce((sum, t) => sum + POSITIVE_TAG_POINTS[t], 0);
        const NEGATIVE_TAG_KEYS = ["late_return", "issue_reported", "no_show", "item_not_described"];
        const negativeTagsSelected = cleanedTags.filter(t => NEGATIVE_TAG_KEYS.includes(t));
        const negativeTagDeduction = negativeTagsSelected.length * -1;
        const totalPoints = reviewPoints + feedbackTagPoints + negativeTagDeduction;

        const [reviewedUserBefore] = await tx
          .select({ trustScore: users.trustScore, reputationLevel: users.reputationLevel })
          .from(users)
          .where(eq(users.id, reviewedUserId))
          .limit(1);
        const oldScore = reviewedUserBefore?.trustScore ?? 0;

        let pairCapHit = false;
        if (reviewPoints + feedbackTagPoints > 0) {
          const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
          const [priorPairReview] = await tx
            .select({ id: userReviews.id })
            .from(userReviews)
            .where(and(
              eq(userReviews.reviewerId, req.user.id),
              eq(userReviews.reviewedUserId, reviewedUserId),
              gte(userReviews.createdAt, ninetyDaysAgo),
              ne(userReviews.id, review.id),
            ))
            .limit(1);
          pairCapHit = Boolean(priorPairReview);
        }

        let levelUp: { name: string; coinsReward: number } | null = null;
        if (totalPoints !== 0 && !pairCapHit) {
          if (reviewPoints > 0) {
            await tx.insert(reputationActivities).values({
              userId: reviewedUserId, activityType: "RECEIVE_REVIEW", points: reviewPoints,
              itemId: transaction.items.id, requestId: transaction.item_requests.id,
              reviewId: review.id,
              description: `Received a ${rating}-star review on "${transaction.items.name}"`,
            });
          }
          if (feedbackTagPoints > 0) {
            await tx.insert(reputationActivities).values({
              userId: reviewedUserId, activityType: "positive_feedback" as any, points: feedbackTagPoints,
              itemId: transaction.items.id, requestId: transaction.item_requests.id,
              reviewId: review.id,
              description: `Received positive feedback on "${transaction.items.name}": ${positiveTagsAwarded.join(", ")}`,
            });
          }
          if (negativeTagDeduction < 0) {
            await tx.insert(reputationActivities).values({
              userId: reviewedUserId, activityType: "low_review_two_star" as any, points: negativeTagDeduction,
              itemId: transaction.items.id, requestId: transaction.item_requests.id,
              reviewId: review.id,
              description: `Received negative feedback on "${transaction.items.name}": ${negativeTagsSelected.join(", ")}`,
            });
          }
          const updatedScore = sql<number>`LEAST(500, GREATEST(0, reputation_score + ${totalPoints}))`;
          await tx.update(users).set({
            trustScore: updatedScore,
            reputationLevel: trustLevelForSqlScore(updatedScore),
          }).where(eq(users.id, reviewedUserId));

          // Pays each level crossed once and sends one combined notice (see grantLevelUpRewards).
          const granted = await grantLevelUpRewards(tx, reviewedUserId, oldScore, Math.min(500, Math.max(0, oldScore + totalPoints)), { reviewId: review.id });
          if (granted) levelUp = { name: granted.name, coinsReward: granted.coinsReward };
        }

        const lowReviewPenaltyResult = await applyRequiredLowReviewPenalty({
          rating,
          cleanedTags,
          applyPenalty: (penaltyRating, negativeTags) =>
            applyLowReviewPenalty(reviewedUserId, review.id, penaltyRating, negativeTags, tx),
        });

        const stars = '★'.repeat(rating) + '☆'.repeat(5 - rating);
        const breakdownParts: string[] = [];
        if (reviewPoints > 0) breakdownParts.push(`${rating}★ review +${reviewPoints}`);
        positiveTagsAwarded.forEach(t => breakdownParts.push(`${t.replace(/_/g, ' ')} +1`));
        negativeTagsSelected.forEach(t => breakdownParts.push(`${t.replace(/_/g, ' ')} −1`));
        const effectivePoints = pairCapHit ? 0 : totalPoints;
        const trustTitle = effectivePoints > 0
          ? `New ${rating}-star review (+${effectivePoints} trust)`
          : effectivePoints < 0
            ? `New ${rating}-star review (${effectivePoints} trust)`
            : `New ${rating}-star review`;
        const reviewerName = publicName(req.user) || "A ShareSwap member";
        const reviewLine = comment
          ? `${reviewerName} ${stars}: "${comment.slice(0, 60)}${comment.length > 60 ? '…' : ''}"`
          : `${reviewerName} left you a ${rating}-star review ${stars}`;
        const breakdownLine = !pairCapHit && breakdownParts.length > 0 ? `\n${breakdownParts.join(', ')}` : '';
        const [reviewNotif] = await tx.insert(notifications).values({
          userId: reviewedUserId, type: "new_review_received", title: trustTitle,
          message: `${reviewLine}${breakdownLine}`, isRead: false, reviewId: review.id,
        }).returning();

        await checkReviewAchievements(req.user.id, "reviewer", review.id, tx);
        await checkReviewAchievements(reviewedUserId, "recipient", review.id, tx);
        return {
          review, reviewPoints, feedbackTagPoints, negativeTagDeduction, positiveTagsAwarded,
          negativeTagsSelected, totalPoints, pairCapHit, levelUp, lowReviewPenaltyResult, reviewNotif,
        };
      });
    } catch (error) {
      if (isDuplicateReviewSubmission(error)) {
        return res.status(400).send("You have already reviewed this transaction");
      }
      throw error;
    }

    const {
      review,
      reviewPoints,
      feedbackTagPoints,
      negativeTagDeduction,
      positiveTagsAwarded,
      negativeTagsSelected,
      totalPoints,
      pairCapHit,
      levelUp,
      lowReviewPenaltyResult,
      reviewNotif,
    } = persistedReview;

    const selectedNegativeTags = cleanedTags.filter((tag) => ["late_return", "issue_reported"].includes(tag));

    await runNonCriticalReviewSideEffect("review notification delivery", async () => {
      sendFrame(reviewedUserId, { type: "new_notification", notification: reviewNotif });
    });

    if (lowReviewPenaltyResult?.wasGracePass) {
      console.log(`⚠️ Grace pass issued to user ${reviewedUserId} for ${rating}-star review with tags: ${selectedNegativeTags.join(", ")}`);
    } else if (lowReviewPenaltyResult?.applied) {
      const deduction = rating === 1 ? 10 : 5;
      console.log(`🚨 Low-review penalty applied to user ${reviewedUserId}: ${rating}-star, tags: ${selectedNegativeTags.join(", ")}, deduction: -${deduction}`);
    }

    console.log(`✅ Review processed: ${reviewPoints} stars + ${feedbackTagPoints} pos tags + ${negativeTagDeduction} neg tags = ${totalPoints} total for user ${reviewedUserId}`);

    res.status(201).json(review);
  });

  // Get public user profile by username
  app.get("/api/users/username/:username", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const username = req.params.username;
    // Look up by username (email) first, then fall back to handle
    let [user] = await db
      .select({
        id: users.id,
        username: users.username,
        handle: users.handle,
        displayName: users.displayName,
        isVerified: users.isVerified,
        trustScore: users.trustScore,
        reputationLevel: users.reputationLevel,
        isPremium: users.isPremium,
        profilePhoto: users.profilePhoto,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);

    // Fall back to handle lookup (for clean URLs like /profile/T3H3R5)
    if (!user) {
      [user] = await db
        .select({
          id: users.id,
          username: users.username,
          handle: users.handle,
          displayName: users.displayName,
          isVerified: users.isVerified,
          trustScore: users.trustScore,
          reputationLevel: users.reputationLevel,
          isPremium: users.isPremium,
          profilePhoto: users.profilePhoto,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.handle, username))
        .limit(1);
    }

    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    // Add lastActiveAt to username lookup
    let userWithActive: typeof user & { lastActiveAt?: Date | null } = user as any;
    const [activeRow] = await db
      .select({ lastActiveAt: users.lastActiveAt })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    userWithActive = { ...user, lastActiveAt: activeRow?.lastActiveAt ?? null };

    // Get review statistics
    const reviews = await db
      .select({
        rating: userReviews.rating,
      })
      .from(userReviews)
      .where(and(eq(userReviews.reviewedUserId, user.id), reviewVisibleSql((req.user as any)?.id)));

    const averageRating = reviews.length > 0
      ? reviews.reduce((sum, r) => sum + (r.rating || 0), 0) / reviews.length
      : 0;

    const reviewCount = reviews.length;

    const [activeStatus, responseTime, completedSharesResult] = await Promise.all([
      computeActiveStatusFromDb(user.id, userWithActive.lastActiveAt ?? null),
      computeResponseTime(user.id),
      db.select({ count: sql<number>`count(*)` })
        .from(itemRequests)
        .innerJoin(items, eq(itemRequests.itemId, items.id))
        .where(and(
          or(eq(itemRequests.requesterId, user.id), sql`${items.ownerId} = ${user.id}`),
          or(eq(itemRequests.status, 'COMPLETED'), eq(itemRequests.status, 'COMPLETED_EARLY'))
        )),
    ]);

    const completedShares = Number(completedSharesResult[0]?.count ?? 0);

    res.json({
      ...userWithActive,
      averageRating: Math.round(averageRating * 10) / 10,
      reviewCount,
      completedShares,
      activeStatus,
      responseTime,
      trustScore: userWithActive.trustScore ?? 0,
    });
  });

  // Get user's shared items by username
  app.get("/api/users/username/:username/items", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const username = req.params.username;
    
    // Find the user by username or handle
    let [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (!user) {
      [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.handle, username))
        .limit(1);
    }

    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    // Get user's items
    const userItems = await db.query.items.findMany({
      where: eq(items.ownerId, user.id),
      orderBy: desc(items.createdAt),
      with: {
        owner: {
          columns: {
            id: true,
            username: true,
            handle: true,
            isVerified: true,
            reputationLevel: true,
          }
        }
      }
    });

    res.json(userItems);
  });

  // Get user's reviews by username
  app.get("/api/users/username/:username/reviews", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const username = req.params.username;
    
    // Find the user by username or handle
    let [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (!user) {
      [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.handle, username))
        .limit(1);
    }

    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    // Get user reviews with reviewer info
    const reviews = await db
      .select({
        id: userReviews.id,
        rating: userReviews.rating,
        comment: userReviews.comment,
        createdAt: userReviews.createdAt,
        reviewer: {
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          profilePhoto: users.profilePhoto,
          handle: users.handle,
          isVerified: users.isVerified,
          reputationLevel: users.reputationLevel,
        },
      })
      .from(userReviews)
      .innerJoin(users, eq(users.id, userReviews.reviewerId))
      .where(and(eq(userReviews.reviewedUserId, user.id), reviewVisibleSql((req.user as any)?.id)))
      .orderBy(desc(userReviews.createdAt));

    res.json(reviews);
  });


  // Get user earned achievements/badges by username
  app.get("/api/users/username/:username/achievements", async (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    const username = req.params.username;
    let [targetUser] = await db.select({ id: users.id }).from(users).where(eq(users.username, username)).limit(1);
    if (!targetUser) {
      [targetUser] = await db.select({ id: users.id }).from(users).where(eq(users.handle, username)).limit(1);
    }
    if (!targetUser) return res.status(404).json({ error: "User not found" });
    const earned = await db
      .select({
        id: achievements.id,
        name: achievements.name,
        description: achievements.description,
        badgeIcon: achievements.badgeIcon,
        badgeColor: achievements.badgeColor,
        category: achievements.category,
        earnedAt: userAchievements.earnedAt,
      })
      .from(userAchievements)
      .innerJoin(achievements, eq(userAchievements.achievementId, achievements.id))
      .where(and(eq(userAchievements.userId, targetUser.id), eq(userAchievements.isCompleted, true)))
      .orderBy(asc(userAchievements.earnedAt));
    res.json(earned);
  });

  app.get("/api/delivery-arrangements", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    const arrangements = await db
      .select({
        id: deliveryArrangements.id,
        requestId: deliveryArrangements.requestId,
        deliveryType: deliveryArrangements.deliveryType,
        deliveryFee: deliveryArrangements.deliveryFee,
        deliveryAddress: deliveryArrangements.deliveryAddress,
        deliveryDate: deliveryArrangements.deliveryDate,
        returnDate: deliveryArrangements.returnDate,
        securityDeposit: deliveryArrangements.securityDeposit,
        depositPaid: deliveryArrangements.depositPaid,
        status: deliveryArrangements.status,
        qrCodeData: deliveryArrangements.qrCodeData,
        specialInstructions: deliveryArrangements.specialInstructions,
        riskAccepted: deliveryArrangements.riskAccepted,
        createdAt: deliveryArrangements.createdAt,
        itemId: items.id,
        itemName: items.name,
        itemPhotos: items.photos,
      })
      .from(deliveryArrangements)
      .innerJoin(
        itemRequests,
        eq(itemRequests.id, deliveryArrangements.requestId),
      )
      .innerJoin(items, eq(items.id, itemRequests.itemId))
      .where(
        or(
          eq(items.ownerId, req.user.id),
          eq(itemRequests.requesterId, req.user.id),
        ),
      )
      .orderBy(desc(deliveryArrangements.deliveryDate));

    // Transform the data to match the expected frontend interface
    const transformedArrangements = arrangements.map(arr => ({
      id: arr.id,
      requestId: arr.requestId,
      deliveryType: arr.deliveryType,
      deliveryFee: arr.deliveryFee,
      deliveryAddress: arr.deliveryAddress,
      deliveryDate: arr.deliveryDate,
      returnDate: arr.returnDate,
      securityDeposit: arr.securityDeposit,
      depositPaid: arr.depositPaid,
      status: arr.status,
      qrCodeData: arr.qrCodeData,
      specialInstructions: arr.specialInstructions,
      riskAccepted: arr.riskAccepted,
      createdAt: arr.createdAt,
      request: {
        id: arr.requestId,
        item: {
          id: arr.itemId,
          name: arr.itemName,
          photos: arr.itemPhotos,
        }
      }
    }));

    res.json(transformedArrangements);
  });

  // Games API routes
  app.get("/api/games", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const games = await db
        .select()
        .from(sponsoredGames)
        .where(eq(sponsoredGames.isActive, true))
        .orderBy(desc(sponsoredGames.createdAt));

      res.json(games);
    } catch (error) {
      console.error("Error fetching games:", error);
      res.status(500).json({ error: "Failed to fetch games" });
    }
  });

  app.get("/api/game-sessions", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const sessions = await db
        .select({
          id: gameSessions.id,
          gameId: gameSessions.gameId,
          startedAt: gameSessions.startedAt,
          completedAt: gameSessions.completedAt,
          score: gameSessions.score,
          rewardAmount: gameSessions.rewardAmount,
          status: gameSessions.status,
          gameName: sponsoredGames.name,
          gameDescription: sponsoredGames.description,
          gameImageUrl: sponsoredGames.imageUrl,
          gameSponsorName: sponsoredGames.sponsorName,
        })
        .from(gameSessions)
        .innerJoin(sponsoredGames, eq(sponsoredGames.id, gameSessions.gameId))
        .where(eq(gameSessions.userId, req.user.id))
        .orderBy(desc(gameSessions.startedAt));

      // Transform data to match frontend interface
      const transformedSessions = sessions.map(session => ({
        id: session.id,
        gameId: session.gameId,
        startedAt: session.startedAt,
        completedAt: session.completedAt,
        score: session.score,
        rewardAmount: session.rewardAmount,
        status: session.status,
        game: {
          id: session.gameId,
          name: session.gameName,
          description: session.gameDescription,
          imageUrl: session.gameImageUrl,
          sponsorName: session.gameSponsorName,
        }
      }));

      res.json(transformedSessions);
    } catch (error) {
      console.error("Error fetching game sessions:", error);
      res.status(500).json({ error: "Failed to fetch game sessions" });
    }
  });

  app.post("/api/game-sessions", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const { gameId } = req.body;

      if (!gameId) {
        return res.status(400).json({ error: "Game ID is required" });
      }

      // Verify game exists and is active
      const [game] = await db
        .select()
        .from(sponsoredGames)
        .where(and(eq(sponsoredGames.id, gameId), eq(sponsoredGames.isActive, true)))
        .limit(1);

      if (!game) {
        return res.status(404).json({ error: "Game not found or inactive" });
      }

      const [session] = await db
        .insert(gameSessions)
        .values({
          userId: req.user.id,
          gameId,
          status: 'started',
        })
        .returning();

      res.status(201).json(session);
    } catch (error) {
      console.error("Error creating game session:", error);
      res.status(500).json({ error: "Failed to create game session" });
    }
  });

  app.patch("/api/game-sessions/:sessionId", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.sendStatus(401);
    }

    try {
      const sessionId = parseInt(req.params.sessionId);
      const { status, score, completedAt } = req.body;

      // Verify session belongs to user
      const [existingSession] = await db
        .select()
        .from(gameSessions)
        .where(and(eq(gameSessions.id, sessionId), eq(gameSessions.userId, req.user.id)))
        .limit(1);

      if (!existingSession) {
        return res.status(404).json({ error: "Game session not found" });
      }

      // Get game details for reward calculation
      const [game] = await db
        .select()
        .from(sponsoredGames)
        .where(eq(sponsoredGames.id, existingSession.gameId))
        .limit(1);

      let rewardAmount = "0.00";
      
      if (status === 'completed' && game) {
        rewardAmount = game.rewardAmount;
        
        // Award ShareCoins to user
        await db
          .update(users)
          .set({
            shareCoins: sql`${users.shareCoins} + ${rewardAmount}`
          })
          .where(eq(users.id, req.user.id));

        // Record transaction
        await db
          .insert(shareCoinsTransactions)
          .values({
            userId: req.user.id,
            amount: rewardAmount,
            description: `Game reward: ${game.name}`,
            transactionType: 'game_reward',
          });
      }

      const [updatedSession] = await db
        .update(gameSessions)
        .set({
          status,
          score,
          completedAt: completedAt ? new Date(completedAt) : null,
          rewardAmount: status === 'completed' ? rewardAmount : null,
        })
        .where(eq(gameSessions.id, sessionId))
        .returning();

      res.json(updatedSession);
    } catch (error) {
      console.error("Error updating game session:", error);
      res.status(500).json({ error: "Failed to update game session" });
    }
  });

  // New features routes handled by simplified routes

  const httpServer = createServer(app);

  // Security: Helper function to parse and validate session from WebSocket request
  async function validateWebSocketSession(req: any): Promise<number | null> {
    return new Promise((resolve) => {
      // Parse cookies manually from the request
      const cookieHeader = req.headers.cookie;
      if (!cookieHeader) {
        console.log("No cookie header found in WebSocket request");
        return resolve(null);
      }

      // Extract session ID from cookie
      const cookies = cookieHeader.split(';').reduce((acc: any, cookie: string) => {
        const [key, value] = cookie.trim().split('=');
        acc[key] = value;
        return acc;
      }, {});

      const sessionId = cookies['shareswap.sid'];
      if (!sessionId) {
        console.log("No session cookie found");
        return resolve(null);
      }

      // Decode session ID (remove 's:' prefix and signature)
      const decodedSessionId = decodeURIComponent(sessionId).split('.')[0].substring(2);
      
      // Validate session in the store
      store.get(decodedSessionId, (err, session) => {
        if (err) {
          console.error("Error validating WebSocket session:", err);
          return resolve(null);
        }
        
        if (!session || !session.passport || !session.passport.user) {
          console.log("Invalid or expired session");
          return resolve(null);
        }
        
        const userId = session.passport.user;
        console.log("WebSocket session validated for user:", userId);
        resolve(userId);
      });
    });
  }

  // Simplified WebSocket server configuration
  const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws/chat",
    verifyClient: (info, callback) => {
      // Skip verification for Vite HMR
      if (info.req.headers["sec-websocket-protocol"] === "vite-hmr") {
        return callback(true);
      }
      
      // Allow connection - we'll authenticate during the connection handler
      callback(true);
    },
  });

  // Catch WebSocket server-level errors so they do not crash the process
  wss.on("error", (err: Error) => {
    console.error("[WSS] WebSocket server error (non-fatal):", err.message);
  });

  wss.on("connection", async (ws: WebSocket, req: any) => {
    console.log("New WebSocket connection established");
    
    // Security: Validate session immediately on connection
    const userId = await validateWebSocketSession(req);
    
    if (!userId) {
      console.log("WebSocket connection rejected: Invalid or missing session");
      ws.send(JSON.stringify({
        type: "auth_error",
        message: "Authentication failed - please log in"
      }));
      ws.close(1008, "Unauthorized");
      return;
    }
    
    const [wsUser] = await db.select({ accountStatus: users.accountStatus }).from(users).where(eq(users.id, userId)).limit(1);
    if (!wsUser || accountIsBlocked(wsUser)) {
      ws.send(JSON.stringify({ type: "auth_error", message: "Authentication failed - please log in" }));
      ws.close(1008, "Unauthorized");
      return;
    }

    console.log(`✅ WebSocket authenticated for user ${userId}`);
    connectedClients.set(userId, ws);
    
    // Send authentication success
    ws.send(JSON.stringify({
      type: "auth_success",
      message: "Authenticated successfully",
      userId
    }));

    ws.on("message", async (message: string) => {
      try {
        const data = JSON.parse(message.toString());
        console.log("Received message from user:", userId, "data:", data);

        // No need for authenticate message type anymore - authentication happens on connection
        if (data.type === "authenticate") {
          ws.send(JSON.stringify({
            type: "auth_success",
            message: "Already authenticated",
            userId
          }));
          return;
        }

        // new_message is now handled exclusively via HTTP POST /api/messages
        // (which saves to DB and pushes the WS notification to the receiver).
        // Receiving a new_message frame here would be a duplicate — ignore it.
        if (data.type === "new_message") {
          // no-op: persistence and real-time delivery are handled by the HTTP route
        }
      } catch (error) {
        console.error("Error processing WebSocket message:", error);
      }
    });

    ws.on("close", () => {
      console.log("WebSocket connection closed for user:", userId);
      if (userId) connectedClients.delete(userId);
    });

    ws.on("error", (error) => {
      console.error("WebSocket error for user:", userId, error);
      if (userId) connectedClients.delete(userId);
    });
  });

  // Account Deactivation endpoint
  app.post("/api/account/change-password", csrfProtection, async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    const userId = (req.user as any).id;
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: "Current and new password are required" });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ message: "New password must be at least 8 characters" });
    }
    const [user] = await db.select().from(users).where(eq(users.id, userId));
    if (!user) return res.status(404).json({ message: "User not found" });
    if (!user.password) {
      return res.status(400).json({ message: "Password login is not enabled for this account" });
    }
    const valid = await comparePasswords(currentPassword, user.password);
    if (!valid) return res.status(400).json({ message: "Current password is incorrect" });
    const hashed = await hashPassword(newPassword);
    await db.update(users).set({ password: hashed }).where(eq(users.id, userId));
    res.json({ message: "Password updated successfully" });
  });

  // POST /api/account/change-email
  // Body: { newEmail, currentPassword }
  // Only available to local (email/password) accounts. Requires current password.
  app.post("/api/account/change-email", csrfProtection, async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    const userId = (req.user as any).id;
    const { newEmail, currentPassword } = req.body;

    if (!newEmail || typeof newEmail !== "string") {
      return res.status(400).json({ message: "New email is required" });
    }
    if (!currentPassword || typeof currentPassword !== "string") {
      return res.status(400).json({ message: "Current password is required" });
    }

    // Basic email format check
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(newEmail.trim())) {
      return res.status(400).json({ message: "Invalid email address" });
    }

    const [user] = await db.select().from(users).where(eq(users.id, userId));
    if (!user) return res.status(404).json({ message: "User not found" });

    // Google/OAuth users have no local password — they cannot use this endpoint
    if (user.authProvider && user.authProvider !== "local") {
      return res.status(403).json({ message: "Email change is not available for accounts using social login" });
    }

    if (!user.password) {
      return res.status(400).json({ message: "Password login is not enabled for this account" });
    }

    const valid = await comparePasswords(currentPassword, user.password);
    if (!valid) return res.status(401).json({ message: "Current password is incorrect" });

    const trimmedEmail = newEmail.trim().toLowerCase();

    // The canonical login address for local accounts is stored in `username`.
    // `email` may or may not be populated (older accounts may only have username).
    // Check against both to avoid a same-address change or a duplicate conflict.
    const currentEmail = (user.email || user.username || "").toLowerCase();

    // Reject if new email is the same as current
    if (trimmedEmail === currentEmail) {
      return res.status(400).json({ message: "New email is the same as your current email" });
    }

    // Case-insensitive uniqueness check across both username and email columns so
    // legacy accounts (email only in username) and modern accounts (email in both)
    // are both caught. Exclude the current user's own row.
    const [existingByUsername] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(ilike(users.username, trimmedEmail), ne(users.id, userId)))
      .limit(1);
    const [existingByEmail] = !existingByUsername
      ? await db
          .select({ id: users.id })
          .from(users)
          .where(and(ilike(users.email, trimmedEmail), ne(users.id, userId)))
          .limit(1)
      : [existingByUsername];

    if (existingByUsername || existingByEmail) {
      return res.status(409).json({ message: "That email address is already in use" });
    }

    // Generate a fresh verification token for the new address
    const emailVerificationToken = randomBytes(32).toString("hex");
    const emailVerificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    // Store the new email as PENDING — it will only be applied after the user
    // clicks the confirmation link sent to the new address.
    // The current email / username remain unchanged until then.
    await db
      .update(users)
      .set({
        pendingEmail: trimmedEmail,
        emailVerificationToken,
        emailVerificationExpires,
      })
      .where(eq(users.id, userId));

    const oldEmail = user.email || user.username;

    // Send confirmation link to the NEW address (non-blocking)
    sendEmailChangeVerificationEmail(
      trimmedEmail,
      emailVerificationToken,
      user.displayName || undefined,
    ).catch((err) => {
      console.error("[Auth] Failed to send email-change verification email:", err);
    });

    // Send security alert to the OLD address (non-blocking)
    if (oldEmail) {
      sendEmailChangeAlertEmail(
        oldEmail,
        trimmedEmail,
        user.displayName || undefined,
      ).catch((err) => {
        console.error("[Auth] Failed to send email-change alert to old address:", err);
      });
    }

    console.log(`[Auth] Email change requested for user ${userId}: pending ${trimmedEmail}; verification sent`);
    res.json({ message: "Check your new inbox to confirm the change. Your current email stays active until you confirm." });
  });

  app.post("/api/account/deactivate", csrfProtection, async (req, res) => {
    if (!req.user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    
    const { confirmDeactivation } = req.body;
    if (!confirmDeactivation) {
      return res.status(400).json({ message: "Confirmation required" });
    }
    
    try {
      const userId = req.user.id;
      if ((req.user as any).accountStatus === "pending_deletion") {
        return res.status(409).json({ message: "Cancel the deletion of your account first." });
      }
      
      // Check for active transactions (pending requests) - user is requester or owns the item
      const activeRequests = await db
        .select()
        .from(itemRequests)
        .innerJoin(items, eq(itemRequests.itemId, items.id))
        .where(
          and(
            or(
              eq(itemRequests.requesterId, userId),
              eq(items.ownerId, userId)
            ),
            or(
              eq(itemRequests.status, 'PENDING'),
              eq(itemRequests.status, 'ACCEPTED')
            )
          )
        )
        .limit(1);
      
      if (activeRequests.length > 0) {
        return res.status(400).json({ 
          message: "Cannot deactivate account with active transactions. Please complete or cancel pending requests first."
        });
      }
      
      // Deactivate user account
      await db
        .update(users)
        .set({
          accountStatus: 'deactivated',
          deactivatedAt: new Date(),
        } as any)
        .where(eq(users.id, userId));
      
      // Archive all user items (mark as unavailable)
      await db
        .update(items)
        .set({ isAvailable: false })
        .where(eq(items.ownerId, userId));
      
      // Log the user out
      req.logout((err) => {
        if (err) {
          console.error("Logout error during deactivation:", err);
        }
        res.json({ 
          message: "Account deactivated successfully",
          status: "deactivated"
        });
      });
    } catch (error) {
      console.error("Account deactivation error:", error);
      res.status(500).json({ message: "Failed to deactivate account" });
    }
  });

  // Read-only: whether the account could be deleted now, and what stands in the way.
  app.get("/api/account/deletion-eligibility", async (req, res) => {
    if (!req.user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    try {
      res.set("Cache-Control", "no-store");
      return res.json(await getDeletionEligibility(req.user.id));
    } catch (error) {
      console.error("Deletion eligibility error:", error);
      return res.status(500).json({ message: "Failed to check whether the account can be deleted" });
    }
  });

  const deletionDeps = (): DeletionDeps => ({
    now: options.now,
    stripeCleanup: createStripeCleanup(async () => (await getUncachableStripeClient()) as unknown as StripeCleanupClient),
    appleCleanup: createAppleCleanup(),
    revenueCatCleanup: createRevenueCatCleanup(),
    deleteConnectAccount: createConnectDeleter(async () => (await getUncachableStripeClient()) as unknown as StripeCleanupClient),
    persona: createPersonaClient(),
    ...options.accountDeletion,
  });
  const sendDeletionError = (res: import("express").Response, error: unknown, fallback: string) => {
    if (error instanceof DeletionError) {
      return res.status(error.status).json({ code: error.code, message: error.message, blockers: error.blockers });
    }
    console.error("Account deletion error:", error);
    return res.status(500).json({ message: fallback });
  };

  // Starts the grace period (14 days). The account stays usable, so a small balance can still be withdrawn.
  app.post("/api/account/deletion/request", csrfProtection, async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    try {
      const state = await requestDeletion(req.user.id, { acknowledgeForfeit: req.body?.acknowledgeForfeit === true }, deletionDeps());
      return res.json(state);
    } catch (error) {
      return sendDeletionError(res, error, "Failed to request the deletion of the account");
    }
  });

  app.post("/api/account/deletion/cancel", csrfProtection, async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    try {
      return res.json(await cancelDeletion(req.user.id));
    } catch (error) {
      return sendDeletionError(res, error, "Failed to cancel the deletion of the account");
    }
  });

  // Deletes the account now instead of waiting out the grace period. Needs an explicit confirmation in the body.
  app.post("/api/account/deletion/confirm", csrfProtection, async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    if (req.body?.confirmDeletion !== true) return res.status(400).json({ code: "confirmation_required", message: "Confirmation required" });
    try {
      const result = await finalizeDeletion(req.user.id, deletionDeps());
      return req.logout((logoutError) => {
        if (logoutError) console.error("Logout error after account deletion:", logoutError);
        res.json({ status: "deleted", ...result });
      });
    } catch (error) {
      return sendDeletionError(res, error, "Failed to delete the account");
    }
  });

  // Get account status
  app.get("/api/account/status", async (req, res) => {
    if (!req.user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    
    try {
      const [user] = await db
        .select({
          accountStatus: users.accountStatus,
          deactivatedAt: users.deactivatedAt,
          deletionRequestedAt: users.deletionRequestedAt,
        } as any)
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);
      
      const requestedAt = (user as any)?.deletionRequestedAt as Date | null | undefined;
      const scheduled = (user as any)?.accountStatus === "pending_deletion" && requestedAt ? deletionScheduledFor(new Date(requestedAt)) : null;
      res.json({ ...(user || { accountStatus: 'active' }), deletionScheduledFor: scheduled });
    } catch (error) {
      console.error("Account status error:", error);
      res.status(500).json({ message: "Failed to get account status" });
    }
  });

  // ===== SUBSCRIPTION ROUTES =====

  // Get current subscription status
  app.get("/api/subscription/status", async (req: any, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    try {
      const [user] = await db
        .select({
          subscriptionTier: users.subscriptionTier,
          stripeSubscriptionId: users.stripeSubscriptionId,
          stripeSubscriptionStatus: users.stripeSubscriptionStatus,
          monthlyBorrowCount: users.monthlyBorrowCount,
          monthlyBorrowResetAt: users.monthlyBorrowResetAt,
          proDeliveryCount: users.proDeliveryCount,
          proDeliveryResetAt: users.proDeliveryResetAt,
        } as any)
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);
      if (!user) return res.json({ subscriptionTier: 'free' });
      // Stripe is the record of the plan: a stored tier or subscription id that disagrees is corrected here (and
      // logged), which also covers changes made in the billing portal where no webhook reaches this server. If
      // Stripe cannot be reached the stored values stand. Also reports a downgrade waiting for the period end.
      let synced = null;
      try {
        synced = await syncSubscriptionWithStripe(await getUncachableStripeClient(), dbUpgradeStore, req.user.id);
      } catch {
        synced = null;
      }
      // The plan is the best of Stripe and the member's store subscription; a Stripe plan and a store plan together are
      // reconciled here too (the web one is set to end at its period end).
      await refreshStoreSubscription(req.user.id, options.revenueCat);
      const plan = await reconcileMember(req.user.id);
      const iap = plan?.record.iap ?? null;
      const onStore = plan?.source === "apple" || plan?.source === "google";
      return res.json({
        ...user,
        // The borrows used in the current 30-day window and the day it ends (not the stored window start).
        ...borrowAllowanceView((user as any).monthlyBorrowCount, (user as any).monthlyBorrowResetAt),
        ...(synced && {
          stripeSubscriptionId: synced.stripeSubscriptionId,
          stripeSubscriptionStatus: synced.stripeSubscriptionStatus,
        }),
        ...(plan && { subscriptionTier: plan.tier }),
        // Where the plan is paid for: "stripe" (web), "apple", "google", or null on Free. The app shows the matching manage button.
        source: plan?.source ?? null,
        store: onStore && iap ? iap.store : null,
        storeExpiresAt: onStore && iap?.entitlementExpiresAt ? iap.entitlementExpiresAt.toISOString() : null,
        storeWillRenew: onStore && iap ? iap.willRenew : null,
        storeBillingIssue: onStore && iap ? iap.billingIssue : null,
        currentPeriodEnd: onStore && iap?.entitlementExpiresAt ? iap.entitlementExpiresAt.toISOString() : synced?.currentPeriodEnd ?? null,
        pendingPlanChange: onStore ? null : synced?.pendingPlanChange ?? null,
        // What the plan screens show: whether Pro can be bought, and the Free card's rental fee line.
        proAvailable: PRO_PLAN_AVAILABLE,
        rentalFeeNote: freePlanRentalFeeNote(),
      });
    } catch (error) {
      console.error("Subscription status error:", error);
      res.status(500).json({ message: "Failed to get subscription status" });
    }
  });

  // Create Stripe Checkout session for subscription
  app.post("/api/subscription/checkout", requireEmailVerified, async (req: any, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    const { tier, successUrl, cancelUrl } = req.body;
    if (!tier || !['member', 'pro'].includes(tier)) {
      return res.status(400).json({ message: "Invalid tier. Must be 'member' or 'pro'" });
    }
    const proBlocked = proPlanBlocked(tier);
    if (proBlocked) return res.status(proBlocked.status).json(proBlocked.body);
    try {
      const byStore = await stripeBlockedByStore(req.user.id);
      if (byStore) return res.status(byStore.status).json(byStore.body);
      const stripe = await getUncachableStripeClient();

      const [userRecord] = await db
        .select({ stripeCustomerId: users.stripeCustomerId, email: users.email, fullName: users.fullName })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      // A stored customer that is gone from this Stripe account, deleted, or locked to another currency
      // would fail the session; replace it with a fresh one.
      const { customerId, created } = await ensureUsableCustomer(stripe, userRecord?.stripeCustomerId, {
        email: userRecord?.email || undefined,
        name: userRecord?.fullName || undefined,
        metadata: { userId: String(req.user.id) },
      });
      if (created) {
        await db.update(users).set({ stripeCustomerId: customerId }).where(eq(users.id, req.user.id));
      }

      // Find active Stripe price by tier metadata
      const products = await stripe.products.search({
        query: `metadata['tier']:'${tier}' AND metadata['app']:'shareswap'`,
      });
      if (!products.data.length) {
        return res.status(404).json({ message: "Subscription plan not found. Please contact support." });
      }
      // Subscriptions are sold in the platform currency. Until a Price in that currency exists on the product,
      // fall back to its other active Price so checkout keeps working, and say so in the log.
      let prices = await stripe.prices.list({ product: products.data[0].id, active: true, currency: PLATFORM_CURRENCY, limit: 1 });
      if (!prices.data.length) {
        prices = await stripe.prices.list({ product: products.data[0].id, active: true, limit: 1 });
        if (prices.data.length) {
          console.warn(`[subscription] no active ${PLATFORM_CURRENCY.toUpperCase()} Price on the ${tier} product; checking out with ${prices.data[0].id} (${prices.data[0].currency})`);
        }
      }
      if (!prices.data.length) {
        return res.status(404).json({ message: "Price not found for this plan." });
      }
      const priceId = prices.data[0].id;

      const proto = req.headers['x-forwarded-proto'] || req.protocol;
      const host = req.headers['x-forwarded-host'] || req.get('host');
      const baseUrl = `${proto}://${host}`;

      const session = await stripe.checkout.sessions.create({
        customer: customerId,
        payment_method_types: ['card'],
        mode: 'subscription',
        line_items: [{ price: priceId, quantity: 1 }],
        // Stripe only takes http(s); app links are bounced through /api/subscription/return.
        success_url: stripeReturnUrl({ clientUrl: successUrl, result: "success", baseUrl, fallback: `${baseUrl}/profile?sub_success=true&session_id={CHECKOUT_SESSION_ID}` }),
        cancel_url: stripeReturnUrl({ clientUrl: cancelUrl, result: "canceled", baseUrl, fallback: `${baseUrl}/profile?sub_canceled=true` }),
        metadata: { userId: String(req.user.id), tier },
      });

      res.json({ url: session.url });
    } catch (error) {
      const stripeErr = error as { type?: string; code?: string; message?: string; param?: string; statusCode?: number };
      console.error("Checkout session error:", {
        type: stripeErr?.type,
        code: stripeErr?.code,
        param: stripeErr?.param,
        statusCode: stripeErr?.statusCode,
        message: stripeErr?.message,
        successUrl: successUrl ?? null,
        cancelUrl: cancelUrl ?? null,
      });
      res.status(500).json({ message: "Failed to create checkout session" });
    }
  });

  // Bounce page Stripe returns to; hands the browser back to the app (no auth: the browser has no app session).
  app.get("/api/subscription/return", subscriptionReturnHandler());

  // Confirm a completed Checkout session straight from Stripe so the new plan shows without waiting for the webhook
  app.post("/api/subscription/confirm", requireEmailVerified, async (req: any, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    try {
      const stripe = await getUncachableStripeClient();
      const outcome = req.body?.subscriptionId
        ? await confirmSubscriptionPayment(stripe, dbUpgradeStore, req.user.id, req.body.subscriptionId)
        : await confirmCheckoutSession(stripe, dbConfirmStore, req.user.id, req.body?.sessionId);
      res.status(outcome.status).json(outcome.body);
    } catch (error) {
      console.error("Subscription confirm error:", error);
      res.status(500).json({ message: "Failed to confirm subscription" });
    }
  });

  // "Keep Pro": drop a downgrade that is waiting for the end of the period
  app.post("/api/subscription/keep-plan", requireEmailVerified, async (req: any, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    try {
      const outcome = await keepCurrentPlan(await getUncachableStripeClient(), dbUpgradeStore, req.user.id);
      return res.status(outcome.status).json(outcome.body);
    } catch (error) {
      console.error("Keep plan error:", (error as Error)?.message);
      return res.status(500).json({ message: "Failed to keep your plan" });
    }
  });

  // What choosing a plan would charge and when it starts, for the mobile confirm sheet
  app.get("/api/subscription/preview", requireEmailVerified, async (req: any, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    const proBlocked = proPlanBlocked(req.query?.tier);
    if (proBlocked) return res.status(proBlocked.status).json(proBlocked.body);
    try {
      const stripe = await getUncachableStripeClient();
      const outcome = await previewPlanChange({ stripe, store: dbUpgradeStore }, req.user.id, req.query?.tier);
      return res.status(outcome.status).json(outcome.body);
    } catch (error) {
      console.error(`Subscription preview error: ${stripeErrorDetails(error)}`);
      return res.status(500).json({ message: "Failed to preview the plan change" });
    }
  });

  // Mobile upgrade with the saved card (web keeps Stripe Checkout). Changes the plan of a live subscription in place.
  app.post("/api/subscription/subscribe", requireEmailVerified, async (req: any, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    const proBlocked = proPlanBlocked(req.body?.tier);
    if (proBlocked) return res.status(proBlocked.status).json(proBlocked.body);
    try {
      const byStore = await stripeBlockedByStore(req.user.id);
      if (byStore) return res.status(byStore.status).json(byStore.body);
      const stripe = await getUncachableStripeClient();
      const outcome = await subscribeWithSavedCard({ stripe, store: dbUpgradeStore, cards: dbCardStore }, req.user.id, req.body?.tier);
      return res.status(outcome.status).json(outcome.body);
    } catch (error) {
      console.error(`Subscribe error: ${stripeErrorDetails(error)}`);
      return res.status(500).json({ message: "Failed to start subscription" });
    }
  });

  // Stripe Customer Portal (manage/cancel subscription)
  app.post("/api/subscription/portal", requireEmailVerified, async (req: any, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    try {
      const stripe = await getUncachableStripeClient();
      const [userRecord] = await db
        .select({ stripeCustomerId: users.stripeCustomerId })
        .from(users)
        .where(eq(users.id, req.user.id))
        .limit(1);

      if (!userRecord?.stripeCustomerId) {
        return res.status(400).json({ message: "No Stripe customer found. Please subscribe first." });
      }

      const proto = req.headers['x-forwarded-proto'] || req.protocol;
      const host = req.headers['x-forwarded-host'] || req.get('host');
      const baseUrl = `${proto}://${host}`;

      const portalSession = await stripe.billingPortal.sessions.create({
        customer: userRecord.stripeCustomerId,
        return_url: stripeReturnUrl({ clientUrl: req.body.returnUrl, result: "done", baseUrl, fallback: `${baseUrl}/profile` }),
      });
      res.json({ url: portalSession.url });
    } catch (error) {
      console.error("Customer portal error:", error);
      res.status(500).json({ message: "Failed to open subscription management" });
    }
  });

  // Right after a purchase (or "Restore purchases") in the mobile app: read the member's store subscription from RevenueCat now,
  // instead of waiting for its webhook, so the new plan shows at once.
  app.post("/api/subscription/iap/sync", requireEmailVerified, async (req: any, res) => {
    if (!req.user) return res.status(401).json({ message: "Not authenticated" });
    try {
      const result = await syncMemberFromRevenueCat(req.user.id, options.revenueCat ?? {});
      if (!result.synced) return res.status(404).json({ message: "Account not found" });
      return res.json({ tier: result.plan?.tier ?? "free", source: result.plan?.source ?? null, active: !!result.facts && result.plan?.source !== null });
    } catch (error) {
      if (error instanceof RevenueCatNotConfiguredError) return res.status(503).json({ message: "Store purchases are not available right now." });
      console.error("IAP sync error:", error);
      return res.status(502).json({ message: "We couldn't check your purchase yet. It will show up shortly; if it doesn't, tap Restore purchases." });
    }
  });

  // RevenueCat webhook (App Store and Google Play subscriptions)
  app.post(REVENUECAT_WEBHOOK_PATH, revenueCatWebhookHandler(options.revenueCat));

  // Stripe subscription webhook
  app.post(SUBSCRIPTION_WEBHOOK_PATH, subscriptionWebhookHandler(options.subscriptionWebhook));

  // Stripe dispute (chargeback) webhook: recovers the disputed amount from the member who received the money.
  app.post(DISPUTE_WEBHOOK_PATH, disputeWebhookHandler());

  // Migrate existing users to have handles (runs once at startup)
  (async () => {
    try {
      const usersWithoutHandles = await db
        .select({ id: users.id, username: users.username, fullName: users.fullName })
        .from(users)
        .where(isNull(users.handle));
      
      if (usersWithoutHandles.length > 0) {
        console.log(`[Migration] Generating handles for ${usersWithoutHandles.length} existing users...`);
        
        const ltrs = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
        const dgts = '23456789';
        const rL = () => ltrs[Math.floor(Math.random() * ltrs.length)];
        const rD = () => dgts[Math.floor(Math.random() * dgts.length)];

        for (const user of usersWithoutHandles) {
          const firstLetter = user.username.split('@')[0].replace(/[^a-zA-Z]/g, '').charAt(0)?.toUpperCase();
          const l1 = firstLetter && /^[A-Z]$/.test(firstLetter) ? firstLetter : rL();

          let handle = '';
          for (let attempts = 0; attempts < 100; attempts++) {
            const code = `${l1}${rD()}${rL()}${rD()}${rL()}${rD()}`;
            const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.handle, code)).limit(1);
            if (!existing) { handle = code; break; }
          }
          if (!handle) handle = `${l1}${rD()}${rL()}${rD()}${rL()}${rD()}`;

          await db
            .update(users)
            .set({ handle, referralCode: handle })
            .where(eq(users.id, user.id));
          
          console.log(`[Migration] User ${user.id} assigned userCode: ${handle}`);
        }
        
        console.log(`[Migration] Handle migration complete!`);
      }
    } catch (error) {
      console.error('[Migration] Error migrating user handles:', error);
    }
  })();

  // Add simplified routes for new features
  addSimplifiedRoutes(app);

  // Last: JSON 404 for unknown /api paths and a friendly JSON answer for uncaught errors (friendly-errors.ts).
  installErrorHandlers(app);

  return httpServer;
}
