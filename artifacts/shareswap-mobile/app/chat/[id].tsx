import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import * as Haptics from "expo-haptics";
import { markOwnConfirm, useRequestChangeHaptics } from "@/hooks/useRequestChangeHaptics";
import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { ArrowLeftRight, Shield, Coins, Calendar, CreditCard, Package } from "lucide-react-native";
import { useColors } from "@/hooks/useColors";
import { apiGet, apiPost, apiPatch, photoUrl } from "@/lib/api";
import { CounterTermsSummary } from "@/components/CounterTermsSummary";
import { fmtCalendarDate, fmtCalendarRange, fmtDate as fmtDateUtil, safeDate } from "@/lib/dateUtils";
import { ITEM_HAS_ACCEPTED_REQUEST_CODE, ITEM_HAS_ACCEPTED_REQUEST_MESSAGE, REQUEST_DATES_PASSED_MESSAGE, REQUEST_NOT_ACCEPTABLE_NOW_CODE, REQUEST_NOT_ACCEPTABLE_NOW_MESSAGE, acceptBlockedByAcceptedRequest, acceptBlockedByDates } from "@/lib/requestDates";
import { useAuth } from "@/context/AuthContext";
import { calcSwap, useTierSC } from "@/components/SwapInventorySelector";
import { InsufficientShareCoinsModal } from "@/components/InsufficientShareCoinsModal";
import { PayDepositSheet } from "@/components/PayDepositSheet";
import { PayRentalSheet } from "@/components/PayRentalSheet";
import { HandoffSheet } from "@/components/HandoffSheet";
import { ReturnConfirmationSheet } from "@/components/ReturnConfirmationSheet";
import { ConditionPhotosSheet } from "@/components/ConditionPhotosSheet";
import { conditionPhotosKey } from "@/lib/conditionPhotos";
import { PostReturnReviewSheet } from "@/components/PostReturnReviewSheet";
import CounterProposalSheet, { type CounterPayload } from "@/components/CounterProposalSheet";
import ExtensionSheet from "@/components/ExtensionSheet";
import { extensionAcceptLabel, extensionMoney, type ExtensionQuote } from "@/lib/extensionPrice";
import { ClaimSheet } from "@/components/ClaimSheet";
import { ConditionPhotosRow, type ConditionPhotoItem } from "@/components/ConditionPhotosRow";
import { ClaimResponseSheet } from "@/components/ClaimResponseSheet";
import { CancelDialog } from "@/components/CancelDialog";
import { CancelOutcomeBanner } from "@/components/CancelOutcomeBanner";
import { useCancelRequest } from "@/hooks/useCancelRequest";
import { cancelAction, cancelDialog, cancelToast, depositPlaced, type CancelRole } from "@workspace/api-client-react/cancel-flow";
import { useModeration } from "@/components/ModerationActions";
import { moderationErrorMessage } from "@/lib/moderation";
import {
  resolveDepositPhase, depositSummaryLine, depositMethodSummaryLine, depositConfirmedStamp, claimOpenedBorrowerCopy, claimResolvedCardView,
  claimOpenedOwnerLine, claimResolvedOwnerLine, depositReleasedStamp, CLAIM_REVIEW_TOP, claimReviewChargedLabel,
  formatMoney, depositPhaseDescription, returnStampForViewer, returnReviewSettled, showReturnDeadline, payDepositButton,
} from "@/lib/depositCopy";
import { ownerWaitingText } from "@/lib/ownerWaiting";
import { notReceivedPrompt } from "@/lib/notReceivedPrompt";

// ── Types ─────────────────────────────────────────────────────────────────────
interface Message {
  id: number;
  content: string;
  senderId: number | null;
  createdAt: string;
  messageType?: string;
  requestId?: number | null;
  metadata?: Record<string, unknown>;
}

interface PublicProfile {
  id: number;
  username: string;
  displayName: string | null;
  profilePhoto: string | null;
  isVerified: boolean;
  trustScore: number;
  lastActiveAt: string | null;
  reviewCount: number;
  averageRating: number | null;
  responseTime: string | null;
}

interface RequestItem {
  id: number;
  name: string | null;
  photos: string[] | null;
  ownerId: number | null;
  shareCoinPrice: number | null;
  tier: number | null;
  replacementValue: number | null;
  originalValue: string | null;
  category: string | null;
  dollarsPrice: string | null;
  securityDeposit: number | null;
}

type SwapSummaryItem = { id: number; name: string; photos: string[] | null; tier?: number | null };

interface ItemRequest {
  id: number;
  requestType: string;
  status: string;
  requesterId: number;
  startDatePassed?: boolean;
  /** On a pending request, for its owner: another request on the item is accepted, so this one can't be accepted yet. */
  acceptBlocked?: boolean;
  /** Server-computed in the request's time zone (GET /api/requests); clients only show them. */
  isOverdue?: boolean;
  isEarlyReturn?: boolean;
  daysLate?: number;
  isBeforeStart?: boolean;
  // GET /api/requests: exact late-handoff cutoff + server-built label ("Hand off by Oct 4, 11:59 PM").
  handoffCutoffAt?: string | null;
  handoffDeadlineLabel?: string | null;
  // Set on EXPIRED requests; canRequestAgain is true only for the borrower.
  expiredMessage?: string | null;
  canRequestAgain?: boolean;
  startDate: string | null;
  endDate: string | null;
  depositMethod: string | null;
  deliveryMethod: string | null;
  message: string | null;
  negotiationStatus: string | null;
  counterProposedBy: number | null;
  counterStartDate: string | null;
  counterEndDate: string | null;
  counterDepositMethod: string | null;
  counterRound: number | null;
  swapOfferedItemIds: number[] | null;
  swapOfferedItems?: { id: number; name: string; photos: string[] | null; tier?: number | null }[];
  /** The owner's extra items the requester asked for on the first request (the listing item itself is request.item). */
  swapRequestedItems?: SwapSummaryItem[];
  counterSwapOwnerItemIds: number[] | null;
  counterSwapRequesterItemIds: number[] | null;
  counterSwapOwnerItems?: SwapSummaryItem[];
  counterSwapRequesterItems?: SwapSummaryItem[];
  counterNote: string | null;
  trustDepositAmount: number | null;
  trustDepositBaseAmount: number | null;
  trustDiscountPercentage: number | null;
  shareCoinAmount: number | null;
  depositStatus: string | null;
  handoffConfirmedAt: string | null;
  actualHandoffAt: string | null;
  returnDelayNotifiedAt: string | null;
  returnDelayFollowUpNotifiedAt: string | null;
  depositAuthorizationExpiresAt: string | null;
  // Co-confirmation fields returned by GET /api/requests (routes.ts:5173-5174)
  ownerConfirmedHandoff: boolean | null;
  borrowerConfirmedHandoff: boolean | null;
  item: RequestItem | null;
}

interface ExtensionRequest {
  id: number;
  requestId: number;
  borrowerId: number;
  ownerId: number;
  requestedEndDate: string;
  status: string;
  message: string | null;
  /** A rental extension is paid (null for a free borrow extension). */
  rentalAmount?: string | number | null;
  processingFee?: string | number | null;
  paymentStatus?: string | null;
}
interface SecurityClaim {
  id: number;
  claimType: string;
  reason: string;
  evidence: string[] | null;
  requestedAmount: string | number;
  approvedAmount: string | number | null;
  status: string;
  settlementStatus: string | null;
  responseDeadlineAt: string | null;
  borrowerResponse: string | null;
  /** The photos the borrower attached to their response (private claim-evidence links). */
  borrowerEvidence?: string[] | null;
  decisionReason: string | null;
  decidedAt: string | null;
  createdAt: string;
}
interface Lifecycle {
  requestId: number;
  stage: string;
  /** The due day as a calendar date (YYYY-MM-DD); format it with fmtCalendarDate. */
  deadline: string | null;
  lateHours: number;
  /** Calendar days past the due day, counted by the server in the request's time zone (absent on older servers). */
  daysLate?: number;
  isBeforeStart?: boolean;
  role: "owner" | "borrower";
  actions: string[];
  deposit: {
    /** The currency the request was charged in (absent on older servers: the platform currency). */
    currency?: string | null;
    mode: string | null;
    status: string | null;
    amount: string | number | null;
    expiresAt: string | null;
    protectionReviewRequired: boolean;
    phase?: "none" | "hold" | "charged" | "released" | "resolved";
    chargedAmount?: number | null;
    refundedAmount?: number | null;
    retainedAmount?: number | null;
    cardLast4?: string | null;
    cardBrand?: string | null;
  };
}
interface LifecycleData { lifecycle: Lifecycle; claims: SecurityClaim[]; events: unknown[]; }

interface ChatInboxThread {
  requestId: number;
  partnerId: number;
  itemId: number;
  itemName: string;
  itemPhoto: string | null;
  requestStatus: string;
}

// Requests whose review status was already asked this app session.
const reviewPromptChecked = new Set<number>();

// ── Helpers ───────────────────────────────────────────────────────────────────
function getActiveStatus(lastActiveAt: string | null): { label: string; isNow: boolean } | null {
  if (!lastActiveAt) return null;
  const diff = Date.now() - safeDate(lastActiveAt).getTime();
  const min = diff / 60_000;
  const hrs = diff / 3_600_000;
  const days = diff / 86_400_000;
  if (min < 10) return { label: "Active now", isNow: true };
  if (hrs < 24) return { label: "Active today", isNow: false };
  if (days < 7) return { label: "Active this week", isNow: false };
  if (days < 30) return { label: "Active this month", isNow: false };
  return null;
}

function getInitials(displayName: string | null, username: string): string {
  const name = displayName || username;
  return name.split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
}

function timeAgo(dateStr: string): string {
  const parsed = safeDate(dateStr);
  if (isNaN(parsed.getTime())) return "–";
  const diff = Date.now() - parsed.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const fmtDate = fmtDateUtil;
type StatusInfo = { label: string; color: string; bg: string };
function getStatusInfo(status: string): StatusInfo {
  switch (status) {
    case "PENDING":              return { label: "Pending",           color: "#92400e", bg: "#fef3c7" };
    case "ACCEPTED":             return { label: "Accepted",          color: "#1d4ed8", bg: "#dbeafe" };
    case "DEPOSIT_CONFIRMED":    return { label: "Ready to hand off", color: "#0369a1", bg: "#e0f2fe" };
    case "AWAITING_HANDOFF_CONFIRM": return { label: "Awaiting handoff", color: "#0369a1", bg: "#e0f2fe" };
    case "IN_PROGRESS":          return { label: "In progress",       color: "#0f766e", bg: "#ccfbf1" };
    case "RETURN_REQUESTED":     return { label: "Return requested",  color: "#7e22ce", bg: "#f3e8ff" };
    case "COMPLETED":
    case "COMPLETED_EARLY":      return { label: "Completed ✓",      color: "#15803d", bg: "#dcfce7" };
    case "DECLINED":             return { label: "Declined",          color: "#991b1b", bg: "#fee2e2" };
    case "CANCELLED":            return { label: "Cancelled",         color: "#6b7280", bg: "#f3f4f6" };
    case "EXPIRED":              return { label: "Expired",           color: "#475569", bg: "#e2e8f0" };
    case "DISPUTED":             return { label: "Disputed ⚠️",      color: "#c2410c", bg: "#ffedd5" };
    default:                     return { label: status.replace(/_/g, " "), color: "#374151", bg: "#f3f4f6" };
  }
}

const PRIMARY = "#0DCEA1";
const TERMINAL = ["COMPLETED", "COMPLETED_EARLY", "DECLINED", "CANCELLED", "EXPIRED", "DISPUTED"];
function formatLate(details: { daysLate?: number; lateHours: number }): string | null {
  // The server counts calendar days in the request's zone; hours are only the fallback for older servers.
  if (typeof details.daysLate === "number") {
    if (details.daysLate <= 0) return null;
    return `${details.daysLate} day${details.daysLate === 1 ? "" : "s"}`;
  }
  const hours = details.lateHours;
  if (hours <= 0) return null;
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

function normalizeReturnSystemMessage(content: string): string {
  if (content === "📦 Return initiated — awaiting owner's confirmation.") {
    return "📦 Item marked as returned — owner confirmation required.";
  }
  if (content === "📦 EARLY RETURN INITIATED — awaiting owner's confirmation.") {
    return "📦 Item marked as returned early — owner confirmation required.";
  }
  return content;
}

// ── Component ─────────────────────────────────────────────────────────────────
export default function ChatScreen() {
  const { id, requestId } = useLocalSearchParams<{ id: string; requestId?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { sc: tierSC } = useTierSC();
  const { user } = useAuth();
  const qc = useQueryClient();
  const router = useRouter();
  const isWeb = Platform.OS === "web";
  // Blocking the person you are talking to ends the conversation for you.
  const moderation = useModeration({ onBlocked: () => router.back() });
  const flatListRef = useRef<FlatList>(null);
  const sendingRef = useRef(false);

  const [text, setText] = useState("");
  const [showEarnModal, setShowEarnModal] = useState(false);
  const [earnRequired, setEarnRequired] = useState(0);
  // The server's own figures for the person who would pay: what they can spend now, and what accepted requests have reserved.
  const [earnAvailable, setEarnAvailable] = useState<number | undefined>(undefined);
  const [earnReserved, setEarnReserved] = useState(0);
  const [earnContext, setEarnContext] = useState<"borrow" | "swap">("borrow");

  // Payment sheets
  const [showDepositSheet, setShowDepositSheet] = useState(false);
  const [showRentalSheet, setShowRentalSheet] = useState(false);
  // "Change" on the card row: close the sheet, open the saved-card screen, and open the same sheet again when this screen is back in front.
  const reopenSheetAfterCard = useRef<"deposit" | "rental" | null>(null);
  const changeCardThenReopen = (which: "deposit" | "rental") => {
    reopenSheetAfterCard.current = which;
    setShowDepositSheet(false);
    setShowRentalSheet(false);
    router.push("/payment-methods" as never);
  };
  useFocusEffect(
    useCallback(() => {
      const which = reopenSheetAfterCard.current;
      if (!which) return;
      reopenSheetAfterCard.current = null;
      if (which === "deposit") setShowDepositSheet(true); else setShowRentalSheet(true);
    }, []),
  );

  // Handoff / return / review sheets
  const [showHandoffSheetOwner, setShowHandoffSheetOwner] = useState(false);
  const [showHandoffSheetBorrower, setShowHandoffSheetBorrower] = useState(false);
  const [showReturnSheet, setShowReturnSheet] = useState(false);
  const [showConfirmReturnSheet, setShowConfirmReturnSheet] = useState(false);
  const [showReviewSheet, setShowReviewSheet] = useState(false);
  // Report a problem / add your side. The form opens only after the sheet that asked for it has finished closing (iOS drops a
  // modal presented while another is dismissing), and the "Dispute opened" notice shows only after the form has closed.
  const [showConditionSheet, setShowConditionSheet] = useState(false);
  // The review is wanted as soon as the request completes, but it is shown only once the handoff sheet that completed it has finished
  // closing: iOS silently drops a modal presented while another is still dismissing, and nothing would present it again.
  const [reviewWanted, setReviewWanted] = useState(false);

  // Counter-proposal sheet
  const [showCounterSheet, setShowCounterSheet] = useState(false);

  // Extension sheet
  const [showExtensionSheet, setShowExtensionSheet] = useState(false);
  const [showClaimSheet, setShowClaimSheet] = useState(false);
  const [showClaimResponse, setShowClaimResponse] = useState(false);


  // ── Queries ──────────────────────────────────────────────────────────────────
  const { data: partner } = useQuery<PublicProfile>({
    queryKey: [`/api/users/${id}/public-profile`],
    queryFn: () => apiGet<PublicProfile>(`/api/users/${id}/public-profile`),
    enabled: !!id,
  });

  const messagesUrl = requestId
    ? `/api/messages/${id}?requestId=${requestId}`
    : `/api/messages/${id}`;

  const { data: messages, isLoading } = useQuery<Message[]>({
    queryKey: [`/api/messages/${id}`, requestId ?? null],
    queryFn: () => apiGet<Message[]>(messagesUrl),
    enabled: !!user && !!id,
    refetchInterval: user ? 5000 : false,
  });

  const reqId = requestId ? parseInt(requestId, 10) : null;
  const { data: allRequests, isLoading: requestsLoading, error: requestsError, refetch: refetchRequests } = useQuery<ItemRequest[]>({
    queryKey: ["/api/requests"],
    // A conditional 304 has no JSON body on native fetch. Use a unique URL for
    // each refresh without adding custom headers (which break Expo web CORS).
    queryFn: () => apiGet<ItemRequest[]>(`/api/requests?cardRequest=${reqId}&refresh=${Date.now()}`, {
      cache: "no-store",
    }),
    enabled: !!user && !!reqId,
    refetchInterval: user ? 8000 : false,
  });

  const request = reqId ? (allRequests?.find((r) => r.id === reqId) ?? null) : null;
  const inPersonDeposit = !!request && request.requestType === "BORROW" && request.depositMethod === "in_person";
  // The full requests feed can fail independently of messages and the inbox.
  // Keep the item identified in the pinned area rather than silently removing it.
  const { data: inboxThreads = [], isLoading: inboxLoading } = useQuery<ChatInboxThread[]>({
    queryKey: ["/api/inbox"],
    queryFn: () => apiGet<ChatInboxThread[]>("/api/inbox"),
    enabled: !!user && !!reqId && !request && !requestsLoading,
  });
  const activeThread = inboxThreads.find((thread) =>
    thread.requestId === reqId && thread.partnerId === Number(id)
  );
  const { data: archivedThreads = [], isLoading: archivedLoading } = useQuery<ChatInboxThread[]>({
    queryKey: ["/api/inbox/archived"],
    queryFn: () => apiGet<ChatInboxThread[]>("/api/inbox?archived=true"),
    enabled: !!user && !!reqId && !request && !requestsLoading && !inboxLoading && !activeThread,
  });
  const fallbackThread = activeThread ?? archivedThreads.find((thread) =>
    thread.requestId === reqId && thread.partnerId === Number(id)
  );
  const { data: lifecycle, isLoading: lifecycleLoading, error: lifecycleError } = useQuery<LifecycleData>({
    queryKey: [`/api/requests/${requestId}/lifecycle`],
    queryFn: () => apiGet<LifecycleData>(`/api/requests/${requestId}/lifecycle`),
    enabled: !!user && !!requestId,
    refetchInterval: user ? 8000 : false,
  });

  // Optional pickup condition photos (borrow and rental, until the item is back): kept as evidence for a later claim.
  const conditionPhotosEligible = !!request
    && (request.requestType === "BORROW" || request.requestType === "RENT")
    && ["ACCEPTED", "DEPOSIT_CONFIRMED", "IN_PROGRESS"].includes(request.status);
  const { data: conditionPhotos } = useQuery<{ canAdd: boolean; max: number }>({
    queryKey: [...conditionPhotosKey(request?.id ?? 0), request?.status ?? ""],
    queryFn: () => apiGet<{ canAdd: boolean; max: number }>(`/api/requests/${requestId}/condition-photos`),
    enabled: !!user && !!requestId && conditionPhotosEligible,
  });

  // The stored pickup condition photos, shown beside a claim's evidence (to the owner and the borrower).
  const hasClaim = !!lifecycle?.claims?.length;
  const { data: claimConditionPhotos } = useQuery<{ photos: ConditionPhotoItem[] }>({
    queryKey: ["claim-condition-photos", requestId],
    queryFn: () => apiGet<{ photos: ConditionPhotoItem[] }>(`/api/requests/${requestId}/condition-photos`),
    enabled: !!user && !!requestId && hasClaim,
  });

  // Extension queries: active during any in-progress borrow or rental (a rental extension is paid, a borrow's is free)
  const isInProgressBorrow =
    ["IN_PROGRESS", "RETURN_DUE", "OVERDUE_GRACE", "OVERDUE", "SERIOUSLY_OVERDUE"].includes(request?.status ?? "");

  const { data: pendingExtension } = useQuery<ExtensionRequest | null>({
    queryKey: [`/api/requests/${requestId}/extension`],
    queryFn: () => apiGet<ExtensionRequest | null>(`/api/requests/${requestId}/extension`),
    enabled: !!user && !!requestId && isInProgressBorrow,
    refetchInterval: user ? 8000 : false,
  });

  const { data: activeExtensions } = useQuery<ExtensionRequest[]>({
    queryKey: ["/api/extensions/active"],
    queryFn: () => apiGet<ExtensionRequest[]>("/api/extensions/active"),
    enabled: !!user && !!requestId && isInProgressBorrow,
    refetchInterval: user ? 8000 : false,
  });

  const hasPendingExtension = !!pendingExtension;
  // The owner accepted a rental extension but the renter's card was declined: the date has not moved, and the renter can retry.
  const failedExtension = activeExtensions?.find((e) => e.requestId === reqId && e.status === "payment_failed") ?? null;
  const hasAcceptedExtension = !!(
    reqId && activeExtensions?.some((e) => e.requestId === reqId && e.status === "accepted")
  );
  // A rental can only be extended before its return deadline (rental extensions are paid); a borrow can be extended before or after.
  const rentalPastDue = request?.requestType === "RENT" && !!request.endDate && new Date(request.endDate).getTime() <= Date.now();
  const allowsPreDueExtension = lifecycle?.lifecycle.stage === "ACTIVE" && !rentalPastDue;

  // Buzz when the OTHER side accepts the request or confirms the hand-off (our own taps buzz in their handlers).
  useRequestChangeHaptics(reqId ?? null, request);

  // Auto-show review sheet on first transition to COMPLETED/COMPLETED_EARLY
  const prevStatusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!request) return;
    const prev = prevStatusRef.current;
    const curr = request.status;
    prevStatusRef.current = curr;
    if (
      prev &&
      prev !== "COMPLETED" &&
      prev !== "COMPLETED_EARLY" &&
      (curr === "COMPLETED" || curr === "COMPLETED_EARLY")
    ) {
      setReviewWanted(true);
    }
  }, [request?.status]);

  // A completed request opened later (the other person entered the handoff code while this person was away) has had no transition to
  // notice: ask the server whether this person should still be asked to review, once per request per app session.
  useEffect(() => {
    if (!request || !user) return;
    if (request.status !== "COMPLETED" && request.status !== "COMPLETED_EARLY") return;
    if (reviewPromptChecked.has(request.id)) return;
    reviewPromptChecked.add(request.id);
    let cancelled = false;
    apiGet<{ shouldPrompt: boolean }>(`/api/requests/${request.id}/review-status`)
      .then((status) => {
        if (!cancelled && status?.shouldPrompt) setReviewWanted(true);
      })
      .catch(() => reviewPromptChecked.delete(request.id));
    return () => {
      cancelled = true;
    };
  }, [request?.id, request?.status, user?.id]);

  useEffect(() => {
    if (!reviewWanted || showHandoffSheetOwner || showHandoffSheetBorrower) return;
    const timer = setTimeout(() => {
      setShowReviewSheet(true);
      setReviewWanted(false);
    }, 600);
    return () => clearTimeout(timer);
  }, [reviewWanted, showHandoffSheetOwner, showHandoffSheetBorrower]);

  const isOwner =
    lifecycle?.lifecycle.role === "owner" ||
    !!(request && request.item?.ownerId === user?.id);
  const isBorrower =
    lifecycle?.lifecycle.role === "borrower" ||
    !!(request && request.requesterId === user?.id);
  // The price of 1-3 extra days, for the extension sheet (rentals only; the server prices it).
  const { data: extensionQuotes } = useQuery<{ paid: boolean; quotes: ExtensionQuote[] }>({
    queryKey: [`/api/requests/${requestId}/extension-quote`],
    queryFn: () => apiGet<{ paid: boolean; quotes: ExtensionQuote[] }>(`/api/requests/${requestId}/extension-quote`),
    enabled: !!user && !!requestId && showExtensionSheet && request?.requestType === "RENT" && isBorrower,
  });
  // One accepted request at a time: while another request on this item is accepted, the owner's Accept is disabled.
  const acceptBlockedByOther = !!request && isOwner && acceptBlockedByAcceptedRequest(request, allRequests);
  // Counter proposed to ME (I must respond)
  const hasPendingCounter =
    request?.negotiationStatus === "counter_proposed" &&
    request.counterProposedBy !== null &&
    request.counterProposedBy !== user?.id;
  // Counter proposed BY ME (waiting for other side to respond)
  const iSentCounter =
    request?.negotiationStatus === "counter_proposed" &&
    request.counterProposedBy === user?.id;

  // ── Helpers ──────────────────────────────────────────────────────────────────
  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ["/api/requests"] });
    qc.invalidateQueries({ queryKey: [`/api/messages/${id}`, requestId ?? null] });
    // Invalidate both active and archived inbox so status transitions (accept,
    // decline, cancel, complete) move the thread to the correct bucket
    // immediately — matching web's chat-widget.tsx invalidation pattern.
    qc.invalidateQueries({ queryKey: ["/api/inbox"] });
    qc.invalidateQueries({ queryKey: ["/api/inbox/archived"] });
    qc.invalidateQueries({ queryKey: [`/api/requests/${requestId}/lifecycle`] });
  }

  // ── Mutations ─────────────────────────────────────────────────────────────────
  const acceptMutation = useMutation({
    mutationFn: () => apiPatch(`/api/requests/${requestId}`, { status: "ACCEPTED" }),
    onSuccess: () => {
      markOwnConfirm();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      invalidateAll();
    },
    onError: (e: any) => {
      if (e?.code === "INSUFFICIENT_SHARECOINS") {
        // The server only says this to the person who would pay, about their own balance.
        setEarnRequired(e.required ?? 0);
        setEarnAvailable(typeof e.available === "number" ? e.available : undefined);
        setEarnReserved(e.reserved ?? 0);
        setEarnContext(request?.requestType === "SWAP" ? "swap" : "borrow");
        setShowEarnModal(true);
      } else if (e?.code === "OVERDUE_BORROW_RESTRICTED") {
        Alert.alert(
          "Borrower must return an overdue item",
          e.message || "The borrower must return their overdue item before starting another borrow.",
        );
      } else if (e?.code === "ITEM_NO_LONGER_AVAILABLE") {
        Alert.alert("Item no longer available", e.itemName ? `"${e.itemName}" has already been swapped or given away.` : e.message);
      } else if (e?.code === ITEM_HAS_ACCEPTED_REQUEST_CODE) {
        Alert.alert("Can't accept this request", e.error || e.message || ITEM_HAS_ACCEPTED_REQUEST_MESSAGE);
      } else if (e?.code === REQUEST_NOT_ACCEPTABLE_NOW_CODE) {
        // The server's own words, which say nothing about why (see api-server/src/sharecoin-funds.ts).
        Alert.alert("Can't accept right now", e.error || e.message || REQUEST_NOT_ACCEPTABLE_NOW_MESSAGE);
      } else {
        Alert.alert("Error", e.message || "Failed to accept request");
      }
    },
  });

  const declineMutation = useMutation({
    mutationFn: () => apiPatch(`/api/requests/${requestId}`, { status: "DECLINED" }),
    onSuccess: () => invalidateAll(),
    onError: (e: Error) => Alert.alert("Error", e.message),
  });

  // Cancelling. Every cancel asks first, drawn with the shared cancel dialog: a borrow or rental says what is refunded, a swap or gift
  // keeps its own wording. There is no penalty.
  const [legacyCancelRole, setLegacyCancelRole] = useState<CancelRole | null>(null);
  const [cancelNotice, setCancelNotice] = useState<{ title: string; message?: string; tone: "success" | "error" } | null>(null);
  const cancelFlow = useCancelRequest({
    send: (cancelRequestId, body) => apiPost(`/api/requests/${cancelRequestId}/cancel`, body),
    onDone: (done) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["/api/items"] });
      setLegacyCancelRole(null);
      const { title, description } = cancelToast(done);
      setCancelNotice({ title, message: description, tone: "success" });
    },
    onError: (message) => {
      setLegacyCancelRole(null);
      setCancelNotice({ title: "Could not cancel", message, tone: "error" });
    },
  });

  /** Either person has confirmed the handoff of a swap or gift: it can no longer be cancelled. */
  const handoffUnderway =
    (request?.requestType === "SWAP" || request?.requestType === "GIFT") &&
    !!(request?.ownerConfirmedHandoff || request?.borrowerConfirmedHandoff);

  function startCancel(role: CancelRole) {
    const cancelRequestId = request?.id ?? reqId;
    if (!cancelRequestId) {
      setCancelNotice({ title: "Could not cancel", message: "Unable to identify this request. Please reopen the chat and try again.", tone: "error" });
      return;
    }
    if (request && cancelAction({ requestType: request.requestType ?? "", status: request.status, role, handoffConfirmed: handoffUnderway }) === "confirm") {
      setLegacyCancelRole(role);
      return;
    }
    void cancelFlow.cancel({ requestId: cancelRequestId, role, otherPartyName: partner ? partner.displayName || partner.username : null });
  }

  const acceptCounterMutation = useMutation({
    mutationFn: () => {
      // The server checks whoever would pay (with its own rounding) and answers with the Not Enough ShareCoins modal.
      return apiPost(`/api/requests/${requestId}/respond-to-counter`, { accept: true });
    },
    onSuccess: () => {
      markOwnConfirm();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      invalidateAll();
    },
    onError: (e: any) => {
      if (e?.code === "INSUFFICIENT_SHARECOINS") {
        // Only the person who would pay is ever told this (the server says nothing to the other person).
        setEarnRequired(e.required ?? 0);
        setEarnAvailable(typeof e.available === "number" ? e.available : undefined);
        setEarnReserved(e.reserved ?? 0);
        setEarnContext(request?.requestType === "SWAP" ? "swap" : "borrow");
        setShowEarnModal(true);
      } else if (e?.code === "OVERDUE_BORROW_RESTRICTED") {
        Alert.alert(
          "Borrower must return an overdue item",
          e.message || "The borrower must return their overdue item before starting another borrow.",
        );
      } else if (e?.code === "ITEM_NO_LONGER_AVAILABLE") {
        Alert.alert("Item no longer available", e.itemName ? `"${e.itemName}" has already been swapped or given away.` : e.message);
      } else if (e?.code === ITEM_HAS_ACCEPTED_REQUEST_CODE) {
        Alert.alert("Can't accept this request", e.error || e.message || ITEM_HAS_ACCEPTED_REQUEST_MESSAGE);
      } else if (e?.code === REQUEST_NOT_ACCEPTABLE_NOW_CODE) {
        Alert.alert("Can't accept right now", e.error || e.message || REQUEST_NOT_ACCEPTABLE_NOW_MESSAGE);
      } else if (e?.code === "BORROW_LIMIT_REACHED") {
        // The Free plan's monthly borrow limit, for the borrower accepting the owner's counter: the plan-limit answer.
        Alert.alert(
          "Monthly limit reached",
          e.message || "Upgrade to Member for unlimited borrows.",
          [
            { text: "Not now", style: "cancel" },
            { text: "Upgrade", onPress: () => router.push("/subscription" as never) },
          ],
        );
      } else {
        Alert.alert("Error", e.message || "Failed to accept counter");
      }
    },
  });

  const declineCounterMutation = useMutation({
    mutationFn: () => apiPost(`/api/requests/${requestId}/respond-to-counter`, { accept: false }),
    onSuccess: () => invalidateAll(),
    onError: (e: Error) => Alert.alert("Error", e.message),
  });

  const counterMutation = useMutation({
    mutationFn: (payload: CounterPayload) => {
      if (payload.isResponse) {
        // Counter-back: respond to an existing counter with new terms
        const { isResponse, ...counterFields } = payload;
        return apiPost(`/api/requests/${requestId}/respond-to-counter`, { counter: counterFields });
      }
      return apiPost(`/api/requests/${requestId}/counter-proposal`, payload);
    },
    onSuccess: () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setShowCounterSheet(false);
      invalidateAll();
    },
    onError: (e: any) => {
      if (e?.code === "INSUFFICIENT_SHARECOINS") {
        setShowCounterSheet(false);
        setEarnRequired(e.required ?? 0);
        setEarnAvailable(typeof e.available === "number" ? e.available : undefined);
        setEarnReserved(e.reserved ?? 0);
        setEarnContext(request?.requestType === "SWAP" ? "swap" : "borrow");
        setShowEarnModal(true);
      } else {
        Alert.alert("Error", e.message || "Failed to send counter");
      }
    },
  });

  const requestExtensionMutation = useMutation({
    mutationFn: (days: 1 | 2 | 3) =>
      apiPost(`/api/requests/${requestId}/extension`, { days }),
    onSuccess: () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setShowExtensionSheet(false);
      qc.invalidateQueries({ queryKey: [`/api/requests/${requestId}/extension`] });
      qc.invalidateQueries({ queryKey: ["/api/extensions/active"] });
      invalidateAll();
    },
    onError: (e: any) =>
      Alert.alert("Error", e.message || "Could not request extension"),
  });

  const respondExtensionMutation = useMutation({
    mutationFn: (action: "accept" | "decline") =>
      apiPost(`/api/requests/${requestId}/extension/respond`, { action }),
    onSuccess: () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      qc.invalidateQueries({ queryKey: [`/api/requests/${requestId}/extension`] });
      qc.invalidateQueries({ queryKey: ["/api/extensions/active"] });
      invalidateAll();
    },
    onError: (e: any) =>
      Alert.alert("Error", e.message || "Could not respond to extension"),
  });

  const retryExtensionPaymentMutation = useMutation({
    mutationFn: () => apiPost(`/api/requests/${requestId}/extension/retry-payment`, {}),
    onSuccess: () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      qc.invalidateQueries({ queryKey: [`/api/requests/${requestId}/extension`] });
      qc.invalidateQueries({ queryKey: ["/api/extensions/active"] });
      invalidateAll();
    },
    onError: (e: any) => {
      qc.invalidateQueries({ queryKey: ["/api/extensions/active"] });
      Alert.alert("Payment failed. Extension not applied.", e.message || "Please check your card and try again.");
    },
  });

  const notReceivedMutation = useMutation({
    mutationFn: () => apiPost(`/api/requests/${requestId}/return-not-received`, {}),
    onSuccess: () => { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); invalidateAll(); },
    onError: (e: any) => Alert.alert("Could not update the return", e.message),
  });

  const notifyDelayMutation = useMutation({
    mutationFn: () =>
      apiPost(`/api/requests/${requestId}/notify-delay`, {}),
    onSuccess: () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      invalidateAll();
      Alert.alert("Owner updated", "Your follow-up notice was sent.");
    },
    onError: (e: any) => {
      Alert.alert("Could not update owner", e.message || "Could not send follow-up notice");
    },
  });
  const openClaimMutation = useMutation({
    mutationFn: (payload: { claimType: string; reason: string; requestedAmount: number; evidence: string[] }) =>
      apiPost(`/api/requests/${requestId}/claims`, payload),
    onSuccess: () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setShowClaimSheet(false);
      invalidateAll();
    },
    onError: (e: Error) => Alert.alert("Could not open claim", e.message),
  });
  const respondClaimMutation = useMutation({
    mutationFn: ({ claimId, response, evidence }: { claimId: number; response: string; evidence: string[] }) => apiPost(`/api/claims/${claimId}/respond`, { response, evidence }),
    onSuccess: () => { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); setShowClaimResponse(false); invalidateAll(); },
    onError: (e: Error) => Alert.alert("Could not submit response", e.message),
  });

  // ── Request card ─────────────────────────────────────────────────────────────
  function renderRequestCard() {
    if (!request) return null;

    const { status } = request;
    const statusInfo = getStatusInfo(status);
    const itemName = request.item?.name ?? "Item";
    const itemPhoto = request.item?.photos?.[0] ?? null;
    const isBorrowType = request.requestType === "BORROW";
    const isTerminal = TERMINAL.includes(status);
    const lifecycleDetails = lifecycle?.lifecycle;
    // Lifecycle is the single authority for return stage and deadline. Do not
    // infer an overdue state from the older request status/end-date fields.
    // Once the borrower marks the item returned the request waits on the owner: no overdue stage, banner or return-lifecycle buttons.
    const overdueStage = status === "RETURN_REQUESTED" ? "ACTIVE" : (lifecycleDetails?.stage ?? "");
    const returnDeadline = lifecycleDetails?.deadline ?? null;
    const lateBy = lifecycleDetails ? formatLate(lifecycleDetails) : null;
    const claim = lifecycle?.claims?.[0] ?? null;
    const failedExtensionBanner = failedExtension ? (
<View testID="extension-payment-failed" style={[card.counterBanner, { backgroundColor: "#fef2f2", borderColor: "#fca5a5" }]}>
                        <Text style={[card.counterBannerTitle, { color: "#991b1b" }]}>Payment failed. Extension not applied.</Text>
                        <Text style={[card.counterBannerText, { color: "#7f1d1d" }]}>
                          Your return date is unchanged. Retry the payment, or change your card first.
                        </Text>
                        <View style={[card.btnRow, { marginTop: 6 }]}>
                          <Pressable
                            testID="retry-extension-payment"
                            style={[card.btn, { backgroundColor: PRIMARY, borderColor: PRIMARY, flex: 1 }]}
                            disabled={retryExtensionPaymentMutation.isPending}
                            onPress={() => retryExtensionPaymentMutation.mutate()}
                          >
                            {retryExtensionPaymentMutation.isPending
                              ? <ActivityIndicator size="small" color="#fff" />
                              : <Text style={[card.btnLabel, { color: "#fff" }]}>Retry payment</Text>}
                          </Pressable>
                          <Pressable
                            testID="change-extension-card"
                            style={[card.btn, { borderColor: colors.border, flex: 1 }]}
                            onPress={() => router.push("/payment-methods" as never)}
                          >
                            <Text style={[card.btnLabel, { color: colors.foreground }]}>Change card</Text>
                          </Pressable>
                        </View>
                      </View>
  ) : null;
  const isReturnLifecycle = ["RETURN_DUE", "OVERDUE_GRACE", "OVERDUE", "SERIOUSLY_OVERDUE", "NON_RETURN_REVIEW", "RETURNED_PENDING_REVIEW"].includes(overdueStage);
    const mayOpenClaim = isOwner && !claim && !!lifecycleDetails?.actions.includes("open_claim");
    const mayRespondToClaim = isBorrower && !!lifecycleDetails?.actions.includes("respond_to_claim");
    const mayConfirmReturn =
      lifecycleDetails?.role === "owner" &&
      lifecycleDetails.actions.includes("confirm_return");
    const depositInfo = lifecycleDetails?.deposit ?? null;
    const depositPhase = resolveDepositPhase(depositInfo);
    const depositIsRefundable = depositInfo?.mode === "refundable_charge";
    const lifecycleCopy: Record<string, { title: string; borrower: string; owner: string; color: string; bg: string }> = {
      RETURN_DUE: { title: "Return due", borrower: "Your item is due back now. Please arrange the return.", owner: "The item is due back. Contact the borrower to arrange return.", color: "#b45309", bg: "#fffbeb" },
      OVERDUE_GRACE: { title: "Overdue grace", borrower: "Please arrange the return.", owner: "The item has not yet been returned. Contact the borrower to arrange return, or open a non-return claim.", color: "#b45309", bg: "#fffbeb" },
      OVERDUE: { title: "Overdue", borrower: "Please arrange the return.", owner: "The item remains overdue. Request return or arrange a handoff.", color: "#c2410c", bg: "#fff7ed" },
      SERIOUSLY_OVERDUE: { title: "Final return warning", borrower: "Return the item now. The owner may open a non-return claim if it is not returned.", owner: "The item is seriously overdue. You may report an issue for review.", color: "#b91c1c", bg: "#fef2f2" },
      NON_RETURN_REVIEW: { title: "Not returned", borrower: depositPhase === "charged" || depositPhase === "resolved" ? "Return the item or respond to the claim. Your deposit was charged because a claim was opened." : "You have not been charged. Return the item or respond if a claim is opened.", owner: "The return is under review. You may report an issue / open a claim.", color: "#b91c1c", bg: "#fef2f2" },
      RETURNED_PENDING_REVIEW: { title: "Returned — pending review", borrower: "The return is awaiting owner review. Lateness alone never charges your deposit.", owner: "Review the returned item. Report an issue if there is damage or loss.", color: "#0369a1", bg: "#eff6ff" },
    };
    // A clean return leaves nothing to review, so no banner (see returnReviewSettled).
    const returnFullyClosed = returnReviewSettled({ stage: overdueStage, claimStatuses: (lifecycle?.claims ?? []).map((c) => c.status), deposit: depositInfo });
    const stageInfo = returnFullyClosed ? undefined : lifecycleCopy[overdueStage];
    // Once the item is past its grace period the banner says plainly what has happened and what each side can do.
    const overdueClaimStage = ["OVERDUE", "SERIOUSLY_OVERDUE", "NON_RETURN_REVIEW"].includes(overdueStage);
    const overdueBannerTitle = isBorrower
      ? (lateBy ? `Return overdue: ${lateBy}` : "Return overdue")
      : (lateBy ? `Not returned: ${lateBy} overdue` : "Not returned");
    const overdueBannerText = isBorrower
      ? "Please return the item as soon as possible. The owner can open a claim against you."
      : "You can open a claim to be compensated.";

    const depositAmt = request.trustDepositAmount;
    const depositBase = request.trustDepositBaseAmount;
    const depositDiscount = request.trustDiscountPercentage;
    const coinAmt = request.shareCoinAmount;
    const depositMethodLabel = request.depositMethod === "in_app" ? "In-app" : "In-person";
    const hasFinalizedTerms = request.negotiationStatus === "terms_accepted" ||
      ["ACCEPTED", "DEPOSIT_CONFIRMED", "AWAITING_HANDOFF_CONFIRM", "IN_PROGRESS", "RETURN_REQUESTED", "COMPLETED", "COMPLETED_EARLY"].includes(status);
    // While a counter waits for an answer, the card shows the proposed dates (the web card does the same).
    const showCounterDates = hasFinalizedTerms || request.negotiationStatus === "counter_proposed";
    const bookedStartDate = showCounterDates ? (request.counterStartDate || request.startDate) : request.startDate;
    const bookedEndDate = showCounterDates ? (request.counterEndDate || request.endDate) : request.endDate;
    const handoffCompletedAt = request.actualHandoffAt || request.handoffConfirmedAt;
    const handoffIsComplete =
      !!handoffCompletedAt ||
      ["IN_PROGRESS", "RETURN_REQUESTED", "COMPLETED", "COMPLETED_EARLY"].includes(status);

    // Swaps and gifts have no deposit. They are stored with the default "in_app" method, which must not make the card wait for one
    // (the server lets a swap or gift go to handoff straight from ACCEPTED).
    const takesInAppDeposit = request.requestType !== "SWAP" && request.requestType !== "GIFT" && request.depositMethod === "in_app";

    const handoffStatuses = ["DEPOSIT_CONFIRMED", "AWAITING_HANDOFF_CONFIRM", "ACCEPTED"];
    const showHandoffForOwner =
      isOwner &&
      (handoffStatuses.includes(status)) &&
      !takesInAppDeposit;
    const showHandoffForOwnerInApp =
      isOwner && status === "DEPOSIT_CONFIRMED";
    const canConfirmOwnerHandoff = showHandoffForOwner || showHandoffForOwnerInApp;

    const showPinEntryForBorrower =
      isBorrower &&
      (status === "DEPOSIT_CONFIRMED" || status === "AWAITING_HANDOFF_CONFIRM" ||
        (status === "ACCEPTED" && !takesInAppDeposit));

    // The trust deposit is a borrow's. A rental is paid with its own button (rental, fee and security deposit in one payment), so it never
    // shows "Pay deposit" next to it.
    const showDepositNeeded =
      isBorrower && status === "ACCEPTED" && takesInAppDeposit && request.requestType === "BORROW";

    const anyMutating =
      acceptMutation.isPending || declineMutation.isPending ||
      cancelFlow.pending || acceptCounterMutation.isPending ||
      declineCounterMutation.isPending;

    return (
      <View style={[card.wrap, { backgroundColor: colors.card, borderColor: colors.border }]}>
        {/* Header: photo + name + inline details + status badge top-right */}
        <View style={card.itemRow}>
          <View style={[card.thumb, { backgroundColor: colors.muted }]}>
            {itemPhoto ? (
              <Image source={{ uri: photoUrl(itemPhoto) }} style={card.thumbImg} resizeMode="cover" />
            ) : (
              <Feather name="box" size={20} color={colors.mutedForeground} />
            )}
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            {/* Name row with status badge pushed to top-right */}
            <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
              <Text style={[card.itemName, { color: colors.foreground, flex: 1 }]} numberOfLines={2}>
                {itemName}
              </Text>
              <View style={[card.statusBadge, { backgroundColor: statusInfo.bg, flexShrink: 0 }]}>
                <Text style={[card.statusBadgeText, { color: statusInfo.color }]}>
                  {statusInfo.label}
                </Text>
              </View>
            </View>

            {/* Who / what role */}
            <View style={card.detailRow}>
              <Feather name="user" size={12} color={colors.mutedForeground} />
              <Text style={[card.detailText, card.detailTextTight, { color: colors.mutedForeground }]}>
                {isOwner && partner
                  ? `${partner.displayName || partner.username} wants to ${request.requestType === "GIFT" ? "claim gift" : (request.requestType?.toLowerCase() ?? "borrow")}`
                  : `You requested to ${request.requestType === "GIFT" ? "claim gift" : (request.requestType?.toLowerCase() ?? "borrow")}`}
              </Text>
            </View>

            {/* Dates */}
            {(bookedStartDate || bookedEndDate) && (
              <View>
                <View style={card.detailRow}>
                  <Feather name="clock" size={12} color={colors.mutedForeground} />
                  <Text style={[card.detailText, card.detailTextTight, { color: colors.mutedForeground }]}>
                    {(status === "IN_PROGRESS" || status === "RETURN_REQUESTED") ? "Booked: " : ""}
                    {fmtCalendarRange(bookedStartDate, bookedEndDate)}
                    {handoffIsComplete
                      ? ` · Handoff${handoffCompletedAt ? `: ${fmtDate(handoffCompletedAt)}` : ""}`
                      : ""}
                  </Text>
                </View>
              </View>
            )}

            {/* Expired: say so plainly */}
            {status === "EXPIRED" && request.expiredMessage && (
              <View style={card.detailRow}>
                <Feather name="clock" size={12} color={colors.mutedForeground} />
                <Text style={[card.detailText, card.detailTextTight, { color: colors.mutedForeground }]}>
                  {request.expiredMessage}
                </Text>
              </View>
            )}

            {/* Deposit method — always shown for BORROW */}
            {isBorrowType && request.depositMethod && (
              <View style={card.detailRow}>
                <Shield size={12} color={colors.mutedForeground} strokeWidth={2} />
                <Text style={[card.detailText, card.detailTextTight, { color: colors.mutedForeground }]}>
                  {handoffIsComplete
                    ? depositMethodSummaryLine(
                        request.depositMethod === "in_app" ? "in_app" : "in_person",
                        (request.depositMethod === "in_app" ? depositInfo?.amount : null) ?? depositAmt,
                        depositInfo?.currency,
                      )
                    : request.depositMethod === "in_app" && depositInfo
                    ? (depositSummaryLine(depositInfo, depositAmt != null ? Number(depositAmt) : null) ?? "Deposit: in-app")
                    : `Deposit ${request.depositMethod === "in_app" ? "in-app" : "in-person"}${depositAmt != null ? `: ${formatMoney(depositAmt)}` : ""}`}
                </Text>
              </View>
            )}

            {/* ShareCoins */}
            {coinAmt != null && (
              <View style={card.detailRow}>
                <Coins size={12} color={colors.mutedForeground} strokeWidth={2} />
                <Text style={[card.detailText, card.detailTextTight, { color: colors.mutedForeground }]}>
                  <Text style={{ color: colors.mutedForeground, fontFamily: "Inter_600SemiBold" }}>{Number.isFinite(Number(coinAmt)) ? String(Number(coinAmt)) : coinAmt}</Text>
                  {" ShareCoins"}
                </Text>
              </View>
            )}
          </View>
        </View>

        {/* Swap: what the requester offers (left) for what the owner gives (right); a counter replaces the originals */}
        {request.requestType === "SWAP" && (() => {
          const hasCounter = (request.counterSwapOwnerItemIds?.length ?? 0) > 0 || (request.counterSwapRequesterItemIds?.length ?? 0) > 0;
          const leftItems: SwapSummaryItem[] = hasCounter && request.counterSwapRequesterItems?.length
            ? request.counterSwapRequesterItems
            : (request.swapOfferedItems ?? []);
          const rightItems: SwapSummaryItem[] = hasCounter && request.counterSwapOwnerItems?.length
            ? request.counterSwapOwnerItems
            : [
                ...(request.item ? [{ id: request.item.id, name: request.item.name ?? "Item", photos: request.item.photos ?? null, tier: (request.item as { tier?: number | null }).tier }] : []),
                // The owner's other items the requester also asked for.
                ...(request.swapRequestedItems ?? []),
              ];
          if (leftItems.length === 0 && rightItems.length === 0) return null;
          const result = calcSwap(
            leftItems.reduce((sum, i) => sum + (tierSC(i.tier) ?? 0), 0),
            rightItems.reduce((sum, i) => sum + (tierSC(i.tier) ?? 0), 0),
          );
          const receives = result.offsetDirection === "you_receive";
          const renderSide = (items: SwapSummaryItem[], bg: string, border: string, text: string) => (
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              {items.map((i) => (
                <View key={i.id} style={[card.swapItem, { backgroundColor: bg, borderColor: border }]}>
                  {i.photos?.[0] ? (
                    <Image source={{ uri: photoUrl(i.photos[0]) }} style={card.swapThumb} resizeMode="cover" />
                  ) : (
                    <Package size={16} color={text} strokeWidth={1.5} />
                  )}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[card.swapItemName, { color: text }]} numberOfLines={2}>{i.name}</Text>
                    <Text style={[card.swapItemValue, { color: text }]}>{tierSC(i.tier) ?? "—"} ShareCoins</Text>
                  </View>
                </View>
              ))}
            </View>
          );
          const otherName = partner?.displayName || partner?.username || "the other member";
          // The requester pays when what they offer is worth less ("you_pay"), and receives when it is worth more.
          const requesterPays = result.offsetDirection === "you_pay";
          const viewerPays = isBorrower ? requesterPays : !requesterPays;
          const offsetLine = result.isFair
            ? null
            : viewerPays
              ? `You pay ${otherName} ${result.offset} ShareCoins.`
              : `${otherName} pays you ${result.offset} ShareCoins.`;
          return (
            <View style={[card.swapWrap, { borderTopColor: colors.border }]}>
              <View style={card.swapRow}>
                {renderSide(leftItems, "#fffbeb", "#fde68a", "#78350f")}
                <ArrowLeftRight size={18} color="#14b8a6" style={{ marginTop: 8 }} />
                {renderSide(rightItems, "#f0fdfa", "#99f6e4", "#134e4a")}
              </View>
              {offsetLine && (
                <Text style={[card.swapOffsetText, { color: colors.foreground }]}>{offsetLine}</Text>
              )}
            </View>
          );
        })()}

        {lifecycleLoading && <View style={card.lifecycleLoading}><ActivityIndicator size="small" color={colors.primary} /></View>}
        {lifecycleError && <Text style={[card.lifecycleError, { color: colors.mutedForeground }]}>Return details are temporarily unavailable.</Text>}
        {stageInfo && overdueClaimStage && (
          <View style={[card.lifecycle, { backgroundColor: stageInfo.bg, borderColor: stageInfo.color + "55" }]}>
            <View style={card.lifecycleTitleRow}>
              <Feather name="alert-circle" size={15} color={stageInfo.color} style={{ marginTop: 0.5 }} />
              <Text style={[card.lifecycleTitle, { color: stageInfo.color, flex: 1, textTransform: "none" }]}>{overdueBannerTitle}</Text>
            </View>
            <Text style={[card.lifecycleText, { color: stageInfo.color, paddingLeft: 21 }]}>{overdueBannerText}</Text>
          </View>
        )}
        {stageInfo && !overdueClaimStage && (
          <View style={[card.lifecycle, { backgroundColor: stageInfo.bg, borderColor: stageInfo.color + "55" }]}>
            <View style={card.lifecycleTitleRow}>
              <Feather name={overdueStage === "RETURNED_PENDING_REVIEW" ? "check-circle" : "alert-circle"} size={15} color={stageInfo.color} style={{ marginTop: 0.5 }} />
              <Text style={[card.lifecycleText, { color: stageInfo.color, flex: 1 }]}>
                <Text style={[card.lifecycleTitle, { color: stageInfo.color }]}>{stageInfo.title}: </Text>
                {overdueStage === "OVERDUE" && lateBy && returnDeadline
                  ? <Text style={{ fontFamily: "Inter_600SemiBold" }}>{`${lateBy} late · Due ${fmtCalendarDate(returnDeadline)}`}</Text>
                  : isBorrower
                    ? stageInfo.borrower
                    : overdueStage === "NON_RETURN_REVIEW" && lateBy
                      ? `${lateBy} overdue. You may open a claim to report an issue.`
                      : stageInfo.owner}
              </Text>
            </View>
            {returnDeadline && showReturnDeadline(overdueStage) && !(overdueStage === "NON_RETURN_REVIEW" && !isBorrower && lateBy) && !(overdueStage === "OVERDUE" && lateBy) && <Text style={[card.lifecycleText, { color: stageInfo.color, paddingLeft: 21 }]}>Return deadline: {fmtCalendarDate(returnDeadline)}{lateBy ? ` · ${lateBy} late` : ""}</Text>}
            {overdueStage !== "NON_RETURN_REVIEW" && (
              <Text style={[card.lifecycleText, { color: stageInfo.color, fontFamily: "Inter_500Medium", paddingLeft: 21 }]}>{overdueStage === "OVERDUE" ? (isBorrower ? "Return item or request an extension. The owner can now open a claim, which may charge your deposit." : "You can open a claim for the deposit if the item isn't returned.") : "Your deposit won't be charged automatically."}</Text>
            )}
          </View>
        )}
        {claim && (
          <View style={[card.claim, { borderColor: "#c7d2fe", backgroundColor: "#eef2ff" }]}>
            {isBorrower && (depositPhase === "charged" || depositPhase === "resolved") && !depositIsRefundable && (
              <View testID="claim-deposit-summary" style={{ gap: 3, paddingBottom: 6, marginBottom: 2, borderBottomWidth: 1, borderBottomColor: "#c7d2fe" }}>
                <Text style={[card.lifecycleTitle, { color: "#3730a3" }]}>{CLAIM_REVIEW_TOP.heading}</Text>
                <Text style={[card.lifecycleTitle, { color: "#b91c1c", fontSize: 15 }]}>{claimReviewChargedLabel(depositInfo?.chargedAmount ?? depositInfo?.amount, depositInfo?.currency)}</Text>
                {depositPhase === "resolved" && (
                  <Text style={[card.lifecycleText, { color: "#4338ca" }]}>
                    Refunded: {formatMoney(depositInfo?.refundedAmount ?? 0, depositInfo?.currency)} · Awarded to owner: {formatMoney(depositInfo?.retainedAmount ?? 0, depositInfo?.currency)}
                  </Text>
                )}
                <Text style={[card.lifecycleTitle, { color: "#3730a3", marginTop: 4 }]}>{CLAIM_REVIEW_TOP.whyTitle}</Text>
                <Text style={[card.lifecycleText, { color: "#4338ca" }]}>{CLAIM_REVIEW_TOP.whyBody}</Text>
                {depositPhase === "charged" && (
                  <>
                    <Text style={[card.lifecycleTitle, { color: "#3730a3", marginTop: 4 }]}>{CLAIM_REVIEW_TOP.nextTitle}</Text>
                    <Text style={[card.lifecycleText, { color: "#4338ca" }]}>{CLAIM_REVIEW_TOP.nextBody}</Text>
                  </>
                )}
              </View>
            )}
            {isOwner && !isBorrower && (depositPhase === "charged" || depositPhase === "resolved") && (
              <Text testID="claim-owner-deposit-state" style={[card.lifecycleText, { color: "#4338ca", fontFamily: "Inter_600SemiBold" }]}>
                {depositPhase === "charged"
                  ? claimOpenedOwnerLine(depositInfo?.chargedAmount ?? depositInfo?.amount)
                  : claimResolvedOwnerLine(depositInfo?.refundedAmount ?? 0, depositInfo?.retainedAmount ?? 0, depositInfo?.currency)}
              </Text>
            )}
            <Text style={[card.lifecycleTitle, { color: "#3730a3" }]}>Claim #{claim.id} · {claim.status.replace(/_/g, " ")}</Text>
            <Text style={[card.lifecycleText, { color: "#4338ca" }]}>{claim.claimType.replace(/_/g, " ")} · Requested {formatMoney(claim.requestedAmount, depositInfo?.currency)}{claim.approvedAmount != null ? ` · Approved ${formatMoney(claim.approvedAmount, depositInfo?.currency)}` : ""}</Text>
            <Text style={[card.lifecycleText, { color: "#4338ca" }]}>{claim.reason}</Text>
            {claim.responseDeadlineAt && claim.status === "CUSTOMER_RESPONSE_PENDING" && <Text style={[card.lifecycleText, { color: "#4338ca" }]}>Respond by {fmtDate(claim.responseDeadlineAt)}</Text>}
            {claim.decisionReason && <Text style={[card.lifecycleText, { color: "#4338ca" }]}>Decision note: {claim.decisionReason}</Text>}
            {claim.settlementStatus && <Text style={[card.lifecycleText, { color: "#4338ca" }]}>Claim status: {claim.settlementStatus.replace(/_/g, " ")}</Text>}
            {!!claim.borrowerResponse && <Text testID="claim-borrower-response" style={[card.lifecycleText, { color: "#4338ca" }]}>{isBorrower ? "Your response" : "Borrower's response"}: {claim.borrowerResponse}</Text>}
            <ConditionPhotosRow photos={claimConditionPhotos?.photos} testID="claim-condition-photos" />
            {!!claim.borrowerEvidence?.length && <Text testID="claim-borrower-photos" style={[card.lifecycleText, { color: "#4338ca" }]}>{isBorrower ? "Your photos" : "Borrower's photos"}: {claim.borrowerEvidence.length}</Text>}
            {mayRespondToClaim && claim.status === "CUSTOMER_RESPONSE_PENDING" && (
              <Pressable testID="respond-to-claim" onPress={() => setShowClaimResponse(true)}
                style={[card.btn, { backgroundColor: "#4f46e5", borderColor: "#4f46e5", marginTop: 3 }]}>
                <Text style={[card.btnLabel, { color: "#fff" }]}>Respond to claim</Text>
              </Pressable>
            )}
          </View>
        )}

        {/* ── Optional pickup condition photos ── */}
        {conditionPhotos?.canAdd && (
          <ConditionPhotosLink colors={colors} onPress={() => setShowConditionSheet(true)} />
        )}

        {/* ── Actions ── */}
        {!isTerminal && (
          <View style={[card.actionsWrap, { borderTopColor: colors.border }]}>
            {isReturnLifecycle && (
              <View style={{ gap: 8 }}>
                {isOwner && hasPendingExtension && pendingExtension && (
                  <View style={[card.counterBanner, { backgroundColor: "#fffbeb", borderColor: "#fcd34d" }]}>
                    <Text style={[card.counterBannerTitle, { color: "#92400e" }]}>Extension requested</Text>
                    <Text style={[card.counterBannerText, { color: "#78350f" }]}>Requested return: {fmtCalendarDate(pendingExtension.requestedEndDate)}</Text>
                    <View style={[card.btnRow, { marginTop: 5 }]}>
                      <Pressable testID="approve-overdue-extension" style={[card.btn, { flex: 1, backgroundColor: PRIMARY, borderColor: PRIMARY }]} disabled={respondExtensionMutation.isPending} onPress={() => respondExtensionMutation.mutate("accept")}>
                        <Text style={[card.btnLabel, { color: "#fff" }]}>{extensionAcceptLabel(pendingExtension?.rentalAmount).replace("Accept", "Approve")}</Text>
                      </Pressable>
                      <Pressable testID="decline-overdue-extension" style={[card.btn, { flex: 1, borderColor: colors.border }]} disabled={respondExtensionMutation.isPending} onPress={() => respondExtensionMutation.mutate("decline")}>
                        <Text style={[card.btnLabel, { color: colors.foreground }]}>Decline</Text>
                      </Pressable>
                    </View>
                  </View>
                )}
                {mayOpenClaim && <Pressable testID="open-claim" style={[card.btn, card.btnCompact, { backgroundColor: "#dc2626", borderColor: "#dc2626" }]} onPress={() => setShowClaimSheet(true)}>
                  <Feather name="flag" size={12} color="#fff" /><Text style={[card.btnLabel, card.btnLabelCompact, { color: "#fff" }]}>Report an issue / Open a claim</Text>
                </Pressable>}
                <Pressable testID="arrange-return" style={[card.btn, card.btnCompact, { borderColor: colors.border }]} onPress={() => setText(isBorrower ? "I'd like to arrange the return. What time works for handoff?" : "Please arrange return of the item. What time can you hand it back?")}>
                  <Feather name="message-circle" size={12} color={colors.foreground} /><Text style={[card.btnLabel, card.btnLabelCompact, { color: colors.foreground }]}>{isBorrower ? "Contact owner" : "Contact borrower"}</Text>
                </Pressable>
                {isBorrower && overdueStage !== "RETURNED_PENDING_REVIEW" && (
                  <Pressable testID="overdue-return" style={[card.btn, card.btnCompact, { backgroundColor: "#2563eb", borderColor: "#2563eb" }]} onPress={() => setShowReturnSheet(true)}>
                    <Feather name="rotate-ccw" size={12} color="#fff" /><Text style={[card.btnLabel, card.btnLabelCompact, { color: "#fff" }]}>Confirm / request return</Text>
                  </Pressable>
                )}
                {isBorrower && request.requestType !== "RENT" && ["RETURN_DUE", "OVERDUE_GRACE", "OVERDUE", "SERIOUSLY_OVERDUE"].includes(overdueStage) && !hasPendingExtension && !hasAcceptedExtension && (
                  <Pressable
                    testID="need-more-time"
                    style={{ alignItems: "center", paddingVertical: 2 }}
                    disabled={requestExtensionMutation.isPending}
                    onPress={() => setShowExtensionSheet(true)}
                  >
                    <Text style={{ color: colors.mutedForeground, fontSize: 12, fontFamily: "Inter_700Bold" }}>Need more time?</Text>
                  </Pressable>
                )}
                {isBorrower && request.requestType !== "RENT" && hasPendingExtension && (
                  <Text style={[{ fontSize: 12, fontFamily: "Inter_400Regular", textAlign: "center" as const }, { color: "#92400e" }]}>
                    Extension pending owner approval
                  </Text>
                )}
                {isBorrower && failedExtensionBanner}
              </View>
            )}

            {/* Counter-proposal received: Accept or Decline counter */}
            {hasPendingCounter && (
              <>
                <View style={[card.counterBanner, { backgroundColor: "#fffbeb", borderColor: "#fcd34d" }]}>
                  <Text style={[card.counterBannerTitle, { color: "#92400e" }]}>Counter-proposal received</Text>
                </View>
                <View style={card.btnRow}>
                  <Pressable
                    testID="accept-counter"
                    style={[card.btn, { backgroundColor: PRIMARY, borderColor: PRIMARY, flex: 1, opacity: acceptBlockedByOther ? 0.45 : 1 }]}
                    onPress={() => acceptCounterMutation.mutate()}
                    disabled={anyMutating || acceptBlockedByOther}
                    accessibilityState={{ disabled: anyMutating || acceptBlockedByOther }}
                  >
                    {acceptCounterMutation.isPending
                      ? <ActivityIndicator size="small" color="#fff" />
                      : <Text style={[card.btnLabel, { color: "#fff" }]}>Accept</Text>
                    }
                  </Pressable>
                  {(request.counterRound ?? 0) < 2 && request.requestType !== "GIFT" && (
                    <Pressable
                      style={[card.btn, { borderColor: "transparent", backgroundColor: "#fef3c7", flex: 1 }]}
                      onPress={() => setShowCounterSheet(true)}
                      disabled={anyMutating}
                    >
                      <Text style={[card.btnLabel, { color: "#b45309" }]}>Counter</Text>
                    </Pressable>
                  )}
                  <Pressable
                    style={[card.btn, { borderColor: colors.border, flex: 1 }]}
                    onPress={() => declineCounterMutation.mutate()}
                    disabled={anyMutating}
                  >
                    <Text style={[card.btnLabel, { color: colors.foreground }]}>Decline</Text>
                  </Pressable>
                </View>
              </>
            )}

            {/* I sent a counter — waiting for the other side to respond */}
            {iSentCounter && (
              <View style={[card.counterBanner, { backgroundColor: "#fffbeb", borderColor: "#fcd34d" }]}>
                <Text style={[card.counterBannerTitle, { color: "#92400e" }]}>
                  ⏳ Waiting for their response
                </Text>
              </View>
            )}

            {/* Terms accepted — owner can now accept */}
            {request.negotiationStatus === "terms_accepted" && isOwner && status === "PENDING" && (
              <View style={[card.counterBanner, { backgroundColor: "#f0fdf4", borderColor: "#bbf7d0" }]}>
                <Text style={[card.counterBannerTitle, { color: "#15803d" }]}>
                  ✓ Requester accepted your proposed terms. You can now accept the request.
                </Text>
              </View>
            )}

            {/* PENDING: no counter active, and not waiting on our own counter */}
            {status === "PENDING" && !hasPendingCounter && !iSentCounter && (
              <View style={card.btnRow}>
                {isOwner && (
                  <>
                    {/* When the dates have passed there is no Accept at all: the message below stands in its place. */}
                    {!acceptBlockedByDates(request) && (
                      <Pressable
                        testID="accept-request"
                        style={[card.btn, { backgroundColor: PRIMARY, borderColor: PRIMARY, flex: 1, opacity: acceptBlockedByOther ? 0.45 : 1 }]}
                        onPress={() => acceptMutation.mutate()}
                        disabled={anyMutating || acceptBlockedByOther}
                        accessibilityState={{ disabled: anyMutating || acceptBlockedByOther }}
                      >
                        {acceptMutation.isPending
                          ? <ActivityIndicator size="small" color="#fff" />
                          : <Text style={[card.btnLabel, { color: "#fff" }]}>{extensionAcceptLabel(pendingExtension?.rentalAmount)}</Text>
                        }
                      </Pressable>
                    )}
                    {request.requestType !== "GIFT" && (
                      <Pressable
                        style={[card.btn, { borderColor: "transparent", backgroundColor: "#fef3c7", flex: 1 }]}
                        onPress={() => setShowCounterSheet(true)}
                        disabled={anyMutating}
                      >
                        <Text style={[card.btnLabel, { color: "#b45309" }]}>Counter</Text>
                      </Pressable>
                    )}
                    <Pressable
                      style={[card.btn, { borderColor: colors.border, flex: 1 }]}
                      onPress={() =>
                        Alert.alert("Decline request?", "The borrower will be notified.", [
                          { text: "Cancel", style: "cancel" },
                          { text: "Decline", style: "destructive", onPress: () => declineMutation.mutate() },
                        ])
                      }
                      disabled={anyMutating}
                    >
                      {declineMutation.isPending
                        ? <ActivityIndicator size="small" color={colors.foreground} />
                        : <Text style={[card.btnLabel, { color: colors.foreground }]}>Decline</Text>
                      }
                    </Pressable>
                  </>
                )}
                {/* Borrower: PENDING = free cancel, shown as plain text link (mirrors web) */}
                {isBorrower &&
                  !iSentCounter &&
                  request.negotiationStatus !== "terms_accepted" && (
                  <Pressable
                    onPress={() => startCancel("requester")}
                    disabled={anyMutating}
                    style={{ paddingVertical: 4 }}
                  >
                    {cancelFlow.pending
                      ? <ActivityIndicator size="small" color={colors.mutedForeground} />
                      : <Text style={[card.btnLabel, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>Cancel</Text>
                    }
                  </Pressable>
                )}
              </View>
            )}
            {acceptBlockedByOther && !acceptBlockedByDates(request) && (
              <Text testID="accept-blocked-message" style={[card.counterBannerText, { color: "#b45309" }]}>
                {ITEM_HAS_ACCEPTED_REQUEST_MESSAGE}
              </Text>
            )}
            {isOwner && acceptBlockedByDates(request) &&
              !hasPendingCounter && !iSentCounter && (
              <Text style={[card.counterBannerText, { color: "#b45309" }]}>
                {REQUEST_DATES_PASSED_MESSAGE}
              </Text>
            )}

            {/* RENT + ACCEPTED: the one payment for the rental, the fee and the security deposit */}
            {isBorrower && status === "ACCEPTED" && request.requestType === "RENT" && (
              <Pressable
                style={[card.btn, { backgroundColor: "#16a34a", borderColor: "#16a34a" }]}
                onPress={() => setShowRentalSheet(true)}
                disabled={anyMutating}
              >
                <CreditCard size={14} color="#fff" strokeWidth={2} />
                <Text style={[card.btnLabel, { color: "#fff" }]}>Pay & confirm rental</Text>
              </Pressable>
            )}

            {/* EXPIRED: the borrower can start over with the old details filled in */}
            {status === "EXPIRED" && isBorrower && request.canRequestAgain && request.item?.id != null && (
              <Pressable
                style={[card.btn, { backgroundColor: colors.primary, borderColor: colors.primary }]}
                onPress={() =>
                  router.push({
                    pathname: "/item/[id]",
                    params: { id: String(request.item!.id), requestAgain: request.requestType },
                  } as never)
                }
              >
                <Feather name="rotate-ccw" size={14} color="#fff" />
                <Text style={[card.btnLabel, { color: "#fff" }]}>Request again</Text>
              </Pressable>
            )}

            {/* ACCEPTED + in_app deposit: borrower pays deposit */}
            {showDepositNeeded && (
              <Pressable
                style={[card.btn, { backgroundColor: "#0d9488", borderColor: "#0d9488" }, payDepositButton(request as any).disabled && { opacity: 0.5 }]}
                onPress={() => setShowDepositSheet(true)}
                disabled={anyMutating || payDepositButton(request as any).disabled}
                testID="button-pay-deposit"
              >
                <Shield size={14} color="#fff" strokeWidth={2} />
                <Text style={[card.btnLabel, { color: "#fff" }]}>
                  {payDepositButton(request as any, "Pay deposit").label}
                </Text>
              </Pressable>
            )}

            {/* ACCEPTED + in_app deposit: owner waits */}
            {isOwner && status === "ACCEPTED" && takesInAppDeposit && (
              <View style={[card.infoBanner, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                <Text style={[card.infoBannerText, { color: colors.mutedForeground }]}>
                  {ownerWaitingText(request as any)}
                </Text>
              </View>
            )}

            {/* Owner shows the borrower the handoff code; the borrower submits it. */}
            {canConfirmOwnerHandoff && (
              <Pressable
                style={[card.btn, { backgroundColor: "#4f46e5", borderColor: "#4f46e5" }]}
                onPress={() => setShowHandoffSheetOwner(true)}
                disabled={anyMutating}
              >
                <Feather name="key" size={14} color="#fff" />
                <Text style={[card.btnLabel, { color: "#fff" }]}>Show handoff code</Text>
              </Pressable>
            )}

            {/* Borrower: enter handoff code (opens HandoffSheet) */}
            {showPinEntryForBorrower && !hasPendingCounter && (
              <Pressable
                style={[card.btn, { backgroundColor: "#4f46e5", borderColor: "#4f46e5" }]}
                onPress={() => setShowHandoffSheetBorrower(true)}
              >
                <Text style={[card.btnLabel, { color: "#fff" }]}>Enter handoff code</Text>
              </Pressable>
            )}

            {/* Cancel comes last, below the handoff code buttons. A swap or gift stops showing it once either person confirms the handoff. */}
            {/* DEPOSIT_CONFIRMED: borrower can still cancel. BORROW/RENT go straight to the server, which
                asks for the -5 to be acknowledged when the deposit is in place; SWAP/GIFT confirm first. */}
            {status === "DEPOSIT_CONFIRMED" && isBorrower && !handoffUnderway && (
              <Pressable
                style={{ alignItems: "center", paddingVertical: 2, marginTop: -8 }}
                onPress={() => startCancel("requester")}
                disabled={anyMutating}
              >
                {cancelFlow.pending
                  ? <ActivityIndicator size="small" color={colors.mutedForeground} />
                  : <Text style={[card.btnLabel, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>Cancel</Text>
                }
              </Pressable>
            )}

            {/* GIFT owner: cancel an accepted gift (e.g. receiver never showed up) */}
            {isOwner && request.requestType === "GIFT" && status === "ACCEPTED" && !handoffUnderway && (
              <Pressable
                style={{ alignItems: "center", paddingVertical: 2, marginTop: -8 }}
                onPress={() => startCancel("owner")}
                disabled={anyMutating}
              >
                {cancelFlow.pending
                  ? <ActivityIndicator size="small" color={colors.mutedForeground} />
                  : <Text style={[card.btnLabel, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>Cancel</Text>
                }
              </Pressable>
            )}

            {/* Owner: cancel an accepted BORROW/RENT (free unless the borrower's deposit is in place; then the server asks
                for the -5 to be acknowledged) or SWAP (asks first; never penalised: cancelling tells the other person you are not coming). */}
            {isOwner && request.requestType !== "GIFT" &&
              cancelAction({ requestType: request.requestType ?? "", status, role: "owner", handoffConfirmed: handoffUnderway }) !== "none" && (
              <Pressable
                style={{ alignItems: "center", paddingVertical: 2, marginTop: -8 }}
                onPress={() => startCancel("owner")}
                disabled={anyMutating}
                testID="owner-cancel-request"
              >
                {cancelFlow.pending
                  ? <ActivityIndicator size="small" color={colors.mutedForeground} />
                  : <Text style={[card.btnLabel, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>Cancel</Text>
                }
              </Pressable>
            )}

            {/* ACCEPTED: borrower can always cancel before deposit or handoff */}
            {status === "ACCEPTED" && isBorrower && !handoffUnderway && (
              <Pressable
                style={{ alignItems: "center", paddingVertical: 2, marginTop: -8 }}
                onPress={() => startCancel("requester")}
                disabled={anyMutating}
              >
                {cancelFlow.pending
                  ? <ActivityIndicator size="small" color={colors.foreground} />
                  : <Text style={[card.btnLabel, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>Cancel</Text>
                }
              </Pressable>
            )}

            {/* IN_PROGRESS — borrower */}
            {status === "IN_PROGRESS" && isBorrower && !isReturnLifecycle && (
              <View style={{ gap: 8 }}>
                <Pressable
                  style={[card.btn, { backgroundColor: "#2563eb", borderColor: "#2563eb" }]}
                  onPress={() => setShowReturnSheet(true)}
                  disabled={anyMutating}
                >
                  <Feather name="rotate-ccw" size={14} color="#fff" />
                  <Text style={[card.btnLabel, { color: "#fff" }]}>Return item</Text>
                </Pressable>

                {/* The extension request is the initial advance communication.
                    After approval, its revised date becomes the due date. */}
                {allowsPreDueExtension && (
                  <>
                    {!hasPendingExtension && !hasAcceptedExtension && <Pressable
                      testID="need-more-time"
                      style={{ alignItems: "center", paddingVertical: 2 }}
                      disabled={requestExtensionMutation.isPending}
                      onPress={() => setShowExtensionSheet(true)}
                    >
                      <Text style={{ color: colors.mutedForeground, fontSize: 12, fontFamily: "Inter_700Bold" }}>Need more time?</Text>
                    </Pressable>}
                    {hasPendingExtension && (
                      <Text style={[{ fontSize: 12, fontFamily: "Inter_400Regular", textAlign: "center" as const }, { color: "#92400e" }]}>
                        Extension pending owner approval
                      </Text>
                    )}
                    {failedExtensionBanner}
                    {hasAcceptedExtension && (
                      <Text style={[{ fontSize: 12, fontFamily: "Inter_400Regular", textAlign: "center" as const }, { color: colors.mutedForeground }]}>
                        Extension approved — the revised date is now your due date.
                      </Text>
                    )}
                  </>
                )}

                {/* A follow-up is available after the approved extension,
                    including once the revised due date has passed. It informs
                    the owner but never adds a second trust-score credit. */}
                {hasAcceptedExtension && (
                  <>
                    <Pressable
                      style={[
                        card.btn,
                        {
                          borderColor: request.returnDelayFollowUpNotifiedAt ? colors.border : "#f59e0b",
                          backgroundColor: request.returnDelayFollowUpNotifiedAt ? colors.muted : "#fffbeb",
                          opacity: request.returnDelayFollowUpNotifiedAt ? 0.55 : 1,
                        },
                      ]}
                      disabled={!!request.returnDelayFollowUpNotifiedAt || notifyDelayMutation.isPending}
                      onPress={() => notifyDelayMutation.mutate()}
                    >
                      {notifyDelayMutation.isPending ? (
                        <ActivityIndicator size="small" color="#92400e" />
                      ) : (
                        <>
                          <Feather name="alert-triangle" size={14} color="#92400e" />
                          <Text style={[card.btnLabel, { color: "#92400e" }]}>Still running late?</Text>
                        </>
                      )}
                    </Pressable>
                    {request.returnDelayFollowUpNotifiedAt && (
                      <Text style={[{ fontSize: 12, fontFamily: "Inter_400Regular", textAlign: "center" as const }, { color: colors.mutedForeground }]}>
                        Owner notified that you may still be running late.
                      </Text>
                    )}
                  </>
                )}
              </View>
            )}

            {/* IN_PROGRESS — owner */}
            {status === "IN_PROGRESS" && isOwner && !isReturnLifecycle && (
              <View style={{ gap: 8 }}>
                <View style={[card.infoBanner, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                  <Text style={[card.infoBannerText, { color: colors.foreground, fontFamily: "Inter_600SemiBold", marginBottom: 3 }]}>
                    Handoff completed
                  </Text>
                  <Text style={[card.infoBannerText, { color: colors.mutedForeground }]}>
                    The item is with the borrower. You'll be notified when they initiate a return.
                  </Text>
                </View>

                {failedExtension && (
                  <View style={[card.infoBanner, { backgroundColor: "#fef2f2", borderColor: "#fca5a5" }]}>
                    <Text style={[card.infoBannerText, { color: "#7f1d1d" }]}>Payment failed, return date unchanged.</Text>
                  </View>
                )}

                {/* Pending extension request from borrower */}
                {hasPendingExtension && pendingExtension && (
                  <View style={[card.counterBanner, { backgroundColor: "#fffbeb", borderColor: "#fcd34d" }]}>
                    <Text style={[card.counterBannerTitle, { color: "#92400e" }]}>
                      Extension requested: {pendingExtension.message}
                    </Text>
                    <Text style={[card.counterBannerText, { color: "#78350f" }]}>
                      New return date: {fmtCalendarDate(pendingExtension.requestedEndDate)}
                    </Text>
                    <View style={[card.btnRow, { marginTop: 6 }]}>
                      <Pressable
                        style={[card.btn, { backgroundColor: PRIMARY, borderColor: PRIMARY, flex: 1 }]}
                        onPress={() => respondExtensionMutation.mutate("accept")}
                        disabled={respondExtensionMutation.isPending}
                      >
                        {respondExtensionMutation.isPending
                          ? <ActivityIndicator size="small" color="#fff" />
                          : <Text style={[card.btnLabel, { color: "#fff" }]}>Accept</Text>
                        }
                      </Pressable>
                      <Pressable
                        style={[card.btn, { borderColor: colors.border, flex: 1 }]}
                        onPress={() => respondExtensionMutation.mutate("decline")}
                        disabled={respondExtensionMutation.isPending}
                      >
                        <Text style={[card.btnLabel, { color: colors.foreground }]}>Decline</Text>
                      </Pressable>
                    </View>
                  </View>
                )}
              </View>
            )}

            {/* RETURN_REQUESTED */}
            {mayConfirmReturn && (
              <Pressable
                testID="confirm-return"
                style={[card.btn, card.btnCompact, { backgroundColor: "#16a34a", borderColor: "#16a34a" }]}
                onPress={() => setShowConfirmReturnSheet(true)}
                disabled={anyMutating}
              >
                <Feather name="check-circle" size={12} color="#fff" />
                <Text style={[card.btnLabel, card.btnLabelCompact, { color: "#fff" }]}>Confirm return</Text>
              </Pressable>
            )}
            {mayConfirmReturn && (
              <Pressable
                testID="return-not-received"
                style={{ alignItems: "center", paddingVertical: 2, marginTop: -6 }}
                onPress={() =>
                  Alert.alert(notReceivedPrompt(request.requestType).title, notReceivedPrompt(request.requestType).message, [
                    { text: "Cancel", style: "cancel" },
                    { text: "Not received", style: "destructive", onPress: () => notReceivedMutation.mutate() },
                  ])
                }
                disabled={anyMutating || notReceivedMutation.isPending}
              >
                <Text style={{ color: colors.mutedForeground, fontSize: 12, fontFamily: "Inter_700Bold" }}>Not received</Text>
              </Pressable>
            )}
            {status === "RETURN_REQUESTED" && isBorrower && (
              <View style={[card.infoBanner, { backgroundColor: "#f0fdf4", borderColor: "#bbf7d0" }]}>
                <Text style={[card.infoBannerText, { color: "#15803d" }]}>
                  Return initiated — waiting for the owner to confirm receipt.
                </Text>
              </View>
            )}
          </View>
        )}

      </View>
    );
  }

  // ── Render ────────────────────────────────────────────────────────────────────
  const activeStatus = getActiveStatus(partner?.lastActiveAt ?? null);
  const partnerName = partner ? partner.displayName || partner.username : "";
  const initials = partner ? getInitials(partner.displayName, partner.username) : "?";
  const reversed = messages
  ? [...messages].reverse().filter((msg) => {
      if (msg.messageType === "system") {
        // The counter event card already conveys the proposed terms. Do not
        // render legacy duplicate system stamps in existing conversations.
        if (msg.content.startsWith("📋 New terms proposed for")) return false;
        // Acceptance events are now rendered once as lifecycle events; hide
        // redundant stamps created by older builds.
        if (msg.content.startsWith("✅ Your ") && msg.content.includes(" was accepted")) return false;

        const visibleTo = msg.metadata?.visibleToUserId as number | undefined;
        if (visibleTo && visibleTo !== user?.id) return false;
      }
      return true;
    })
  : [];
  const topPad = isWeb ? 67 : insets.top;
  const hasRating = partner && (partner.reviewCount ?? 0) > 0;
  const hasSubtext = hasRating || activeStatus || partner?.responseTime;

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: colors.background }]}
      behavior="padding"
      keyboardVerticalOffset={0}
    >
      {/* Header */}
      <View
        style={[
          styles.header,
          { paddingTop: topPad + 8, backgroundColor: colors.background, borderBottomColor: colors.border },
        ]}
      >
        <Pressable style={styles.backBtn} onPress={() => router.back()} hitSlop={10}>
          <Feather name="chevron-left" size={24} color={colors.foreground} />
        </Pressable>

        <View style={styles.avatarWrap}>
          <View style={[styles.avatar, { backgroundColor: colors.primary + "25" }]}>
            {partner?.profilePhoto ? (
              <Image source={{ uri: photoUrl(partner.profilePhoto) }} style={styles.avatarImg} />
            ) : (
              <Text style={[styles.avatarText, { color: colors.primary }]}>{initials}</Text>
            )}
          </View>
          {activeStatus?.isNow && (
            <View style={[styles.activeDot, { backgroundColor: "#22c55e", borderColor: colors.background }]} />
          )}
        </View>

        <View style={styles.headerMeta}>
          <Pressable
            style={styles.nameRow}
            onPress={() => router.push(`/profile/${id}` as never)}
            hitSlop={6}
          >
            {({ hovered }: { hovered?: boolean }) => (
              <>
                <Text
                  style={[styles.partnerName, { color: colors.foreground }, hovered ? { textDecorationLine: "underline" } : null]}
                  numberOfLines={1}
                >
                  {partnerName || "Loading…"}
                </Text>
                {partner?.isVerified && (
                  <View style={{ width: 18, height: 18 }} accessibilityRole="image" accessibilityLabel="ID and payment method verified">
                    <MaterialCommunityIcons name="check-decagram" size={22} color="white" style={{ position: "absolute", top: -2, left: -2 }} />
                    <MaterialCommunityIcons name="check-decagram" size={18} color="#0DCEA1" style={{ position: "absolute" }} />
                  </View>
                )}
              </>
            )}
          </Pressable>

          {hasSubtext && (
            <View style={styles.metaRow}>
              {hasRating && (
                <>
                  <Feather name="star" size={11} color="#f59e0b" />
                  <Text style={[styles.metaText, { color: colors.foreground }]}>
                    {Number(partner!.averageRating).toFixed(1)}
                  </Text>
                  <Text style={[styles.metaText, { color: colors.mutedForeground }]}>
                    ({partner!.reviewCount})
                  </Text>
                </>
              )}
              {hasRating && (activeStatus || partner?.responseTime) && (
                <Text style={[styles.metaSep, { color: colors.mutedForeground }]}>·</Text>
              )}
              {activeStatus && (
                <Text style={[styles.metaText, { color: activeStatus.isNow ? "#16a34a" : colors.mutedForeground }]}>
                  {activeStatus.label}
                </Text>
              )}
              {activeStatus && partner?.responseTime && (
                <Text style={[styles.metaSep, { color: colors.mutedForeground }]}>·</Text>
              )}
              {!activeStatus && partner?.responseTime && (
                <Text style={[styles.metaText, { color: colors.mutedForeground }]} numberOfLines={1}>
                  {partner.responseTime}
                </Text>
              )}
            </View>
          )}
        </View>

        <Pressable
          testID="chat-more"
          accessibilityRole="button"
          accessibilityLabel="Report or block"
          hitSlop={10}
          style={{ paddingHorizontal: 6, paddingVertical: 4 }}
          onPress={() => moderation.userMenu(parseInt(id ?? "0"), partnerName || "this person")}
        >
          <Feather name="more-vertical" size={22} color={colors.foreground} />
        </Pressable>
      </View>

      {/* Request card (pinned between header and messages, always shown in full) */}
      {request && (
        <View
          style={[styles.cardScroll, { borderBottomColor: colors.border, padding: 12 }]}
          testID="pinned-request-card"
        >
          {renderRequestCard()}
        </View>
      )}
      {reqId && !request && (
        <View style={[styles.cardScroll, { borderBottomColor: colors.border, padding: 12 }]}>
          {requestsLoading || inboxLoading || archivedLoading ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : fallbackThread ? (
            <View style={[card.wrap, { borderColor: colors.border, backgroundColor: colors.card }]}>
              <View style={card.itemRow}>
                {fallbackThread.itemPhoto ? (
                  <Image source={{ uri: photoUrl(fallbackThread.itemPhoto) }} style={card.thumbImg} />
                ) : null}
                <View style={{ flex: 1 }}>
                  <Text style={[card.itemName, { color: colors.foreground }]}>{fallbackThread.itemName}</Text>
                  <Text style={[card.detailText, { color: colors.mutedForeground }]}>
                    {getStatusInfo(fallbackThread.requestStatus).label}
                    {lifecycle?.lifecycle.stage ? ` · ${lifecycle.lifecycle.stage.replace(/_/g, " ").toLowerCase()}` : ""}
                  </Text>
                </View>
              </View>
              <View style={[card.detailsWrap, { borderTopColor: colors.border }]}>
                <Text style={{ fontSize: 12, fontFamily: "Inter_400Regular", lineHeight: 17, color: colors.mutedForeground }}>
                  {requestsError ? "Full request details could not load." : "Loading request details."}
                </Text>
                <Pressable onPress={() => refetchRequests()} testID="retry-request-card">
                  <Text style={{ color: colors.primary, fontFamily: "Inter_600SemiBold" }}>Retry details</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View>
              <Text style={{ color: colors.foreground }}>
                {requestsError ? "Could not load this item request." : "This item request is unavailable."}
              </Text>
              <Pressable onPress={() => refetchRequests()} testID="retry-request-card">
                <Text style={{ color: colors.primary, fontFamily: "Inter_600SemiBold" }}>Retry</Text>
              </Pressable>
            </View>
          )}
        </View>
      )}
      {!reqId && (
        <Pressable
          style={[styles.cardScroll, { borderBottomColor: colors.border, padding: 12 }]}
          onPress={() => router.push("/(tabs)/inbox" as never)}
        >
          <Text style={{ color: colors.mutedForeground }}>
            Open an item conversation from Inbox to see its pinned request card.
          </Text>
        </Pressable>
      )}

      {/* Messages */}
      {isLoading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : (
        <FlatList
          ref={flatListRef}
          data={reversed}
          keyExtractor={(m) => m.id.toString()}
          inverted
          contentContainerStyle={styles.messageList}
          renderItem={({ item: msg }) => {
            const isMe = msg.senderId === user?.id;

            // ── Event messages (request_accepted, counter_proposed, etc.) ──────
            if (msg.messageType === "event") {
              const et = msg.metadata?.eventType as string | undefined;
              const iActor = msg.senderId === user?.id;
              const actorName = partner?.displayName || partner?.username || "";
              const actor = iActor ? "You" : actorName;

              const extDate = msg.metadata?.requestedEndDate as string | undefined;
              const eventLabel =
                et === "request_accepted" ? `✅ ${actor} accepted the request` :
                et === "request_declined" ? `❌ ${actor} declined the request` :
                et === "request_cancelled" ? `🚫 ${actor} cancelled the request` :
                et === "terms_accepted" ? `✅ ${actor} accepted the new terms` :
                et === "terms_declined" ? `❌ ${actor} declined the new terms` :
                et === "handoff_confirmed" ? "🤝 Handoff confirmed" :
                et === "deposit_confirmed" ? depositConfirmedStamp(msg.metadata as { mode?: string | null }) :
                et === "deposit_released" ? depositReleasedStamp(msg.metadata as { depositMode?: string | null; amount?: number | string | null; processingFeeRefunded?: boolean; rentalFeeRefunded?: boolean } | undefined, msg.senderId === (user as any)?.id) :
                et === "extension_accepted" ? `✅ Extension accepted${extDate ? ` — new return date: ${fmtCalendarDate(extDate)}` : ""}` :
                et === "extension_declined" ? `❌ Extension declined` :
                et === "extension_requested" ? null :
                et === "counter_proposed" ? null :
                msg.content;

              // The extension-requested card: the history entry, and for the owner, while it is the pending request, Accept / Decline right here
              // (a rental extension shows its price: "Accept ($20)"; accepting charges the renter's saved card).
              const extensionCard = et === "extension_requested" && msg.metadata
                ? (() => {
                    const days = msg.metadata.days as number | undefined;
                    const reqEndDate = msg.metadata.requestedEndDate as string | undefined;
                    const amount = Number(msg.metadata.amount ?? 0);
                    const fee = Number(msg.metadata.processingFee ?? 0);
                    const isPendingHere = !!pendingExtension && pendingExtension.id === (msg.metadata.extensionId as number | undefined);
                    const canAnswer = isOwner && !isBorrower && isPendingHere;
                    return (
                      <View style={[card.counterBanner, { backgroundColor: "#fffbeb", borderColor: "#fcd34d", marginTop: 6 }]}>
                        <Text style={[card.counterBannerTitle, { color: "#92400e" }]}>
                          ⏳ {iActor ? "You requested" : `${actorName} requested`} +{days} day{days !== 1 ? "s" : ""}
                        </Text>
                        {reqEndDate && (
                          <Text style={[card.counterBannerText, { color: "#78350f" }]}>
                            New return date: {fmtCalendarDate(reqEndDate)}
                          </Text>
                        )}
                        {amount > 0 && (
                          <Text style={[card.counterBannerText, { color: "#78350f" }]}>
                            {iActor
                              ? `${extensionMoney(amount)} + $${fee.toFixed(2)} fee, charged only if the owner accepts`
                              : `${extensionMoney(amount)} for the extra days, charged to the renter when you accept`}
                          </Text>
                        )}
                        {canAnswer && (
                          <View style={[card.btnRow, { marginTop: 6 }]}>
                            <Pressable
                              testID="chat-card-accept-extension"
                              style={[card.btn, { backgroundColor: PRIMARY, borderColor: PRIMARY, flex: 1 }]}
                              disabled={respondExtensionMutation.isPending}
                              onPress={() => respondExtensionMutation.mutate("accept")}
                            >
                              {respondExtensionMutation.isPending
                                ? <ActivityIndicator size="small" color="#fff" />
                                : <Text style={[card.btnLabel, { color: "#fff" }]}>{extensionAcceptLabel(amount)}</Text>}
                            </Pressable>
                            <Pressable
                              testID="chat-card-decline-extension"
                              style={[card.btn, { borderColor: colors.border, flex: 1 }]}
                              disabled={respondExtensionMutation.isPending}
                              onPress={() => respondExtensionMutation.mutate("decline")}
                            >
                              <Text style={[card.btnLabel, { color: colors.foreground }]}>Decline</Text>
                            </Pressable>
                          </View>
                        )}
                      </View>
                    );
                  })()
                : null;

              if (et === "claim_opened" || et === "claim_resolved") {
                return (
                  <DepositEventCard
                    eventType={et}
                    metadata={msg.metadata ?? {}}
                    content={msg.content}
                    isOwnerView={isOwner && !isBorrower}
                    colors={colors}
                  />
                );
              }

              return (
                <View style={styles.eventWrap}>
                  <Text style={[styles.eventLabel, { color: colors.mutedForeground }]}>
                    {et === "counter_proposed" ? `🔄 ${actor} proposed new terms` :
                     et === "extension_requested" ? null :
                     eventLabel}
                  </Text>
                  {extensionCard}
                  {et === "counter_proposed" && msg.metadata ? (
                    <CounterTermsSummary metadata={msg.metadata as Record<string, unknown>} colors={colors} showInPersonWarning={msg.senderId !== (user as any)?.id} />
                  ) : null}
                </View>
              );
            }

            // ── System messages ───────────────────────────────────────────────
            if (msg.messageType === "system") {
              const myName = (user as any)?.displayName || (user as any)?.username || "";
              const personalizedContent = returnStampForViewer(normalizeReturnSystemMessage(msg.content), msg.senderId, (user as any)?.id).replace(
                new RegExp(`^${myName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s)`),
                "You"
              );
              return (
                <View style={styles.systemWrap}>
                  <Text style={[styles.systemText, { color: colors.mutedForeground }]}>
                    {personalizedContent}
                  </Text>
                  <Text style={[styles.systemTime, { color: colors.mutedForeground }]}>
                    {new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </Text>
                </View>
              );
            }

            // ── Regular text message ──────────────────────────────────────────
            return (
              <Pressable
                testID={`message-${msg.id}`}
                // Hold someone else's message to report it.
                onLongPress={isMe ? undefined : () => moderation.report({ targetType: "message", targetId: msg.id, label: "this message", authorId: msg.senderId, authorName: partnerName || null })}
                delayLongPress={350}
                accessibilityHint={isMe ? undefined : "Hold to report this message"}
                style={[
                  styles.bubble,
                  isMe ? styles.bubbleMe : styles.bubbleThem,
                  { backgroundColor: isMe ? colors.primary : colors.card, borderColor: isMe ? colors.primary : colors.border },
                ]}
              >
                <Text style={[styles.bubbleText, { color: isMe ? colors.primaryForeground : colors.foreground }]}>
                  {msg.content}
                </Text>
                <Text style={[styles.bubbleTime, { color: isMe ? "rgba(255,255,255,0.7)" : colors.mutedForeground }]}>
                  {new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </Text>
              </Pressable>
            );
          }}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Feather name="message-circle" size={40} color={colors.mutedForeground} />
              <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
                Send the first message
              </Text>
            </View>
          }
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
        />
      )}

      {/* Input bar */}
      <View
        style={[
          styles.inputBar,
          { backgroundColor: colors.card, borderTopColor: colors.border, paddingBottom: insets.bottom + (isWeb ? 34 : 8) },
        ]}
      >
        <TextInput
          style={[styles.input, { backgroundColor: colors.muted, borderColor: colors.border, color: colors.foreground }]}
          placeholder="Type a message..."
          placeholderTextColor={colors.mutedForeground}
          value={text}
          onChangeText={setText}
          multiline
          returnKeyType="default"
        />
        <Pressable
          style={({ pressed }) => [
            styles.sendBtn,
            { backgroundColor: text.trim().length > 0 ? colors.primary : colors.muted, opacity: pressed ? 0.8 : 1 },
          ]}
          onPress={async () => {
            const trimmed = text.trim();
            if (!trimmed || sendingRef.current) return;
            sendingRef.current = true;
            setText("");
            try {
              await apiPost(`/api/messages`, {
                receiverId: parseInt(id ?? "0"),
                content: trimmed,
                ...(requestId ? { requestId: parseInt(requestId) } : {}),
              });
              qc.invalidateQueries({ queryKey: [`/api/messages/${id}`, requestId ?? null] });
              // Invalidate both buckets: sending a message to a terminal-status
              // thread triggers server-side auto-unarchive (unarchivedAt = now),
              // so the thread must move from archived → active immediately.
              qc.invalidateQueries({ queryKey: ["/api/inbox"] });
              qc.invalidateQueries({ queryKey: ["/api/inbox/archived"] });
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            } catch (err) {
              // Restore text so the user can retry if the send failed
              setText(trimmed);
              // The server's refusals are written for people: language that isn't allowed, a block, too many messages.
              const status = (err as { status?: number }).status;
              if (status === 403 || status === 404 || status === 422 || status === 429) {
                Alert.alert("Message not sent", moderationErrorMessage(err));
              }
            } finally {
              sendingRef.current = false;
            }
          }}
          disabled={!text.trim()}
        >
          <Feather
            name="send"
            size={18}
            color={text.trim().length > 0 ? colors.primaryForeground : colors.mutedForeground}
          />
        </Pressable>
      </View>

      {moderation.sheet}

      {/* Handoff sheet — owner view */}
      {request && (
        <HandoffSheet
          visible={showHandoffSheetOwner}
          onClose={() => setShowHandoffSheetOwner(false)}
          onSuccess={() => { setShowHandoffSheetOwner(false); invalidateAll(); }}
          requestId={request.id}
          userRole="owner"
          itemName={request.item?.name ?? "Item"}
          requestType={request.requestType}
          deliveryMethod={request.deliveryMethod}
          inPersonDeposit={inPersonDeposit}
          depositAmount={request.trustDepositAmount}
        />
      )}

      {/* Handoff sheet — borrower view */}
      {request && (
        <HandoffSheet
          visible={showHandoffSheetBorrower}
          onClose={() => setShowHandoffSheetBorrower(false)}
          onSuccess={() => { setShowHandoffSheetBorrower(false); invalidateAll(); }}
          requestId={request.id}
          userRole="borrower"
          itemName={request.item?.name ?? "Item"}
          requestType={request.requestType}
          deliveryMethod={request.deliveryMethod}
          inPersonDeposit={inPersonDeposit}
          depositAmount={request.trustDepositAmount}
        />
      )}

      {/* Optional pickup condition photos (borrow and rent) */}
      {request && request.requestType !== "GIFT" && request.requestType !== "SWAP" && (
        <ConditionPhotosSheet visible={showConditionSheet} onClose={() => setShowConditionSheet(false)} requestId={request.id} />
      )}

      {/* Counter-proposal sheet — BORROW/RENT: dates + deposit; SWAP: item picker + note */}
      {request && (
        <CounterProposalSheet
          visible={showCounterSheet}
          onClose={() => setShowCounterSheet(false)}
          request={request}
          isOwner={isOwner}
          partnerId={isOwner ? request.requesterId : (request.item?.ownerId ?? null)}
          onSubmit={(payload) => counterMutation.mutate(payload)}
          isPending={counterMutation.isPending}
        />
      )}

      <InsufficientShareCoinsModal
        isOpen={showEarnModal}
        onClose={() => setShowEarnModal(false)}
        currentBalance={earnAvailable ?? Number((user as any)?.shareCoins ?? 0)}
        reserved={earnReserved}
        required={earnRequired}
        context={earnContext}
      />

      {/* What the last cancel did (or why it failed) */}
      {cancelNotice && (
        <View style={{ position: "absolute", top: topPad + 56, left: 0, right: 0 }} pointerEvents="none">
          <CancelOutcomeBanner
            title={cancelNotice.title}
            message={cancelNotice.message}
            tone={cancelNotice.tone}
            onHide={() => setCancelNotice(null)}
          />
        </View>
      )}

      {/* Every cancel asks first. A borrow or rental says what is refunded; an owner cancelling after the deposit was paid is told it lowers their trust score. */}
      <CancelDialog
        spec={
          request && legacyCancelRole
            ? cancelDialog({ requestType: request.requestType ?? "", status: request.status, role: legacyCancelRole, depositPlaced: depositPlaced(request) }, "mobile")
            : null
        }
        pending={cancelFlow.pending}
        onConfirm={() => {
          const cancelRequestId = request?.id ?? reqId;
          if (!cancelRequestId || !legacyCancelRole) return;
          void cancelFlow.cancel({ requestId: cancelRequestId, role: legacyCancelRole });
        }}
        onKeep={() => setLegacyCancelRole(null)}
      />

      {/* Return sheet — borrower initiates return */}
      {request && (
        <ReturnConfirmationSheet
          visible={showReturnSheet}
          onClose={() => setShowReturnSheet(false)}
          onSuccess={() => { setShowReturnSheet(false); invalidateAll(); }}
          requestId={request.id}
          itemName={request.item?.name ?? "Item"}
          depositAmount={request.trustDepositAmount}
          userRole="borrower"
          requestType={request.requestType}
          isEarlyReturn={request.isEarlyReturn}
          depositMethod={request.depositMethod}
        />
      )}

      {/* Return sheet — owner confirms return */}
      {request && (
        <ReturnConfirmationSheet
          visible={showConfirmReturnSheet}
          onClose={() => setShowConfirmReturnSheet(false)}
          onSuccess={() => { setShowConfirmReturnSheet(false); invalidateAll(); }}
          requestId={request.id}
          itemName={request.item?.name ?? "Item"}
          depositAmount={request.trustDepositAmount}
          userRole="owner"
          requestType={request.requestType}
          isEarlyReturn={request.isEarlyReturn}
          depositMethod={request.depositMethod}
        />
      )}

      {/* Post-return review sheet */}
      {request && partner && (
        <PostReturnReviewSheet
          visible={showReviewSheet}
          onClose={() => setShowReviewSheet(false)}
          reviewedUserId={partner.id}
          reviewedUserName={partner.displayName || partner.username}
          requestId={request.id}
          requestType={request.requestType as any}
        />
      )}

      {/* Extension sheet — borrower requests more time */}
      {request && (
        <ExtensionSheet
          visible={showExtensionSheet}
          onClose={() => setShowExtensionSheet(false)}
          onRequest={(days) => requestExtensionMutation.mutate(days)}
          isPending={requestExtensionMutation.isPending}
          currentEndDate={request.endDate}
          itemName={request.item?.name ?? "Item"}
          quotes={extensionQuotes?.paid ? extensionQuotes.quotes : null}
        />
      )}
      {request && (
        <ClaimSheet
          visible={showClaimSheet}
          onClose={() => setShowClaimSheet(false)}
          onSubmit={(payload) => openClaimMutation.mutate(payload)}
          isPending={openClaimMutation.isPending}
          depositAmount={lifecycle?.lifecycle.deposit.amount != null ? Number(lifecycle.lifecycle.deposit.amount) : request.trustDepositAmount}
        />
      )}
      {request && (() => {
        const pendingClaim = lifecycle?.claims?.[0] ?? null;
        return (
      <ClaimResponseSheet
        visible={showClaimResponse && !!pendingClaim && pendingClaim.status === "CUSTOMER_RESPONSE_PENDING"}
        onClose={() => setShowClaimResponse(false)}
        claim={pendingClaim ? { id: pendingClaim.id, claimType: pendingClaim.claimType, reason: pendingClaim.reason, requestedAmount: pendingClaim.requestedAmount, evidence: pendingClaim.evidence, responseDeadlineAt: pendingClaim.responseDeadlineAt } : null}
        conditionPhotos={claimConditionPhotos?.photos}
        currency={lifecycle?.lifecycle.deposit.currency}
        isPending={respondClaimMutation.isPending}
        onSubmit={({ response, evidence }) => pendingClaim && respondClaimMutation.mutate({ claimId: pendingClaim.id, response, evidence })}
      />
        );
      })()}

      {/* BORROW in_app deposit payment sheet */}
      {request && (
        <PayDepositSheet
          visible={showDepositSheet}
          onClose={() => setShowDepositSheet(false)}
          onSuccess={() => {
            setShowDepositSheet(false);
            invalidateAll();
          }}
          requestId={request.id}
          item={{
            name: request.item?.name ?? "Item",
            tier: request.item?.tier ?? null,
            originalValue: request.item?.originalValue ?? null,
            replacementValue: request.item?.replacementValue ?? null,
            shareCoinPrice: request.item?.shareCoinPrice ?? null,
          }}
          startDate={request.startDate}
          endDate={request.endDate}
          trustScore={Number((user as any)?.trustScore ?? 0)}
          maxChargeAckNeeded={!!(request as any).maxChargeAckNeeded}
          onChangeCard={() => changeCardThenReopen("deposit")}
        />
      )}

      {/* RENT payment sheet */}
      {request && (
        <PayRentalSheet
          visible={showRentalSheet}
          onClose={() => setShowRentalSheet(false)}
          onSuccess={() => {
            setShowRentalSheet(false);
            invalidateAll();
          }}
          requestId={request.id}
          item={{
            name: request.item?.name ?? "Item",
            tier: request.item?.tier ?? null,
            category: request.item?.category ?? null,
            replacementValue: request.item?.replacementValue ?? null,
            dollarsPrice: request.item?.dollarsPrice ?? null,
            securityDeposit: request.item?.securityDeposit ?? null,
          }}
          startDate={request.startDate}
          endDate={request.endDate}
          onChangeCard={() => changeCardThenReopen("rental")}
        />
      )}
    </KeyboardAvoidingView>
  );
}


// ── Card styles ───────────────────────────────────────────────────────────────
/** Under the request card of a borrow or rental, until the item is back: the optional pickup photos, kept as evidence for a later claim. */
function ConditionPhotosLink({ colors, onPress }: { colors: ReturnType<typeof useColors>; onPress: () => void }) {
  return (
    <View style={{ paddingHorizontal: 12, paddingBottom: 2, gap: 6, alignItems: "center" }}>
      <Pressable testID="add-condition-photos" onPress={onPress} hitSlop={6}>
        <Text style={{ color: colors.primary, fontSize: 12 }}>Add condition photos (optional)</Text>
      </Pressable>
    </View>
  );
}

function DepositEventCard({ eventType, metadata, content, isOwnerView, colors }: {
  eventType: "claim_opened" | "claim_resolved";
  metadata: Record<string, unknown>;
  content: string;
  isOwnerView: boolean;
  colors: ReturnType<typeof useColors>;
}) {
  const n = (k: string) => (metadata[k] == null ? null : Number(metadata[k]));
  const last4 = (metadata.cardLast4 as string | null | undefined) ?? null;
  let emoji = "🚩", accent = "#b91c1c", bg = "#fef2f2";
  let eyebrow = "", title = "", body = "", detail = "", footer = "";
  let rows: { label: string; value: string }[] = [];
  if (eventType === "claim_opened") {
    const amount = n("amount");
    if (isOwnerView) {
      eyebrow = "Claim opened";
      body = amount != null ? claimOpenedOwnerLine(amount, metadata.depositMode as string | undefined) : content;
    } else {
      const c = claimOpenedBorrowerCopy({ amount, cardLast4: last4, mode: metadata.depositMode as string | undefined });
      ({ eyebrow, title, body, detail, footer } = c);
      if (amount == null) body = content;
    }
  } else if (eventType === "claim_resolved") {
    emoji = "⚖️"; accent = "#4338ca"; bg = "#eef2ff";
    // The server words the stamp from the money that actually moved; the card shows that text as is.
    const view = claimResolvedCardView({ content, outcome: metadata.outcome as string | undefined, isOwnerView });
    body = view.body;
    detail = view.detail;
    if (view.tone === "awarded") { accent = "#b45309"; bg = "#fffbeb"; }
    else if (view.tone === "refunded") { accent = "#15803d"; bg = "#f0fdf4"; }
  }
  return (
    <View testID={`deposit-event-${eventType}`} style={{ alignSelf: "center", maxWidth: "92%", marginVertical: 6, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: accent + "66", backgroundColor: bg, gap: 4 }}>
      {!!eyebrow && <Text style={{ fontSize: 11, fontFamily: "Inter_700Bold", color: accent, textTransform: "uppercase", letterSpacing: 0.5 }}>{emoji} {eyebrow}</Text>}
      {!!title && <Text style={{ fontSize: 15, fontFamily: "Inter_700Bold", color: accent }}>{eyebrow ? "" : emoji + " "}{title}</Text>}
      {!!body && <Text style={{ fontSize: 13, fontFamily: isOwnerView && !title ? "Inter_600SemiBold" : "Inter_500Medium", color: colors.foreground }}>{!eyebrow && !title ? emoji + " " : ""}{body}</Text>}
      {!!detail && <Text style={{ fontSize: 12, fontFamily: "Inter_400Regular", color: colors.mutedForeground }}>{detail}</Text>}
      {rows.length > 0 && (
        <View style={{ gap: 2, marginTop: 2 }}>
          {rows.map((r) => (
            <View key={r.label} style={{ flexDirection: "row", justifyContent: "space-between", gap: 16 }}>
              <Text style={{ fontSize: 12, fontFamily: "Inter_400Regular", color: colors.mutedForeground }}>{r.label}</Text>
              <Text style={{ fontSize: 12, fontFamily: "Inter_600SemiBold", color: colors.foreground }}>{r.value}</Text>
            </View>
          ))}
        </View>
      )}
      {!!footer && <Text style={{ fontSize: 12, fontFamily: "Inter_400Regular", color: colors.mutedForeground }}>{footer}</Text>}
    </View>
  );
}

const card = StyleSheet.create({
  wrap: {
    borderWidth: 1,
    borderRadius: 14,
    overflow: "hidden",
  },
  itemRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
  },
  thumb: {
    width: 44,
    height: 44,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    flexShrink: 0,
  },
  thumbImg: { width: 44, height: 44 },
  itemName: { fontSize: 14, fontFamily: "Inter_600SemiBold", marginBottom: 2 },
  typeBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  typeBadgeText: { fontSize: 10, fontFamily: "Inter_500Medium", textTransform: "uppercase" },
  statusBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  statusBadgeText: { fontSize: 10, fontFamily: "Inter_600SemiBold" },
  detailsWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 5,
  },
  swapWrap: {
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  swapRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  swapItem: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 6, padding: 4, height: 52 }, // two name lines + the value fit; every box is the same size
  swapThumb: { width: 28, height: 28, borderRadius: 4 },
  swapItemName: { fontSize: 11, fontFamily: "Inter_500Medium", lineHeight: 14 },
  swapItemValue: { fontSize: 10, fontFamily: "Inter_400Regular", lineHeight: 13, opacity: 0.75 },
  swapOffsetText: { fontSize: 12, fontFamily: "Inter_500Medium", lineHeight: 17 },
  detailRow: { flexDirection: "row", alignItems: "flex-start", gap: 5 },
  detailText: { fontSize: 12, fontFamily: "Inter_400Regular", flex: 1, lineHeight: 17 },
  detailTextTight: { lineHeight: 15 },
  actionsWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 10,
  },
  btnRow: { flexDirection: "row", gap: 10 },
  btn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: 1,
  },
  btnLabel: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  // ~25% shorter than the default button (paddingVertical 10 → 6, smaller label)
  btnCompact: { paddingVertical: 6 },
  btnLabelCompact: { fontSize: 11 },
  counterBanner: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 2,
  },
  counterBannerTitle: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  counterBannerText: { fontSize: 11, fontFamily: "Inter_400Regular" },
  infoBanner: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 4,
  },
  infoBannerTitle: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  infoBannerText: { fontSize: 12, fontFamily: "Inter_400Regular", lineHeight: 17 },
  lifecycleLoading: { paddingVertical: 8, alignItems: "center" },
  lifecycleError: { fontSize: 11, paddingHorizontal: 12, paddingBottom: 6 },
  lifecycle: { marginHorizontal: 12, marginBottom: 10, paddingVertical: 7, paddingHorizontal: 10, borderRadius: 9, borderWidth: 1, gap: 2 },
  lifecycleTitleRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  lifecycleTitle: { fontSize: 12, fontFamily: "Inter_600SemiBold", textTransform: "capitalize" },
  lifecycleText: { fontSize: 11, fontFamily: "Inter_400Regular", lineHeight: 16 },
  claim: { marginHorizontal: 12, marginBottom: 10, padding: 10, borderRadius: 9, borderWidth: 1, gap: 4 },
  claimInput: { minHeight: 56, borderWidth: 1, borderRadius: 8, padding: 8, fontSize: 12, textAlignVertical: "top" },
  pinDisplay: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 14,
    alignItems: "center",
    gap: 4,
  },
  pinLabel: { fontSize: 11, fontFamily: "Inter_500Medium" },
  pinCode: {
    fontSize: 36,
    fontFamily: "Inter_700Bold",
    letterSpacing: 10,
  },
  pinHint: { fontSize: 10, fontFamily: "Inter_400Regular", textAlign: "center" },
  pinExpiredText: { fontSize: 12, fontFamily: "Inter_400Regular" },
});

// ── Screen styles ─────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: { padding: 2 },
  avatarWrap: { position: "relative", flexShrink: 0 },
  avatar: {
    width: 38, height: 38, borderRadius: 19,
    alignItems: "center", justifyContent: "center", overflow: "hidden",
  },
  avatarImg: { width: 38, height: 38, borderRadius: 19 },
  avatarText: { fontSize: 15, fontFamily: "Inter_700Bold" },
  activeDot: {
    position: "absolute", bottom: 1, right: 1,
    width: 10, height: 10, borderRadius: 5, borderWidth: 2,
  },
  headerMeta: { flex: 1, minWidth: 0 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  partnerName: { fontSize: 15, fontFamily: "Inter_700Bold", flexShrink: 1 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 3, marginTop: 1, flexWrap: "nowrap" },
  metaText: { fontSize: 10, fontFamily: "Inter_400Regular" },
  metaSep: { fontSize: 10, fontFamily: "Inter_400Regular" },
  cardScroll: { borderBottomWidth: StyleSheet.hairlineWidth },
  centered: { flex: 1, alignItems: "center", justifyContent: "center" },
  messageList: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8, gap: 8 },
  bubble: {
    maxWidth: "80%", borderRadius: 18, borderWidth: 1,
    paddingHorizontal: 14, paddingVertical: 10, gap: 3,
  },
  bubbleMe: { alignSelf: "flex-end", borderBottomRightRadius: 4 },
  bubbleThem: { alignSelf: "flex-start", borderBottomLeftRadius: 4 },
  bubbleText: { fontSize: 15, fontFamily: "Inter_400Regular", lineHeight: 20 },
  bubbleTime: { fontSize: 10, fontFamily: "Inter_400Regular", alignSelf: "flex-end" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", paddingTop: 80, gap: 12 },
  emptyText: { fontSize: 14, fontFamily: "Inter_400Regular" },
  inputBar: {
    flexDirection: "row", alignItems: "flex-end", gap: 10,
    paddingHorizontal: 16, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1, borderRadius: 22, borderWidth: 1,
    paddingHorizontal: 16, paddingVertical: 10,
    fontSize: 15, fontFamily: "Inter_400Regular", maxHeight: 120,
  },
  sendBtn: {
    width: 42, height: 42, borderRadius: 21,
    alignItems: "center", justifyContent: "center",
  },
  modalBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.5)" },
  pinSheet: {
    position: "absolute", bottom: 0, left: 0, right: 0,
    borderTopLeftRadius: 20, borderTopRightRadius: 20,
    padding: 24, gap: 12,
  },
  pinHandle: { width: 36, height: 4, borderRadius: 2, alignSelf: "center", marginBottom: 4 },
  pinTitle: { fontSize: 17, fontFamily: "Inter_700Bold", textAlign: "center" },
  pinSub: { fontSize: 13, fontFamily: "Inter_400Regular", textAlign: "center", lineHeight: 18 },
  pinInput: {
    borderWidth: 1, borderRadius: 12,
    fontSize: 28, fontFamily: "Inter_700Bold",
    letterSpacing: 12, paddingVertical: 14,
    paddingHorizontal: 20, textAlign: "center",
  },
  pinSubmit: {
    borderRadius: 12, paddingVertical: 14,
    alignItems: "center", justifyContent: "center",
  },
  pinSubmitText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  counterCard: {
    borderWidth: 1, borderRadius: 12, padding: 14, gap: 4,
  },
  counterCardTitle: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  counterCardSub: { fontSize: 11, fontFamily: "Inter_400Regular" },
  // Event messages (request_accepted, counter_proposed, etc.)
  eventWrap: {
    alignItems: "center", alignSelf: "center",
    marginVertical: 4, maxWidth: "90%", gap: 6,
  },
  eventLabel: {
    fontSize: 12, fontFamily: "Inter_600SemiBold",
    textAlign: "center",
  },
  // System messages
  systemWrap: {
    alignItems: "center", alignSelf: "center",
    marginVertical: 4, maxWidth: "80%", gap: 1,
  },
  systemText: {
    fontSize: 12, fontFamily: "Inter_600SemiBold",
    textAlign: "center", lineHeight: 16,
  },
  systemTime: {
    fontSize: 10, fontFamily: "Inter_400Regular",
    textAlign: "center", opacity: 0.6,
  },
});
