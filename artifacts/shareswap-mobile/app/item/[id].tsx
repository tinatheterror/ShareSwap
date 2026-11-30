import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { BadgeCheck, Coins, HandHeart, DollarSign, ArrowLeftRight, Gift } from "lucide-react-native";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { photoUrl } from "@/lib/api";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { leaveScreen } from "@/lib/leaveScreen";
import * as Haptics from "expo-haptics";
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { apiGet, apiPost, apiDelete } from "@/lib/api";
import { fmtCalendarDate, fmtDate } from "@/lib/dateUtils";
import { useAuth } from "@/context/AuthContext";
import { borrowTrustDepositQuote } from "@/lib/deposit-calculator";
import { shareCoinsForTier, usePricingBands } from "@/lib/pricing-bands";
import { TrustDepositLine } from "@/components/TrustDepositLine";
import { Item } from "@/components/ItemCard";
import { VerificationGateModal } from "@/components/VerificationGateModal";
import { promptFor, type CapabilityFlag } from "@/lib/verificationCapabilities";
import { PhotoLightbox } from "@/components/PhotoLightbox";
import { SwapInventorySelector } from "@/components/SwapInventorySelector";
import { BorrowRequestSheet, BorrowRequestData } from "@/components/BorrowRequestSheet";
import { InsufficientShareCoinsModal } from "@/components/InsufficientShareCoinsModal";
import { useModeration } from "@/components/ModerationActions";

type RequestType = "BORROW" | "RENT" | "SWAP" | "GIFT";

interface ItemDetail extends Item {
  condition?: string;
  isAvailable?: boolean;
  depositAmount?: number;
  minimumDays?: number;
  maximumDays?: number;
  rules?: string;
  tags?: string[];
  photos?: string[];
  // Sharing flags
  isLendable?: boolean;
  isRentable?: boolean;
  isSwappable?: boolean;
  isGift?: boolean;
  // Availability states
  isCurrentlyOut?: boolean;
  isCooldownActive?: boolean;
  cooldownExpiresAt?: string | null;
  activeRequestEndDate?: string | null;
  isPassedOn?: boolean;
  // Pricing
  shareCoinPrice?: number;
  shareCoinsReward?: number;
  dollarsPrice?: number;
  securityDeposit?: number;
  replacementValue?: number;
  /** Where the replacement value (the maximum charge) came from: the AI, or the fallback when the AI was not sure enough. */
  valuationSource?: "ai" | "fallback" | null;
  /** Set while a value the AI worked out later waits for the owner to confirm (borrow/rent are off until then). */
  valuation?: { status?: "pending" | "awaiting_confirmation" | "blocked" } | null;
  // Swap
  swapDesiredItem?: string;
  tier?: number;
  // Owner
  ownerId?: number;
}

interface PendingRequest {
  id: number;
  itemId: number;
  requestType: string;
  status: string;
}

const CONDITION_LABELS: Record<string, string> = {
  // snake_case backend keys
  new: "Brand New",
  like_new: "Like New",
  good: "Good",
  fair: "Fair",
  poor: "Well Loved",
  // form string values (what share/edit forms submit)
  "New / Like New": "New / Like New",
  "Good": "Good",
  "Fair": "Fair",
  "Well Loved": "Well Loved",
};

export default function ItemDetailScreen() {
  const { id, requestAgain } = useLocalSearchParams<{ id: string; requestAgain?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const isWeb = Platform.OS === "web";
  // Blocking the owner of the listing you are looking at takes you off it: it is gone for you now.
  const moderation = useModeration({ onBlocked: () => leaveScreen(router) });
  const navigation = useNavigation();
  // The header is transparent over the photo: a back button on a soft circle so it can be seen and always leads somewhere (see leaveScreen).
  useEffect(() => {
    navigation.setOptions({
      headerLeft: () => (
        <Pressable
          onPress={() => leaveScreen(router)}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Back"
          testID="item-back"
          style={{ width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.92)" }}
        >
          <Feather name="chevron-left" size={24} color="#111" />
        </Pressable>
      ),
    });
  }, [navigation, router]);

  const [activeRequestType, setActiveRequestType] = useState<RequestType | null>(null);
  const [showSwapSelector, setShowSwapSelector] = useState(false);
  const [showBorrowSheet, setShowBorrowSheet] = useState(false);
  const [message, setMessage] = useState("");
  const [rentAcknowledged, setRentAcknowledged] = useState(false);
  const [sending, setSending] = useState(false);
  const [showVerifModal, setShowVerifModal] = useState(false);
  const [verifMissing, setVerifMissing] = useState<{ idVerified?: boolean; paymentVerified?: boolean }>({});
  const [activePhotoIndex, setActivePhotoIndex] = useState(0);
  const [lightboxVisible, setLightboxVisible] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const [showSwapTooltip, setShowSwapTooltip] = useState(false);
  const [showEarnModal, setShowEarnModal] = useState(false);
  const [earnRequired, setEarnRequired] = useState(0);
  // The server's own figures when it sent them: what can be spent now, and what accepted requests have reserved.
  const [earnAvailable, setEarnAvailable] = useState<number | undefined>(undefined);
  const [earnReserved, setEarnReserved] = useState(0);
  const [earnContext, setEarnContext] = useState<"borrow" | "swap">("borrow");
  const { width: screenWidth } = useWindowDimensions();

  function openLightbox(index: number) {
    setLightboxIndex(index);
    setLightboxVisible(true);
  }

  const { data: item, isLoading } = useQuery<ItemDetail>({
    queryKey: [`/api/items/${id}`],
    queryFn: () => apiGet<ItemDetail>(`/api/items/${id}`),
    enabled: !!id,
  });

  const bands = usePricingBands();

  // A value the AI worked out after the owner listed (it could not be reached at the time): borrow and rent go live when they confirm it.
  const confirmValuation = useMutation({
    mutationFn: () => apiPost(`/api/items/${id}/confirm-valuation`, {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [`/api/items/${id}`] });
      qc.invalidateQueries({ queryKey: ["/api/my-items"] });
    },
    onError: (e: Error) => Alert.alert("Couldn't turn on borrowing and renting", e.message),
  });

  // "Request again" from an expired request lands here; a borrow reopens the sheet.
  // The old dates have passed, so the sheet starts fresh and the borrower picks new ones.
  const requestAgainHandled = useRef(false);
  useEffect(() => {
    if (requestAgainHandled.current || requestAgain !== "BORROW" || !item || !user) return;
    if ((item as any).ownerId === user.id) return;
    requestAgainHandled.current = true;
    setShowBorrowSheet(true);
  }, [requestAgain, item, user]);

  const isCurrentlyOut = !!item?.isCurrentlyOut;
  const isCooldownActive = !!item?.isCooldownActive;
  const cooldownExpiresAt = item?.cooldownExpiresAt ?? null;
  const activeRequestEndDate = item?.activeRequestEndDate ?? null;
  const expectedAvailability = activeRequestEndDate
    ? fmtCalendarDate(activeRequestEndDate, { month: "short", day: "numeric" })
    : null;

  // Pending requests — check per type
  const { data: allRequests } = useQuery<PendingRequest[]>({
    queryKey: ["/api/requests"],
    queryFn: () => apiGet<PendingRequest[]>("/api/requests"),
    enabled: !!user,
    refetchOnMount: "always",
  });

  const pendingForItem = (allRequests ?? []).filter(
    (r) => r.itemId === Number(id) && r.status === "PENDING",
  );
  const hasPendingBorrow = pendingForItem.some((r) => r.requestType === "BORROW");
  const hasPendingRent = pendingForItem.some((r) => r.requestType === "RENT");
  const hasPendingSwap = pendingForItem.some((r) => r.requestType === "SWAP");
  const hasPendingGift = pendingForItem.some((r) => r.requestType === "GIFT");
  const hasAnyPending = pendingForItem.length > 0;

  // Notify-me subscription (only when item is out)
  const { data: notifyData } = useQuery<{ subscribed: boolean }>({
    queryKey: [`/api/items/${id}/notify-me`],
    queryFn: () => apiGet<{ subscribed: boolean }>(`/api/items/${id}/notify-me`),
    enabled: !!id && !!user && isCurrentlyOut,
  });
  const isSubscribed = notifyData?.subscribed ?? false;

  const notifyMutation = useMutation({
    mutationFn: () =>
      isSubscribed
        ? apiDelete(`/api/items/${id}/notify-me`)
        : apiPost(`/api/items/${id}/notify-me`, {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [`/api/items/${id}/notify-me`] });
      Alert.alert(
        isSubscribed ? "Notification removed" : "We'll notify you",
        isSubscribed
          ? "You won't be notified when this item returns."
          : "You'll get a notification when this item becomes available again.",
      );
    },
  });

  const wishlistMutation = useMutation({
    mutationFn: () => apiPost("/api/wishlists/from-item", { itemId: Number(id) }),
    onSuccess: () => {
      Alert.alert("Added to wishlist", "We'll notify you when something similar is listed.");
    },
    onError: () => {
      Alert.alert("Could not add to wishlist", "Please try again.");
    },
  });

  /** Shows the prompt for what the server says is missing and returns true when the action is locked. */
  function blockedByVerification(flag: CapabilityFlag): boolean {
    const prompt = promptFor(user, flag);
    if (!prompt) return false;
    if (prompt.kind === "email") {
      Alert.alert("Verify your email first", "Please verify your email address to swap, claim gifts or list items.", [
        { text: "Not now", style: "cancel" },
        { text: "Verify email", onPress: () => router.push("/verify-email-prompt" as never) },
      ]);
    } else {
      setVerifMissing(prompt.missing);
      setShowVerifModal(true);
    }
    return true;
  }

  async function handleSendRequest(
    type: RequestType,
    swapData?: { offeredItemIds: number[]; requestedOwnerItemIds: number[]; message: string },
    borrowData?: BorrowRequestData,
  ) {
    if (!user) {
      Alert.alert("Sign in required", "Please sign in to request this item.", [
        { text: "Cancel" },
        { text: "Sign In", onPress: () => router.push("/login") },
      ]);
      return;
    }
    const msgToSend = swapData?.message ?? borrowData?.message ?? message.trim();
    if (type === "RENT" && Number(item?.replacementValue) > 0 && !rentAcknowledged) {
      Alert.alert("Confirm the maximum charge", "Please confirm that you understand the maximum non-return charge of $" + item?.replacementValue + ".");
      return;
    }
    if (type !== "GIFT" && type !== "SWAP" && type !== "BORROW" && !msgToSend) {
      Alert.alert("Add a message", "Please write a short message to the owner.");
      return;
    }
    setSending(true);
    try {
      await apiPost(`/api/items/${id}/request`, {
        requestType: type,
        message: msgToSend,
        ...(type === "SWAP" && swapData
          ? {
              swapOfferedItemIds: swapData.offeredItemIds,
              swapRequestedItemIds: swapData.requestedOwnerItemIds,
            }
          : {}),
        ...(type === "BORROW" && borrowData
          ? {
              startDate: borrowData.startDate || undefined,
              endDate: borrowData.endDate || undefined,
              depositMethod: borrowData.depositMethod,
              replacementValueAcknowledged: borrowData.replacementValueAcknowledged,
              deliveryMethod: "in_person",
            }
          : {}),
        ...(type === "RENT" && Number(item?.replacementValue) > 0 ? { replacementValueAcknowledged: rentAcknowledged } : {}),
      });
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setActiveRequestType(null);
      setShowSwapSelector(false);
      setShowBorrowSheet(false);
      setMessage("");
      setRentAcknowledged(false);
      qc.invalidateQueries({ queryKey: ["/api/requests"] });
      qc.invalidateQueries({ queryKey: ["/api/conversations"] });
      Alert.alert("Request sent! 🎉", "The owner will get back to you soon.", [
        { text: "OK", onPress: () => leaveScreen(router) },
      ]);
    } catch (err: unknown) {
      const e = err as Error & { code?: string; required?: number; missing?: { idVerified?: boolean; paymentVerified?: boolean } };
      // The borrow sheet renders server failures inline. Native alerts and
      // stacked modals can be hidden behind the sheet, making a rejected
      // request look like an unresponsive button.
      if (type === "BORROW") {
        throw e;
      }
      if (e.code === "FULL_VERIFICATION_REQUIRED") {
        setVerifMissing(e.missing ?? {});
        setActiveRequestType(null);
        // Native modal stacking can leave the verification prompt hidden behind
        // the borrow sheet, which makes this server-side requirement appear silent.
        setShowBorrowSheet(false);
        setShowSwapSelector(false);
        setTimeout(() => setShowVerifModal(true), 300);
        return;
      }
      if (e.code === "EMAIL_NOT_VERIFIED") {
        setActiveRequestType(null);
        setShowBorrowSheet(false);
        setShowSwapSelector(false);
        // Close native modals before navigating or the verification screen opens
        // behind them and the failed submission appears to do nothing.
        setTimeout(() => router.push("/verify-email-prompt" as never), 300);
        return;
      }
      if (e.code === "BORROW_LIMIT_REACHED") {
        Alert.alert(
          "Monthly limit reached",
          e.message || "Upgrade to Member for unlimited borrows.",
          [
            { text: "Not now", style: "cancel" },
            { text: "Upgrade", onPress: () => router.push("/subscription" as never) },
          ],
        );
        return;
      }
      if (e.code === "OVERDUE_BORROW_RESTRICTED") {
        Alert.alert(
          "Return overdue item first",
          e.message || "Return your overdue item before starting another borrow.",
        );
        return;
      }
      if (e.code === "INSUFFICIENT_SHARECOINS") {
        const required = e.required ?? 0;
        setEarnRequired(required);
        setEarnAvailable(typeof (e as any).available === "number" ? (e as any).available : undefined);
        setEarnReserved((e as any).reserved ?? 0);
        setEarnContext(type === "SWAP" ? "swap" : "borrow");
        // Close any open sheet first — iOS can't stack two native Modals
        setShowBorrowSheet(false);
        setShowSwapSelector(false);
        setShowEarnModal(true);
        return;
      }
      Alert.alert("Error", e.message || "Failed to send request.");
    } finally {
      setSending(false);
    }
  }

  function handlePhotoScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    const index = Math.round(e.nativeEvent.contentOffset.x / screenWidth);
    setActivePhotoIndex(index);
  }

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  if (!item) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <Feather name="alert-circle" size={40} color={colors.mutedForeground} />
        <Text style={[styles.emptyTitle, { color: colors.foreground }]}>Item not found</Text>
        <Pressable onPress={() => leaveScreen(router)}>
          <Text style={{ color: colors.primary }}>Go back</Text>
        </Pressable>
      </View>
    );
  }

  const isOwner = !!user && (user.id === item.ownerId || item.owner?.id === user.id);

  const allPhotos: string[] =
    item.photos && item.photos.length > 0
      ? item.photos
      : item.imageUrl
        ? [item.imageUrl]
        : [];

  const conditionLabel = CONDITION_LABELS[item.condition ?? ""] ?? item.condition ?? "Good";

  const shareCoinCost = Math.round(Number(item.shareCoinPrice || item.shareCoinsReward || 5));
  const rentPerWeek = Number(item.dollarsPrice || 0).toFixed(0);
  const deposit = Number(item.securityDeposit || 0).toFixed(0);
  // Borrowers pay a Trust Deposit, discounted by the viewer's trust score; rentals show the item's Security Deposit.
  // The owner and a signed-out visitor are not borrowing it, so they see the amount before any discount.
  // Both come from the server's published numbers; nothing is shown until they have loaded.
  const trustQuote = borrowTrustDepositQuote(bands, item as any, (user as any)?.trustScore);
  const trustDeposit = trustQuote && !(user && !isOwner) ? { ...trustQuote, amount: trustQuote.base, discountPercentage: 0 } : trustQuote;
  const TIER_LABELS: Record<number, string> = { 1: "Budget Friendly Item", 2: "Everyday Household Item", 3: "Premium Item", 4: "High Value Item" };
  const tierLabel = item.tier ? (TIER_LABELS[item.tier] ?? `Tier ${item.tier}`) : null;
  const tierCoins = item.tier ? shareCoinsForTier(bands, item.tier) : null;

  // ─── Request modal ───────────────────────────────────────────────────────────
  function renderRequestModal() {
    if (!activeRequestType) return null;
    const isGift = activeRequestType === "GIFT";
    const rentNeedsAck = activeRequestType === "RENT" && Number(item?.replacementValue) > 0;
    const typeLabel =
      activeRequestType === "BORROW" ? "Borrow" :
      activeRequestType === "RENT" ? "Rent" :
      activeRequestType === "SWAP" ? "Swap" : "Gift";

    return (
      <Modal
        visible={!!activeRequestType}
        animationType="slide"
        transparent
        onRequestClose={() => { setActiveRequestType(null); setMessage(""); }}
      >
        <Pressable
          style={styles.modalBackdrop}
          onPress={() => { setActiveRequestType(null); setMessage(""); }}
        />
        <View style={[styles.modalSheet, { backgroundColor: colors.card }]}>
          <View style={[styles.modalHandle, { backgroundColor: colors.border }]} />
          <Text style={[styles.modalTitle, { color: colors.foreground }]}>
            {isGift ? "Claim this gift" : `Request to ${typeLabel}`}
          </Text>
          <Text style={[styles.modalSubtitle, { color: colors.mutedForeground }]}>
            {isGift
              ? "Send a note to the owner (optional)"
              : `Write a short note to the owner of "${item.title}"`}
          </Text>

          <TextInput
            style={[
              styles.messageInput,
              { backgroundColor: colors.muted, borderColor: colors.border, color: colors.foreground },
            ]}
            placeholder={isGift ? "Hi! I'd love to have this..." : `Hi! I'd love to ${typeLabel.toLowerCase()} this...`}
            placeholderTextColor={colors.mutedForeground}
            value={message}
            onChangeText={setMessage}
            multiline
            numberOfLines={4}
            textAlignVertical="top"
          />

          {rentNeedsAck ? (
            <Pressable style={styles.rentAckRow} onPress={() => setRentAcknowledged((v) => !v)} accessibilityRole="checkbox" accessibilityState={{ checked: rentAcknowledged }}>
              <View style={[styles.rentAckBox, { borderColor: rentAcknowledged ? colors.primary : colors.border, backgroundColor: rentAcknowledged ? colors.primary : "#fff" }]}>
                {rentAcknowledged ? <Feather name="check" size={10} color="#fff" /> : null}
              </View>
              <Text style={[styles.rentAckText, { color: colors.foreground }]}>
                I understand I may be charged up to ${item?.replacementValue} only if the item is not returned.
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            style={({ pressed }) => [
              styles.sendBtn,
              {
                backgroundColor: isGift ? "#ec4899" : colors.primary,
                opacity: pressed || sending || (rentNeedsAck && !rentAcknowledged) ? 0.5 : 1,
              },
            ]}
            onPress={() => handleSendRequest(activeRequestType)}
            disabled={sending || (rentNeedsAck && !rentAcknowledged)}
          >
            {sending ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <>
                <Feather name={isGift ? "gift" : "send"} size={16} color="#fff" />
                <Text style={styles.sendBtnText}>
                  {isGift ? "Claim Gift" : `Send Request`}
                </Text>
              </>
            )}
          </Pressable>
        </View>
      </Modal>
    );
  }

  // ─── Action section ───────────────────────────────────────────────────────────
  function renderPendingBtn(label: string) {
    return (
      <View style={[styles.pendingBtn, { backgroundColor: colors.muted, borderColor: colors.border }]}>
        <Feather name="clock" size={14} color={colors.mutedForeground} />
        <Text style={[styles.pendingBtnText, { color: colors.mutedForeground }]}>{label}</Text>
      </View>
    );
  }

  function renderActionBtn(
    label: string,
    iconNode: React.ReactNode,
    onPress: () => void,
    bgColor?: string,
    disabled?: boolean,
  ) {
    return (
      <Pressable
        style={({ pressed }) => [
          styles.actionBtn,
          {
            backgroundColor: disabled ? colors.muted : (bgColor || colors.primary),
            opacity: (pressed && !disabled) ? 0.85 : 1,
          },
        ]}
        onPress={onPress}
        disabled={disabled}
      >
        {iconNode}
        <Text style={[styles.actionBtnText, { color: disabled ? colors.mutedForeground : "#fff" }]}>
          {label}
        </Text>
      </Pressable>
    );
  }

  function renderActions() {
    // A value worked out after the owner listed (the AI could not be reached then) that waits for their confirmation.
    const awaitingValue = item?.valuation?.status === "awaiting_confirmation" ? item?.replacementValue : null;
    // Owner view
    if (isOwner) {
      if (item.isPassedOn) {
        return (
          <View style={[styles.bannerBox, { backgroundColor: colors.muted, borderColor: colors.border }]}>
            <Feather name="package" size={16} color={colors.mutedForeground} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.bannerTitle, { color: colors.mutedForeground }]}>This item has been passed on</Text>
              <Text style={[styles.bannerBody, { color: colors.mutedForeground }]}>
                It was gifted or swapped to a neighbour and is no longer editable.
              </Text>
            </View>
          </View>
        );
      }
      return (
        <View style={{ gap: 10 }}>
          {isCurrentlyOut && (
            <View style={[styles.bannerBox, { backgroundColor: "#f0fdf4", borderColor: "#86efac" }]}>
              <Feather name="package" size={16} color="#16a34a" />
              <View style={{ flex: 1 }}>
                <Text style={[styles.bannerTitle, { color: "#166534" }]}>Your item is out with a neighbour</Text>
                <Text style={[styles.bannerBody, { color: "#15803d" }]}>
                  Renew your listing now so it's ready to go when it returns.
                </Text>
              </View>
            </View>
          )}
          {awaitingValue ? (
            <View testID="confirm-valuation" style={[styles.bannerBox, { backgroundColor: colors.muted, borderColor: colors.border }]}>
              <Feather name="check-circle" size={16} color={colors.primary} />
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={[styles.bannerTitle, { color: colors.foreground }]}>Your item has been valued</Text>
                <Text style={[styles.bannerBody, { color: colors.mutedForeground }]}>
                  Maximum charge if not returned: ${awaitingValue}. Borrowing and renting are off until you confirm.
                </Text>
                <Pressable
                  testID="confirm-valuation-button"
                  accessibilityRole="button"
                  disabled={confirmValuation.isPending}
                  onPress={() => confirmValuation.mutate()}
                  style={[styles.editBtn, { borderColor: colors.primary }]}
                >
                  <Text style={[styles.editBtnText, { color: colors.primary }]}>Turn on borrowing and renting</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
          {renderPricingRows(true)}
          <Pressable
            style={[styles.editBtn, { borderColor: colors.border }]}
            onPress={() => router.push(`/edit-item/${item.id}` as never)}
          >
            <Feather name="edit-2" size={14} color={colors.foreground} />
            <Text style={[styles.editBtnText, { color: colors.foreground }]}>Edit your listing</Text>
          </Pressable>
        </View>
      );
    }

    // Cooldown (request was declined recently)
    if (isCooldownActive) {
      return (
        <View style={{ gap: 10 }}>
          <View style={[styles.bannerBox, { backgroundColor: "#f8fafc", borderColor: "#cbd5e1" }]}>
            <Feather name="slash" size={16} color="#64748b" />
            <View style={{ flex: 1 }}>
              <Text style={[styles.bannerTitle, { color: "#475569" }]}>Request declined</Text>
              <Text style={[styles.bannerBody, { color: "#64748b" }]}>
                {cooldownExpiresAt
                  ? `You can request again after ${fmtDate(cooldownExpiresAt, { month: "short", day: "numeric" })}, or when the owner updates the listing.`
                  : "You can request again once the owner updates the listing."}
              </Text>
            </View>
          </View>
          <View style={[styles.pendingBtn, { backgroundColor: "#f1f5f9", borderColor: "#cbd5e1" }]}>
            <Feather name="slash" size={14} color="#94a3b8" />
            <Text style={[styles.pendingBtnText, { color: "#94a3b8" }]}>Request declined</Text>
          </View>
        </View>
      );
    }

    // Currently out with a neighbour
    if (isCurrentlyOut) {
      return (
        <View style={{ gap: 10 }}>
          <View style={[styles.bannerBox, { backgroundColor: "#fffbeb", borderColor: "#fcd34d" }]}>
            <Feather name="package" size={16} color="#d97706" />
            <View style={{ flex: 1 }}>
              <Text style={[styles.bannerTitle, { color: "#92400e" }]}>Currently out with a neighbour</Text>
              <Text style={[styles.bannerBody, { color: "#b45309" }]}>
                {expectedAvailability
                  ? `This item is expected back ${expectedAvailability}.`
                  : "This item is currently unavailable."}
              </Text>
            </View>
          </View>
          {user ? (
            <>
              <Pressable
                style={[styles.notifyBtn, { backgroundColor: isSubscribed ? colors.muted : colors.primary, borderColor: isSubscribed ? colors.border : "transparent" }]}
                onPress={() => notifyMutation.mutate()}
                disabled={notifyMutation.isPending}
              >
                <Feather name={isSubscribed ? "bell-off" : "bell"} size={15} color={isSubscribed ? colors.foreground : "#fff"} />
                <Text style={[styles.notifyBtnText, { color: isSubscribed ? colors.foreground : "#fff" }]}>
                  {isSubscribed ? "Remove Notification" : "Notify Me When Available"}
                </Text>
              </Pressable>
              <Text style={[styles.notifyHint, { color: colors.mutedForeground }]}>
                Notified when it returns
              </Text>
              <Pressable
                style={[styles.wishlistBtn, { borderColor: colors.primary + "80" }]}
                onPress={() => wishlistMutation.mutate()}
                disabled={wishlistMutation.isPending}
              >
                <Feather name="bookmark" size={15} color={colors.primary} />
                <Text style={[styles.wishlistBtnText, { color: colors.primary }]}>Add to Wishlist</Text>
              </Pressable>
              <Text style={[styles.notifyHint, { color: colors.mutedForeground }]}>
                Notified when <Text style={{ fontFamily: "Inter_600SemiBold" }}>anything similar</Text> is listed
              </Text>
            </>
          ) : (
            <Pressable
              style={[styles.notifyBtn, { backgroundColor: colors.primary }]}
              onPress={() => router.push("/login" as never)}
            >
              <Feather name="bell" size={15} color="#fff" />
              <Text style={[styles.notifyBtnText, { color: "#fff" }]}>Sign in to get notified</Text>
            </Pressable>
          )}
        </View>
      );
    }

    // Gift-only item: show single claim button
    if (item.isGift && !item.isLendable && !item.isRentable && !item.isSwappable) {
      return (
        <View style={{ gap: 8 }}>
          {hasPendingGift
            ? renderPendingBtn("Request Pending")
            : renderActionBtn("Claim Gift", "gift", () => { if (!blockedByVerification("canClaimGift")) setActiveRequestType("GIFT"); }, "#ec4899", hasAnyPending)}
          <Text style={[styles.giftHint, { color: colors.mutedForeground }]}>
            This item is being given away for free
          </Text>
        </View>
      );
    }

    // Normal: show per-type sections
    return (
      <View style={{ gap: 14 }}>
        {renderPricingRows(false)}
      </View>
    );
  }

  function renderPricingRows(ownerView: boolean) {
    const rows: React.ReactNode[] = [];
    // The most a borrower or renter can be charged if the item is not returned: the server's replacement value, which the owner cannot change.
    const maxCharge = item?.replacementValue;
    const maxChargeLines = maxCharge ? (
      <>
        <Text testID="max-charge" style={[styles.typeRowMicro, { color: colors.mutedForeground }]}>
          Maximum charge if not returned: ${maxCharge}
        </Text>
        {ownerView && item?.valuationSource === "fallback" ? (
          <Text testID="low-confidence-note" style={[styles.typeRowMicro, { color: colors.mutedForeground }]}>
            Low-confidence estimate. Add brand, model, details or clearer photos to improve the estimate.
          </Text>
        ) : null}
      </>
    ) : null;

    if (item.isLendable) {
      rows.push(
        <View key="borrow" style={[styles.typeRow, { borderColor: colors.border }]}>
          <Text style={[styles.typeRowLabel, { color: colors.foreground }]}>Borrow</Text>
          <View style={styles.typeRowPrice}>
            <Coins size={18} color={colors.primary} strokeWidth={2} />
            <Text style={[styles.typeRowPriceText, { color: colors.primary }]}>
              {shareCoinCost} ShareCoins
            </Text>
          </View>
          {trustDeposit ? <TrustDepositLine base={trustDeposit.base} amount={trustDeposit.amount} discountPercentage={trustDeposit.discountPercentage} /> : null}
          {maxChargeLines}
          {!ownerView && (
            hasPendingBorrow
              ? renderPendingBtn("Request Pending")
              : renderActionBtn(
                  "Request to Borrow",
                  <HandHeart size={15} color={hasAnyPending ? colors.mutedForeground : "#fff"} strokeWidth={2} />,
                  () => {
                    if (!user) {
                      Alert.alert("Sign in required", "Please sign in to borrow this item.", [
                        { text: "Cancel" },
                        { text: "Sign In", onPress: () => router.push("/login") },
                      ]);
                      return;
                    }
                    if (blockedByVerification("canBorrow")) return;
                    setShowBorrowSheet(true);
                  },
                  colors.primary,
                  hasAnyPending,
                )
          )}
        </View>,
      );
    }

    if (item.isRentable) {
      rows.push(
        <View key="rent" style={[styles.typeRow, { borderColor: colors.border }]}>
          <Text style={[styles.typeRowLabel, { color: colors.foreground }]}>Rent</Text>
          <Text style={[styles.typeRowPriceText, { color: colors.primary, fontSize: 18, fontFamily: "Inter_700Bold" }]}>
            ${rentPerWeek}/week
          </Text>
          <Text style={[styles.typeRowSub, { color: colors.mutedForeground }]}>
            Security Deposit: ${deposit}
          </Text>
          {maxChargeLines}
          {!ownerView && (
            hasPendingRent
              ? renderPendingBtn("Request Pending")
              : renderActionBtn("Request to Rent", <DollarSign size={15} color={hasAnyPending ? colors.mutedForeground : "#fff"} strokeWidth={2} />, () => { if (!blockedByVerification("canRent")) setActiveRequestType("RENT"); }, colors.primary, hasAnyPending)
          )}
        </View>,
      );
    }

    if (item.isSwappable) {
      rows.push(
        <View key="swap" style={[styles.typeRow, { borderColor: colors.border }]}>
          <Text style={[styles.typeRowLabel, { color: colors.foreground }]}>Swap</Text>
          {tierLabel ? (
            <View style={styles.swapValueRow}>
              <Text style={[styles.typeRowSub, { color: colors.mutedForeground }]}>Swap Value:</Text>
              <ArrowLeftRight size={13} color={colors.mutedForeground} strokeWidth={2} />
              <Pressable
                style={[styles.swapValueChip, { backgroundColor: colors.muted, borderColor: colors.border }]}
                onPress={() => setShowSwapTooltip(v => !v)}
              >
                <Text style={[styles.swapValueChipText, { color: colors.foreground }]}>
                  {tierLabel}:{" "}
                </Text>
                <Coins size={12} color={colors.primary} strokeWidth={2} />
                <Text style={[styles.swapValueChipText, { color: colors.primary }]}>
                  {" "}{tierCoins}
                </Text>
                <Feather name="info" size={11} color={colors.mutedForeground} />
              </Pressable>
            </View>
          ) : null}
          {showSwapTooltip ? (
            <Text style={[styles.swapTooltip, { color: colors.mutedForeground, backgroundColor: colors.muted }]}>
              ShareCoins cover the difference in value.
            </Text>
          ) : null}
          {item.swapDesiredItem ? (
            <Text style={[styles.typeRowSub, { color: colors.mutedForeground }]}>
              Looking for: {item.swapDesiredItem}
            </Text>
          ) : null}
          {!ownerView && (
            hasPendingSwap
              ? renderPendingBtn("Request Pending")
              : renderActionBtn("Request to Swap", <ArrowLeftRight size={15} color={hasAnyPending ? colors.mutedForeground : "#fff"} strokeWidth={2} />, () => {
                  if (!user) {
                    Alert.alert("Sign in required", "Please sign in to request this item.", [
                      { text: "Cancel" },
                      { text: "Sign In", onPress: () => router.push("/login") },
                    ]);
                    return;
                  }
                  if (blockedByVerification("canSwap")) return;
                  setShowSwapSelector(true);
                }, colors.primary, hasAnyPending)
          )}
        </View>,
      );
    }

    if (item.isGift) {
      rows.push(
        <View key="gift" style={[styles.typeRow, { borderColor: colors.border }]}>
          <Text style={[styles.typeRowLabel, { color: colors.foreground }]}>Gift</Text>
          <Text style={[styles.typeRowPriceText, { color: "#ec4899", fontSize: 18, fontFamily: "Inter_700Bold" }]}>
            Free to claim
          </Text>
          <Text style={[styles.typeRowSub, { color: colors.mutedForeground }]}>
            This item is being given away
          </Text>
          {!ownerView && (
            hasPendingGift
              ? renderPendingBtn("Request Pending")
              : renderActionBtn("Send Gift Request", <Gift size={15} color={hasAnyPending ? colors.mutedForeground : "#fff"} strokeWidth={2} />, () => { if (!blockedByVerification("canClaimGift")) setActiveRequestType("GIFT"); }, "#ec4899", hasAnyPending)
          )}
        </View>,
      );
    }

    return rows;
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <VerificationGateModal
        visible={showVerifModal}
        onClose={() => setShowVerifModal(false)}
        missing={verifMissing}
      />
      <PhotoLightbox
        photos={allPhotos}
        initialIndex={lightboxIndex}
        visible={lightboxVisible}
        onClose={() => setLightboxVisible(false)}
      />
      {renderRequestModal()}
      <SwapInventorySelector
        targetItem={{
          id: item.id,
          name: item.name ?? item.title,
          photos: item.photos,
          imageUrl: item.imageUrl,
          tier: item.tier,
          ownerId: item.ownerId ?? item.owner?.id,
          ownerName: item.owner?.displayName || item.owner?.username || undefined,
        }}
        isOpen={showSwapSelector}
        onClose={() => setShowSwapSelector(false)}
        onConfirm={async (offeredItemIds, requestedOwnerItemIds, msg) => {
          await handleSendRequest("SWAP", { offeredItemIds, requestedOwnerItemIds, message: msg });
        }}
      />
      <BorrowRequestSheet
        targetItem={{
          id: item.id,
          name: item.name ?? item.title,
          shareCoinPrice: (item as any).shareCoinPrice,
          replacementValue: item.replacementValue,
          tier: item.tier,
          originalValue: (item as any).originalValue,
        }}
        isOpen={showBorrowSheet}
        onClose={() => setShowBorrowSheet(false)}
        onConfirm={async (borrowData) => {
          await handleSendRequest("BORROW", undefined, borrowData);
        }}
      />

      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + (isWeb ? 34 : 0) + 100 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Photos */}
        {allPhotos.length > 0 ? (
          <View>
            <ScrollView
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              onMomentumScrollEnd={handlePhotoScroll}
              scrollEventThrottle={16}
            >
              {allPhotos.map((photo, index) => (
                <Pressable key={index} onPress={() => openLightbox(index)} style={{ width: screenWidth }}>
                  <Image
                    source={{ uri: photoUrl(photo) }}
                    style={[styles.heroImage, { width: screenWidth }]}
                    resizeMode="cover"
                  />
                  <View style={styles.zoomHint} pointerEvents="none">
                    <Feather name="zoom-in" size={14} color="#fff" />
                    <Text style={styles.zoomHintText}>Tap to zoom</Text>
                  </View>
                </Pressable>
              ))}
            </ScrollView>
            {allPhotos.length > 1 && (
              <View style={styles.dotRow}>
                {allPhotos.map((_, index) => (
                  <View
                    key={index}
                    style={[
                      styles.dot,
                      {
                        backgroundColor: index === activePhotoIndex ? colors.primary : colors.primary + "40",
                        width: index === activePhotoIndex ? 18 : 6,
                      },
                    ]}
                  />
                ))}
              </View>
            )}
          </View>
        ) : (
          <View style={[styles.heroPlaceholder, { backgroundColor: colors.muted }]}>
            <Feather name="package" size={64} color={colors.mutedForeground} />
          </View>
        )}

        <View style={styles.content}>
          {/* Title + Description grouped tightly */}
          <View style={{ gap: 4 }}>
          <Text style={[styles.title, { color: colors.foreground }]}>{item.name ?? item.title}</Text>

          {/* Description */}
          {item.description ? (
            <Text style={[styles.description, { color: colors.foreground }]}>{item.description}</Text>
          ) : null}
          </View>

          {/* Meta chips — location only */}
          {(item.neighbourhood ?? item.location) ? (
            <View style={styles.metaRow}>
              <View style={[styles.metaChip, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                <Feather name="map-pin" size={12} color={colors.mutedForeground} />
                <Text style={[styles.metaText, { color: colors.mutedForeground }]}>
                  {item.neighbourhood ?? item.location}
                </Text>
              </View>
            </View>
          ) : null}

          {/* Rules */}
          {item.rules ? (
            <View style={[styles.rulesBox, { backgroundColor: colors.accent, borderColor: colors.primary + "30" }]}>
              <Text style={[styles.rulesTitle, { color: colors.primary }]}>Rules</Text>
              <Text style={[styles.rulesText, { color: colors.accentForeground }]}>{item.rules}</Text>
            </View>
          ) : null}

          {/* Shared by */}
          {item.owner ? (
            <View style={{ gap: 6 }}>
              <View style={styles.sharedByRow}>
                <Text style={[styles.sharedByLabel, { color: colors.mutedForeground }]}>Shared by</Text>
                <Pressable
                  style={styles.sharedByName}
                  onPress={() => router.push(`/profile/${item.owner!.id}`)}
                >
                  <Text style={[styles.sharedByNameText, { color: colors.primary }]}>
                    {item.owner.displayName ?? item.owner.username}
                  </Text>
                  {(item.owner as any).isVerified ? (
                    <View accessibilityRole="image" accessibilityLabel="ID and payment method verified"><BadgeCheck size={16} fill="#0DCEA1" color="white" strokeWidth={1.5} /></View>
                  ) : null}
                </Pressable>
                {user && !isOwner ? (
                  <Pressable
                    testID="item-more"
                    accessibilityRole="button"
                    accessibilityLabel="Report or block"
                    hitSlop={10}
                    style={{ marginLeft: "auto" }}
                    onPress={() => {
                      const owner = item.owner!;
                      const ownerName = owner.displayName ?? owner.username;
                      Alert.alert(item.title ?? "Listing", undefined, [
                        { text: "Report this listing", onPress: () => moderation.report({ targetType: "item", targetId: item.id, label: "this listing", authorId: owner.id, authorName: ownerName }) },
                        { text: `Report ${ownerName}`, onPress: () => moderation.report({ targetType: "user", targetId: owner.id, label: ownerName, authorId: owner.id, authorName: ownerName }) },
                        { text: `Block ${ownerName}`, style: "destructive", onPress: () => moderation.confirmBlock(owner.id, ownerName) },
                        { text: "Cancel", style: "cancel" },
                      ]);
                    }}
                  >
                    <Feather name="more-horizontal" size={22} color={colors.mutedForeground} />
                  </Pressable>
                ) : null}
              </View>
              {conditionLabel ? (
                <View style={[styles.metaChip, { alignSelf: "flex-start", backgroundColor: colors.muted, borderColor: colors.border }]}>
                  <Text style={[styles.metaText, { color: colors.foreground, fontFamily: "Inter_700Bold" }]}>
                    {`Condition: ${conditionLabel}`}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Action section */}
          <View style={[styles.actionSection, { backgroundColor: colors.card, borderColor: colors.border }]}>
            {renderActions()}
          </View>
        </View>
      </ScrollView>

      {moderation.sheet}

      <InsufficientShareCoinsModal
        isOpen={showEarnModal}
        onClose={() => setShowEarnModal(false)}
        currentBalance={earnAvailable ?? Number((user as any)?.shareCoins ?? 0)}
        reserved={earnReserved}
        required={earnRequired}
        context={earnContext}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 },
  heroImage: { height: 280 },
  heroPlaceholder: { width: "100%", height: 280, alignItems: "center", justifyContent: "center" },
  dotRow: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 6, paddingVertical: 10 },
  dot: { height: 6, borderRadius: 3 },
  content: { padding: 20, gap: 16 },
  title: { fontSize: 22, fontFamily: "Inter_700Bold", letterSpacing: -0.3 },
  metaRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  metaChip: {
    flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20, borderWidth: 1,
  },
  metaText: { fontSize: 12, fontFamily: "Inter_500Medium" },
  description: { fontSize: 15, fontFamily: "Inter_400Regular", lineHeight: 22 },
  rulesBox: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 6 },
  rulesTitle: { fontSize: 13, fontFamily: "Inter_700Bold", textTransform: "uppercase", letterSpacing: 0.5 },
  rulesText: { fontSize: 14, fontFamily: "Inter_400Regular", lineHeight: 20 },
  sharedByRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  sharedByLabel: { fontSize: 14, fontFamily: "Inter_400Regular" },
  sharedByName: { flexDirection: "row", alignItems: "center", gap: 5 },
  sharedByNameText: { fontSize: 14, fontFamily: "Inter_700Bold" },
  actionSection: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 12 },

  // Type rows (borrow/rent/swap/gift)
  typeRow: {
    flexDirection: "column", gap: 4,
    paddingVertical: 12, borderBottomWidth: 1,
  },
  typeRowLabel: { fontSize: 18, fontFamily: "Inter_700Bold" },
  typeRowPrice: { flexDirection: "row", alignItems: "center", gap: 4 },
  typeRowPriceText: { fontSize: 18, fontFamily: "Inter_700Bold" },
  typeRowSub: { fontSize: 12, fontFamily: "Inter_400Regular" },
  typeRowMicro: { fontSize: 11, fontFamily: "Inter_400Regular" },
  swapValueRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  swapValueChip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20, borderWidth: 1 },
  swapValueChipText: { fontSize: 12, fontFamily: "Inter_500Medium" },
  swapTooltip: { fontSize: 12, fontFamily: "Inter_400Regular", lineHeight: 17, padding: 8, borderRadius: 8 },

  // Buttons
  actionBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 6, borderRadius: 10, paddingVertical: 12,
    marginTop: 6,
  },
  actionBtnText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  pendingBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 6, borderRadius: 10, paddingVertical: 12,
    borderWidth: 1, marginTop: 6,
  },
  pendingBtnText: { fontSize: 14, fontFamily: "Inter_500Medium" },
  editBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 6, borderRadius: 10, paddingVertical: 10, borderWidth: 1,
  },
  editBtnText: { fontSize: 14, fontFamily: "Inter_500Medium" },
  notifyBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 8, borderRadius: 12, paddingVertical: 13,
  },
  notifyBtnText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  wishlistBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 8, borderRadius: 12, paddingVertical: 12, borderWidth: 1,
  },
  wishlistBtnText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  notifyHint: { fontSize: 11, fontFamily: "Inter_400Regular", textAlign: "center" },
  giftHint: { fontSize: 13, fontFamily: "Inter_400Regular", textAlign: "center" },

  // Banner boxes
  bannerBox: {
    flexDirection: "row", alignItems: "flex-start", gap: 10,
    borderRadius: 12, borderWidth: 1, padding: 12,
  },
  bannerTitle: { fontSize: 13, fontFamily: "Inter_600SemiBold", marginBottom: 2 },
  rentAckRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginBottom: 10 },
  rentAckBox: { width: 16, height: 16, borderRadius: 4, borderWidth: 1.5, alignItems: "center", justifyContent: "center", marginTop: 2 },
  rentAckText: { flex: 1, fontSize: 12, fontFamily: "Inter_400Regular", lineHeight: 17 },
  bannerBody: { fontSize: 12, fontFamily: "Inter_400Regular", lineHeight: 17 },

  // Request modal
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)" },
  modalSheet: {
    borderTopLeftRadius: 24, borderTopRightRadius: 24,
    padding: 24, paddingBottom: 40, gap: 12,
  },
  modalHandle: { width: 40, height: 4, borderRadius: 2, alignSelf: "center", marginBottom: 4 },
  modalTitle: { fontSize: 18, fontFamily: "Inter_700Bold" },
  modalSubtitle: { fontSize: 14, fontFamily: "Inter_400Regular" },
  messageInput: {
    borderRadius: 12, borderWidth: 1,
    paddingHorizontal: 14, paddingVertical: 12,
    fontSize: 14, fontFamily: "Inter_400Regular", minHeight: 90,
  },
  sendBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 8, borderRadius: 14, paddingVertical: 14,
  },
  sendBtnText: { color: "#fff", fontSize: 15, fontFamily: "Inter_600SemiBold" },

  // Misc
  emptyTitle: { fontSize: 18, fontFamily: "Inter_600SemiBold" },
  zoomHint: {
    position: "absolute", bottom: 10, right: 10,
    flexDirection: "row", alignItems: "center", gap: 4,
    backgroundColor: "rgba(0,0,0,0.40)", paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10,
  },
  zoomHintText: { color: "#fff", fontSize: 11, fontFamily: "Inter_500Medium" },
});
