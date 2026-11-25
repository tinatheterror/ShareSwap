import { Feather } from "@expo/vector-icons";

// ── Image upload helpers ──────────────────────────────────────────────────────
const ALLOWED_MIME = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;

function getImageMimeType(asset: import("expo-image-picker").ImagePickerAsset): string {
  // Prefer the mimeType Expo reports (most reliable)
  const reported = asset.mimeType?.toLowerCase();
  if (reported && ALLOWED_MIME.includes(reported as any)) return reported;
  // HEIC/HEIF from iPhone — server doesn't accept them; tell multer it's JPEG
  // (Expo already decoded the pixel data; we're just labelling the upload)
  if (reported === "image/heic" || reported === "image/heif") return "image/jpeg";

  // Fall back to URI extension — strip query params and lowercase first
  const cleanUri = asset.uri.split("?")[0];
  const ext = (cleanUri.split(".").pop() ?? "jpg").toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png")  return "image/png";
  if (ext === "gif")  return "image/gif";
  if (ext === "webp") return "image/webp";
  return "image/jpeg"; // safe default
}

function getImageFilename(asset: import("expo-image-picker").ImagePickerAsset, index: number, prefix = "photo"): string {
  const mime = getImageMimeType(asset);
  const ext = mime.split("/")[1] === "jpeg" ? "jpg" : mime.split("/")[1];
  return `${prefix}-${index}.${ext}`;
}
import * as ImagePicker from "expo-image-picker";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Dimensions,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { apiRequest } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { isLocked } from "@/lib/verificationCapabilities";
import { Sparkles } from "lucide-react-native";
import { ShareCoinIcon } from "@/components/ShareCoinIcon";
import { ShareCoinValueCard } from "@/components/ShareCoinValueCard";
import { HeartPeopleIcon } from "@/components/HeartPeopleIcon";
import { NotificationBell } from "@/components/NotificationBell";
import Svg, { Path, Circle, Rect } from "react-native-svg";
import { useAiConsent } from "@/components/AiConsent";
import { PhotoEditorModal } from "@/components/PhotoEditorModal";
import { ReorderablePhotoGrid } from "@/components/ReorderablePhotoGrid";
import { moveItem } from "@/lib/photoReorder";
import { capDepositAtValue } from "@/lib/rental-calculator";
import { formatMoney } from "@/lib/money";
import { shareCoinTier, shareCoinsForTier, usePricingBands } from "@/lib/pricing-bands";

const ITEM_TYPES = [
  "Baby & Kids",
  "Clothing & Accessories",
  "Electronics",
  "Hobbies & Collectibles",
  "Home & Kitchen",
  "Tools & Equipment",
] as const;

const CONDITIONS = ["New / Like New", "Good", "Fair", "Well Loved"] as const;

const ORIGINAL_VALUES = [
  "Under $50",
  "$50–$199",
  "$200–$499",
  "$500+",
] as const;

type ShareMode = "isLendable" | "isSwappable" | "isRentable" | "isGift";

// Same wording and order as the web form's "Neighbours can" buttons.
const SHARE_MODES: { key: ShareMode; label: string; icon: keyof typeof Feather.glyphMap }[] = [
  { key: "isLendable", label: "Borrow It", icon: "heart" },
  { key: "isRentable", label: "Rent It", icon: "dollar-sign" },
  { key: "isSwappable", label: "Swap It", icon: "repeat" },
  { key: "isGift", label: "Have It", icon: "gift" },
];

const WEB_GREEN = "#0DCEA1";

type AvailabilityOption = "indefinitely" | "1month" | "3months" | "6months" | "1year" | "custom";
const AVAILABILITY_OPTIONS: { key: Exclude<AvailabilityOption, "custom" | "indefinitely">; label: string; months: number }[] = [
  { key: "1month", label: "1 month", months: 1 },
  { key: "3months", label: "3 months", months: 3 },
  { key: "6months", label: "6 months", months: 6 },
  { key: "1year", label: "1 year", months: 12 },
];

const FUZZY_CONDITIONS: Record<string, (typeof CONDITIONS)[number]> = {
  new: "New / Like New",
  "like new": "New / Like New",
  "new/like new": "New / Like New",
  "new / like new": "New / Like New",
  excellent: "New / Like New",
  good: "Good",
  "very good": "Good",
  fair: "Fair",
  okay: "Fair",
  used: "Fair",
  "well loved": "Well Loved",
  poor: "Well Loved",
  worn: "Well Loved",
};

function mapOriginalPrice(priceStr: string): string {
  const price = parseFloat(String(priceStr).replace(/[^0-9.]/g, ""));
  if (isNaN(price)) return "";
  if (price < 50) return "Under $50";
  if (price < 200) return "$50–$199";
  if (price < 500) return "$200–$499";
  return "$500+";
}

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// AI category strings -> our ITEM_TYPES chips
const CATEGORY_MAP: Record<string, (typeof ITEM_TYPES)[number]> = {
  Electronics: "Electronics",
  Tools: "Tools & Equipment",
  Sports: "Hobbies & Collectibles",
  "Home & Garden": "Home & Kitchen",
  "Books & Media": "Hobbies & Collectibles",
  Clothing: "Clothing & Accessories",
  "Toys & Games": "Baby & Kids",
  Kitchen: "Home & Kitchen",
  Outdoor: "Hobbies & Collectibles",
};

// AI conditionRating (1-5) -> our CONDITIONS chips
function mapCondition(rating: number): (typeof CONDITIONS)[number] {
  if (rating >= 4) return "New / Like New";
  if (rating === 3) return "Good";
  if (rating === 2) return "Fair";
  return "Well Loved";
}

// AI suggestedValueRange -> our ORIGINAL_VALUES chips
const VALUE_RANGE_MAP: Record<string, (typeof ORIGINAL_VALUES)[number]> = {
  "Under $50": "Under $50",
  "$50–$150": "$50–$199",
  "$150–$300": "$200–$499",
  "$300–$1,000": "$500+",
  "$1,000–$5,000": "$500+",
  "$5,000+": "$500+",
};

interface ShareScanAnalysis {
  name: string;
  description: string;
  category: string;
  conditionRating: number;
  suggestedValueRange: string | null;
}

// ─── Matching + tier helpers ──────────────────────────────────────────────────

function isGoodMatch(listingName: string, wishlistName: string): boolean {
  const normalize = (s: string) =>
    s.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter((w) => w.length > 2);
  const lw = normalize(listingName);
  const ww = normalize(wishlistName);
  return lw.some((w) => ww.includes(w)) || ww.some((w) => lw.includes(w));
}

function autoDetectCategory(name: string): (typeof ITEM_TYPES)[number] | "" {
  const n = name.toLowerCase();
  if (/baby|stroller|crib|diaper|toddler|kid|child|toy|pram|highchair|nursery|onesie|nappy/i.test(n))
    return "Baby & Kids";
  if (/clothing|dress|shirt|pants|jacket|coat|shoes|boots|hat|scarf|bag|purse|jewelry|watch|jeans|sneaker|hoodie|leggings|swimsuit/i.test(n))
    return "Clothing & Accessories";
  if (/phone|tablet|laptop|computer|camera|tv|speaker|headphone|console|monitor|drone|smartwatch|earbuds|router|printer/i.test(n))
    return "Electronics";
  if (/camping|tent|bike|bicycle|golf|guitar|fishing|kayak|ski|snowboard|yoga|dumbbell|board game|puzzle|lego|instrument/i.test(n))
    return "Hobbies & Collectibles";
  if (/kitchen|blender|mixer|pot|pan|vacuum|oven|microwave|fridge|coffee|couch|sofa|mattress|bed|lamp|furniture|curtain|rug/i.test(n))
    return "Home & Kitchen";
  if (/drill|saw|hammer|wrench|mower|lawn|garden|ladder|pressure washer|generator|chainsaw|sander|shovel|rake|hose/i.test(n))
    return "Tools & Equipment";
  return "";
}

const CONDITION_RATING: Record<string, number> = {
  "New / Like New": 10,
  "Good": 7,
  "Fair": 5,
  "Well Loved": 3,
};

const TIER_SUBTITLES: Record<number, string> = {
  1: "Budget Friendly",
  2: "Everyday Household Item",
  3: "Premium Item",
  4: "High Value Item",
};

// ─── Puzzle-people SVG icon ───────────────────────────────────────────────────

function PuzzlePeopleIcon({ size = 88 }: { size?: number }) {
  const h = Math.round(size * 0.625); // maintain 80:50 aspect ratio
  return (
    <Svg width={size} height={h} viewBox="0 0 80 50">
      {/* Left piece – slate blue; tab extends RIGHT to x=50 */}
      <Path
        d="M1,1 L40,1 L40,17 C40,17 50,17 50,25 C50,33 40,33 40,33 L40,49 L1,49 Z"
        fill="#6E82C8"
      />
      {/* Right piece – yellow; slot cut matching tab (also curves to x=50) */}
      <Path
        d="M40,1 L79,1 L79,49 L40,49 L40,33 C40,33 50,33 50,25 C50,17 40,17 40,17 Z"
        fill="#F5C542"
      />
      {/* Left person – head */}
      <Circle cx="19" cy="13" r="6" fill="#FAB87F" />
      {/* Left person – body */}
      <Path d="M10,38 Q10,26 19,26 Q28,26 28,38 L28,46 L10,46 Z" fill="#2B5FD9" />
      {/* Right person – head */}
      <Circle cx="59" cy="13" r="6" fill="#FAB87F" />
      {/* Right person – body */}
      <Path d="M50,38 Q50,26 59,26 Q68,26 68,38 L68,46 L50,46 Z" fill="#1F2937" />
      {/* Outer border */}
      <Rect x="1" y="1" width="78" height="48" rx="3" fill="none" stroke="#1F2937" strokeWidth="2" />
      {/* Connector outline – follows the tab edge */}
      <Path
        d="M40,1 L40,17 C40,17 50,17 50,25 C50,33 40,33 40,33 L40,49"
        fill="none"
        stroke="#1F2937"
        strokeWidth="2"
      />
    </Svg>
  );
}

// ─── Confetti burst ───────────────────────────────────────────────────────────

const CONFETTI_PALETTE = [
  "#FF6B6B", "#FFD93D", "#6BCB77", "#4D96FF",
  "#FF6B9D", "#A78BFA", "#0DCEA1", "#FB923C",
];

// Pre-generate deterministic-looking confetti pieces (seeded spread, no Math.random at render time)
const CONFETTI_PIECES = Array.from({ length: 24 }, (_, i) => ({
  left: 5 + ((i * 37 + 11) % 90),      // spread 5–95% of screen width
  delay: (i * 60) % 550,               // stagger 0–550 ms
  w: 7 + (i % 4) * 2,                  // 7–13 px wide
  h: 5 + (i % 3) * 2,                  // 5–9 px tall
  color: CONFETTI_PALETTE[i % CONFETTI_PALETTE.length],
  spinDir: i % 2 === 0 ? 1 : -1,
}));

function Confetti({ visible, screenWidth }: { visible: boolean; screenWidth: number }) {
  const anims = React.useRef(
    CONFETTI_PIECES.map(() => ({
      y: new Animated.Value(-50),
      opacity: new Animated.Value(0),
      spin: new Animated.Value(0),
    }))
  ).current;

  React.useEffect(() => {
    if (!visible) {
      anims.forEach((a) => { a.y.setValue(-50); a.opacity.setValue(0); a.spin.setValue(0); });
      return;
    }
    anims.forEach((a, i) => {
      const piece = CONFETTI_PIECES[i];
      a.y.setValue(-50);
      a.opacity.setValue(0);
      a.spin.setValue(0);
      Animated.sequence([
        Animated.delay(piece.delay),
        Animated.parallel([
          Animated.timing(a.opacity, { toValue: 1, duration: 100, useNativeDriver: true }),
          Animated.timing(a.y, { toValue: 480, duration: 1800 + (i % 5) * 200, useNativeDriver: true }),
          Animated.timing(a.spin, { toValue: piece.spinDir * 6, duration: 1800, useNativeDriver: true }),
        ]),
        Animated.timing(a.opacity, { toValue: 0, duration: 250, useNativeDriver: true }),
      ]).start();
    });
  }, [visible]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {CONFETTI_PIECES.map((piece, i) => (
        <Animated.View
          key={i}
          style={{
            position: "absolute",
            left: (piece.left / 100) * screenWidth,
            top: 0,
            width: piece.w,
            height: piece.h,
            backgroundColor: piece.color,
            borderRadius: 2,
            opacity: anims[i].opacity,
            transform: [
              { translateY: anims[i].y },
              {
                rotate: anims[i].spin.interpolate({
                  inputRange: [-6, 6],
                  outputRange: ["-1080deg", "1080deg"],
                }),
              },
            ],
          }}
        />
      ))}
    </View>
  );
}

interface MatchWishlist {
  id: number;
  userId: number;
  itemName: string;
  description?: string;
  neededDate?: string;
  returnDate?: string;
  username?: string;
  displayName?: string;
}

function MatchModal({
  visible,
  match,
  listedItem,
  colors,
  onDone,
}: {
  visible: boolean;
  match: MatchWishlist | null;
  listedItem: any;
  colors: any;
  onDone: () => void;
}) {
  const scaleAnim = React.useRef(new Animated.Value(0.85)).current;
  const opacityAnim = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    if (visible) {
      Animated.parallel([
        Animated.spring(scaleAnim, { toValue: 1, damping: 20, stiffness: 300, useNativeDriver: true }),
        Animated.timing(opacityAnim, { toValue: 1, duration: 200, useNativeDriver: true }),
      ]).start();
    } else {
      scaleAnim.setValue(0.85);
      opacityAnim.setValue(0);
    }
  }, [visible]);

  // Auto-notify wishlist owner as soon as the modal appears
  React.useEffect(() => {
    if (!visible || !match || !listedItem?.id) return;
    apiRequest("POST", "/api/wishlist-match-notification", {
      itemId: listedItem.id,
      wishlistId: match.id,
      wishlistOwnerId: match.userId,
    }).catch(() => {});
  }, [visible]);

  if (!match) return null;

  const requesterName = match.displayName || match.username || "your neighbour";

  const coins = (() => {
    if (match.neededDate && match.returnDate) {
      const days =
        Math.ceil(
          (new Date(match.returnDate).getTime() - new Date(match.neededDate).getTime()) /
            (1000 * 60 * 60 * 24),
        ) + 1;
      return 10 + Math.min(days, 10);
    }
    return 10;
  })();

  const screenWidth = Dimensions.get("window").width;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onDone}>
      <View style={mm.overlay}>
        {/* Confetti falls over the whole overlay */}
        <Confetti visible={visible} screenWidth={screenWidth} />

        <Animated.View style={[mm.card, { opacity: opacityAnim, transform: [{ scale: scaleAnim }] }]}>
          {/* Teal header */}
          <View style={mm.header}>
            <View style={mm.iconWrap}>
              <PuzzlePeopleIcon size={88} />
            </View>
            <Text style={mm.niceText}>It's a Match!</Text>
            <Text style={mm.matchedWith}>You matched with {requesterName}</Text>
          </View>

          {/* Match details */}
          <View style={mm.body}>
            <View style={[mm.matchCard, { borderColor: "#2dd4bf", backgroundColor: "#f0fdfa" }]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <Text style={mm.matchItemName} numberOfLines={1}>{match.itemName}</Text>
                <Feather name="check-circle" size={15} color="#0f766e" />
              </View>
              {match.description ? (
                <Text style={mm.matchDesc} numberOfLines={2}>{match.description}</Text>
              ) : null}
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: 8, flexWrap: "wrap" }}>
                <View style={mm.avatarRow}>
                  <View style={mm.avatar}>
                    <Text style={mm.avatarText}>{requesterName.charAt(0).toUpperCase()}</Text>
                  </View>
                  <Text style={mm.avatarName}>{requesterName}</Text>
                </View>
                {match.neededDate ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    <Feather name="calendar" size={13} color="#0f766e" />
                    <Text style={mm.dateText}>
                      {new Date(match.neededDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                      {match.returnDate
                        ? ` – ${new Date(match.returnDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
                        : ""}
                    </Text>
                  </View>
                ) : null}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10 }}>
                <ShareCoinIcon size={20} />
                <Text style={mm.coinsText}>Earn {coins} ShareCoins for helping!</Text>
              </View>
            </View>

            <Text style={mm.confirmText}>
              We've let them know your item matches what they're looking for. If they want it,
              they'll send you a request.
            </Text>

            <Pressable style={[mm.gotItBtn, { backgroundColor: colors.primary }]} onPress={onDone}>
              <Text style={mm.gotItText}>Got it</Text>
            </Pressable>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

/**
 * The item's replacement value for a listing that includes borrow or rent, as the server worked it out: the AI's current market value, or
 * the fallback when the AI was not sure enough. It is the maximum charge if the item is not returned, it sets the deposits and the rental
 * prefills, and the owner cannot change it. Never worked out in the app.
 */
type ValuationPreview = {
  valuationToken: string;
  currency: string;
  valuationSource: "ai" | "fallback";
  replacementValue: number;
  maxCharge: number;
  borrowDepositBase: number;
  rentalDeposit: number;
  rentalWeeklyRate: number;
  borrowRentCap: number;
  borrowRentBlocked: boolean;
  borrowRentMessage: string | null;
  reestimatesRemaining: number;
  reestimateLimitReached: boolean;
};

/** The text fields the estimate is made from. They are committed when the owner finishes editing one (never per keystroke). */
type ValuationText = { name: string; description: string; brand: string };

const overCapMessage = (cap: number | null | undefined) => `Items valued over ${cap ? formatMoney(cap) : "the limit"} can't be borrowed or rented yet. You can still list it for swap or gift.`;
const maxChargeInfo = (who: "borrower" | "renter") => `This is the most you can recover from the ${who}.`;
const LOW_CONFIDENCE_NOTE = "Low-confidence estimate. Add brand, model, details or clearer photos to improve the estimate.";

export default function ShareScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const isWeb = Platform.OS === "web";
  const topPad = isWeb ? 67 : insets.top;

  const params = useLocalSearchParams<{ prefill?: string }>();

  const [choiceVisible, setChoiceVisible] = useState(true);
  const [importVisible, setImportVisible] = useState(false);
  const [importPhotos, setImportPhotos] = useState<ImagePicker.ImagePickerAsset[]>([]);

  useFocusEffect(
    useCallback(() => {
      // When arriving from "I Have This Item!", skip choice screen
      if (params.prefill) {
        setChoiceVisible(false);
        setImportVisible(false);
      } else {
        setChoiceVisible(true);
        setImportVisible(false);
        setImportPhotos([]);
      }
    }, [params.prefill])
  );

  const [photos, setPhotos] = useState<ImagePicker.ImagePickerAsset[]>([]);
  const [editingPhotoIndex, setEditingPhotoIndex] = useState<number | null>(null);
  const [photoDragging, setPhotoDragging] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [itemType, setItemType] = useState<string>("");
  const [condition, setCondition] = useState<string>("");
  const [originalValue, setOriginalValue] = useState<string>("");
  const [modes, setModes] = useState<Record<ShareMode, boolean>>({
    // Borrow and rent start off: choosing either is what asks for the AI consent (swap and gift never need it).
    isLendable: false,
    isSwappable: false,
    isRentable: false,
    isGift: false,
  });
  const [brand, setBrand] = useState("");
  const [swapDesiredItem, setSwapDesiredItem] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [locality, setLocality] = useState("");
  const [locationVisible, setLocationVisible] = useState(false);
  const [isLoadingLocation, setIsLoadingLocation] = useState(false);
  const [availability, setAvailability] = useState<AvailabilityOption>("indefinitely");
  const [availableFrom, setAvailableFrom] = useState("");
  const [availableTo, setAvailableTo] = useState("");
  const [rateInput, setRateInput] = useState<string | null>(null);
  const [rateInputX, setRateInputX] = useState(0);
  const [depositInputX, setDepositInputX] = useState(0);
  const [depositOverMax, setDepositOverMax] = useState(false);
  const [depositInput, setDepositInput] = useState<string | null>(null);
  const [showSwapTooltip, setShowSwapTooltip] = useState(false);
  const [showMaxChargeInfo, setShowMaxChargeInfo] = useState<"borrower" | "renter" | null>(null);
  const [valuation, setValuation] = useState<ValuationPreview | null>(null);
  // The AI could not be reached (or the hourly limit is used): the item can still be listed; borrow and rent are saved off and valued later.
  const [valuationUnavailable, setValuationUnavailable] = useState(false);
  const [valuationError, setValuationError] = useState<string | null>(null);
  const valuationTokenRef = React.useRef<string | null>(null);
  // What the current token (or the "unavailable" answer) was made for, so a publish only asks again if the details moved on.
  const valuationKeyRef = React.useRef("");
  const valuationUnavailableRef = React.useRef(false);
  const valuationSeq = React.useRef(0);
  // The estimate in flight (the newest one), so publishing can wait for it. A web-search estimate can take a minute.
  const valuationPromiseRef = React.useRef<Promise<void> | null>(null);
  const [valuationCanadaOnly, setValuationCanadaOnly] = useState(false);
  const [isLoadingValuation, setIsLoadingValuation] = useState(false);
  const [committed, setCommitted] = useState<ValuationText>({ name: "", description: "", brand: "" });
  // Bumped when ShareScan fills fields in: that is a finished edit, so the estimate may look at the new text.
  const [autofillTick, setAutofillTick] = useState(0);
  const [country, setCountry] = useState("Canada");
  const [aiScanEnabled, setAiScanEnabled] = useState(false);
  const [isAiGenerating, setIsAiGenerating] = useState(false);
  const [isFromImport, setIsFromImport] = useState(false);
  const [itemTypeVisible, setItemTypeVisible] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const lastDetectedName = React.useRef("");

  // Match modal state
  const [matchModalVisible, setMatchModalVisible] = useState(false);
  const [matchedWishlist, setMatchedWishlist] = useState<MatchWishlist | null>(null);
  const [listedItem, setListedItem] = useState<any>(null);

  // Pre-fill name when arriving from wishlist "I Have This Item!"
  React.useEffect(() => {
    if (params.prefill) {
      setName(params.prefill);
      setChoiceVisible(false);
    }
  }, [params.prefill]);

  // Start with the member's saved location, as the web form does.
  React.useEffect(() => {
    if (postalCode || !user?.defaultPostalCode) return;
    const saved = user.defaultPostalCode;
    setPostalCode(saved);
    if (user.defaultCity) setLocality(user.defaultCity);
    apiRequest("GET", `/api/geo/geocode?query=${encodeURIComponent(saved)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.lat && data?.lon) setCoords({ lat: Number(data.lat), lon: Number(data.lon) });
      })
      .catch(() => {});
  }, [user?.defaultPostalCode, user?.defaultCity]);

  // Category from the name, asked for when the name field is left (web does the same on blur).
  async function detectItemCategory(itemName: string) {
    const trimmed = itemName.trim();
    if (trimmed.length < 3 || trimmed === lastDetectedName.current) return;
    lastDetectedName.current = trimmed;
    if (!(await ensureAiConsent("category_suggestion", { askOnce: true }))) {
      const guess = autoDetectCategory(trimmed);
      if (guess && !itemType) setItemType(guess);
      return;
    }
    try {
      const res = await apiRequest("POST", "/api/detect-category", { itemName: trimmed });
      const data = await res.json();
      if (data.category && (ITEM_TYPES as readonly string[]).includes(data.category)) setItemType(data.category);
    } catch {
      // The category stays as it is; the member can pick one.
    }
  }

  function resetForm() {
    setPhotos([]);
    setName("");
    setDescription("");
    setItemType("");
    setCondition("");
    setOriginalValue("");
    setBrand("");
    setSwapDesiredItem("");
    setModes({ isLendable: false, isSwappable: false, isRentable: false, isGift: false });
    setAvailability("indefinitely");
    setAvailableFrom("");
    setAvailableTo("");
    setRateInput(null);
    setDepositInput(null);
    setValuation(null);
    setValuationUnavailable(false);
    setValuationError(null);
    valuationTokenRef.current = null;
    valuationKeyRef.current = "";
    valuationUnavailableRef.current = false;
    valuationSeq.current += 1;
    setCommitted({ name: "", description: "", brand: "" });
    setAiScanEnabled(false);
    setIsFromImport(false);
    setShowErrors(false);
    lastDetectedName.current = "";
  }

  // "Have It" (gift) stands alone: choosing it clears the other three and they stay off until it is switched off.
  // The first time the owner turns on borrow or rent (or ShareScan) they are asked about "AI for listings" (the AI works out the maximum
  // charge). "Not now" leaves it unselected; swap and gift never need it.
  async function toggleMode(key: ShareMode) {
    if ((key === "isLendable" || key === "isRentable") && !modes[key] && !modes.isGift) {
      if (!(await ensureAiConsent("ai_listings"))) return;
      commitText();
    }
    setModes((prev) => {
      if (key === "isGift") {
        const next = !prev.isGift;
        return next
          ? { isLendable: false, isSwappable: false, isRentable: false, isGift: true }
          : { ...prev, isGift: false };
      }
      if (prev.isGift) return prev;
      return { ...prev, [key]: !prev[key] };
    });
  }

  function chooseAvailability(option: AvailabilityOption) {
    setAvailability(option);
    if (option === "indefinitely") {
      setAvailableFrom("");
      setAvailableTo("");
    } else if (option !== "custom") {
      const months = AVAILABILITY_OPTIONS.find((o) => o.key === option)!.months;
      const today = new Date();
      const end = new Date(today);
      end.setMonth(end.getMonth() + months);
      setAvailableFrom(isoDate(today));
      setAvailableTo(isoDate(end));
    }
  }

  // Same as the web "Use Current Location": an IP-based lookup, so no device location permission is needed.
  async function fillCurrentLocation() {
    setIsLoadingLocation(true);
    try {
      const res = await fetch("https://api.bigdatacloud.net/data/reverse-geocode-client");
      if (!res.ok) throw new Error("lookup failed");
      const data = await res.json();
      const place = data.locality || data.city || data.principalSubdivision || "";
      if (data.countryName) setCountry(String(data.countryName));
      if (data.latitude && data.longitude) setCoords({ lat: Number(data.latitude), lon: Number(data.longitude) });
      if (data.postcode) setPostalCode(String(data.postcode));
      if (place) setLocality(place);
      if (!data.latitude && !place) throw new Error("no location");
    } catch {
      Alert.alert("Could Not Find Location", "Please enter your postal code manually.");
    } finally {
      setIsLoadingLocation(false);
    }
  }

  async function pickPhoto() {
    if (photos.length >= 5) return;
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("Permission needed", "Please allow photo access to add a picture of your item.");
      return;
    }
    const remaining = 5 - photos.length;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.6,
      base64: true,
      allowsMultipleSelection: true,
      selectionLimit: remaining,
      presentationStyle: ImagePicker.UIImagePickerPresentationStyle.FULL_SCREEN,
    });
    if (!result.canceled && result.assets.length > 0) {
      setPhotos((prev) => [...prev, ...result.assets].slice(0, 5));
    }
  }

  async function appendImageUpload(
    formData: FormData,
    fieldName: string,
    asset: ImagePicker.ImagePickerAsset,
    index: number,
    prefix: string,
  ) {
    const filename = getImageFilename(asset, index, prefix);
    if (Platform.OS === "web") {
      const blob = await fetch(asset.uri).then((response) => {
        if (!response.ok) throw new Error("Could not read the selected photo.");
        return response.blob();
      });
      formData.append(fieldName, blob, filename);
      return;
    }

    formData.append(fieldName, {
      uri: asset.uri,
      name: filename,
      type: getImageMimeType(asset),
    } as any);
  }

  const { ensureAiConsent } = useAiConsent();

  // The server's numbers (deposit bands, rates, ShareCoin tiers); nothing below keeps a copy.
  const bands = usePricingBands();
  const wantsBorrowRent = modes.isLendable || modes.isRentable;

  // The ShareCoin tier comes only from the owner's original price range and the condition, never from the AI value.
  const tier = name.trim() && originalValue && condition && itemType && photos.length > 0
    ? shareCoinTier(bands, originalValue, condition)
    : null;
  const tierCoins = tier ? shareCoinsForTier(bands, tier) : null;

  // The first three photos as data URLs, for AI auto-fill and the valuation (photos picked as screenshots have none).
  function photoDataUrls(): string[] {
    return photos
      .slice(0, 3)
      .filter((p) => !!p.base64)
      .map((p) => `data:${getImageMimeType(p)};base64,${p.base64}`);
  }

  const currentText = (): ValuationText => ({ name: name.trim(), description: description.trim(), brand: brand.trim() });
  // The owner has finished editing a field (or made a choice): the estimate may now look at the new text.
  function commitText() {
    setCommitted((prev) => {
      const next = currentText();
      return prev.name === next.name && prev.description === next.description && prev.brand === next.brand ? prev : next;
    });
  }
  const photoKey = photos.map((p) => p.uri).sort().join("|");
  const valuationKey = (text: ValuationText) =>
    JSON.stringify([text.name, text.description, text.brand, condition, originalValue, itemType, modes.isLendable, modes.isRentable, photoKey, country]);

  // Asks the server for the item's replacement value. Used once the borrow or rent details are in place, and again, automatically, while
  // the value is the fallback and the owner has finished editing brand, details or photos (the server stops after its limit). Passing the
  // previous token lets the server count those re-estimates.
  function requestValuation(text: ValuationText): Promise<void> {
    const promise = runValuation(text);
    valuationPromiseRef.current = promise;
    return promise;
  }

  async function runValuation(text: ValuationText): Promise<void> {
    const seq = ++valuationSeq.current;
    const key = valuationKey(text);
    setIsLoadingValuation(true);
    try {
      const res = await apiRequest("POST", "/api/valuation/preview", {
        name: text.name,
        description: text.description,
        itemType,
        category: itemType,
        brand: text.brand || undefined,
        condition,
        conditionRating: CONDITION_RATING[condition] ?? 5,
        originalValue,
        country,
        photos: photoDataUrls(),
        isLendable: modes.isLendable,
        isRentable: modes.isRentable,
        valuationToken: valuationTokenRef.current || undefined,
      });
      const data = (await res.json()) as ValuationPreview;
      if (seq !== valuationSeq.current) return;
      valuationTokenRef.current = data.valuationToken;
      valuationKeyRef.current = key;
      valuationUnavailableRef.current = false;
      setValuation(data);
      setValuationUnavailable(false);
      setValuationError(null);
      setValuationCanadaOnly(false);
    } catch (error) {
      if (seq !== valuationSeq.current) return;
      const code = (error as { code?: string }).code;
      setValuationCanadaOnly(code === "BORROW_RENT_CANADA_ONLY");
      valuationTokenRef.current = null;
      setValuation(null);
      if (code === "VALUATION_UNAVAILABLE" || code === "VALUATION_RATE_LIMITED") {
        valuationKeyRef.current = key;
        valuationUnavailableRef.current = true;
        setValuationUnavailable(true);
        setValuationError(null);
      } else {
        valuationKeyRef.current = "";
        valuationUnavailableRef.current = false;
        setValuationUnavailable(false);
        setValuationError((error as Error).message || "Couldn't estimate the value. Please try again.");
      }
    } finally {
      if (seq === valuationSeq.current) setIsLoadingValuation(false);
    }
  }

  React.useEffect(() => {
    if (autofillTick > 0) commitText();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autofillTick]);

  // The estimate runs only when borrow or rent is part of the listing, on committed text (field blur) and discrete choices (photos,
  // condition, price range, category), debounced, never per keystroke. Swap and gift listings never call it.
  const aiConsented = (user?.aiConsents ?? []).includes("ai_listings");
  React.useEffect(() => {
    if (!wantsBorrowRent || !aiConsented || !committed.name || !condition || !originalValue || !itemType || photos.length === 0) {
      valuationSeq.current += 1;
      setValuation(null);
      setValuationUnavailable(false);
      setValuationError(null);
      setValuationCanadaOnly(false);
      setIsLoadingValuation(false);
      valuationPromiseRef.current = null;
      valuationTokenRef.current = null;
      valuationKeyRef.current = "";
      valuationUnavailableRef.current = false;
      return;
    }
    const timer = setTimeout(() => { void requestValuation(committed); }, 800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsBorrowRent, aiConsented, committed, condition, originalValue, itemType, photoKey, country]);

  // What the server says the item is worth (its maximum charge) and what follows from it. Nothing is worked out here.
  const maxNonReturnCharge = valuation ? formatMoney(Math.round(valuation.maxCharge)) : null;
  // Over the borrow and rent limit: the pricing is hidden and one message says so (swap and gift still work).
  const overBorrowRentCap = !!valuation?.borrowRentBlocked;
  // "Maximum charge if not returned" on the Borrow and Rental cards: the server's value only, with a note when it is the fallback, and
  // a brief state while an automatic re-estimate runs. The owner cannot edit it; they accept it or turn borrow and rent off.
  const maxChargeBlock = (borderColor: string, paddingLeft: number, who: "borrower" | "renter") =>
    maxNonReturnCharge || isLoadingValuation || valuationUnavailable || valuationError ? (
      <View style={[wf.infoDivider, { borderTopColor: borderColor, paddingLeft, gap: 4 }]}>
        {maxNonReturnCharge ? (
          <View style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
              <Text style={wf.infoLabel}>
                Maximum charge if not returned: <Text testID="max-charge" style={wf.infoValueSm}>{maxNonReturnCharge}</Text>
              </Text>
              <Pressable testID="max-charge-info" onPress={() => setShowMaxChargeInfo((v) => (v === who ? null : who))} hitSlop={8} accessibilityRole="button" accessibilityLabel="About the maximum charge. Tap for details.">
                <Feather name="info" size={13} color="#6b7280" />
              </Pressable>
            </View>
            {showMaxChargeInfo === who ? <Text testID="max-charge-info-text" style={wf.infoNote}>{maxChargeInfo(who)}</Text> : null}
          </View>
        ) : null}
        {isLoadingValuation ? (
          <View testID="updating-estimate" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={wf.infoNote}>{valuation ? "Updating estimate…" : "Estimating replacement value…"}</Text>
          </View>
        ) : null}
        {valuation?.valuationSource === "fallback" && !isLoadingValuation ? (
          <Text testID="low-confidence-note" style={wf.infoNote}>{LOW_CONFIDENCE_NOTE}</Text>
        ) : null}
        {valuationUnavailable && !isLoadingValuation ? (
          <Text testID="valuation-unavailable" style={wf.infoNote}>
            We can't estimate the value right now. You can still list this item: borrowing and renting will stay off until it has been valued, and we'll let you know.
          </Text>
        ) : null}
        {valuationError && !isLoadingValuation ? <Text style={wf.error}>{valuationError}</Text> : null}
      </View>
    ) : null;
  const rentalDefaultRate = valuation?.rentalWeeklyRate ?? null;
  const rentalDefaultDeposit = valuation?.rentalDeposit ?? null;
  const parsedRate = rateInput !== null ? parseInt(rateInput, 10) : NaN;
  const parsedDeposit = depositInput !== null ? parseInt(depositInput, 10) : NaN;
  const rentalRate = !isNaN(parsedRate) && parsedRate >= 1 ? parsedRate : rentalDefaultRate;
  const rentalDeposit = !isNaN(parsedDeposit) && parsedDeposit >= 0
    ? (valuation ? capDepositAtValue(parsedDeposit, valuation.replacementValue) : parsedDeposit)
    : rentalDefaultDeposit;

  function applyAiData(data: {
    title?: string;
    description?: string;
    condition?: string;
    category?: string;
    brand?: string;
    model?: string;
    originalPrice?: string;
  }) {
    if (data.title) {
      let nameWithBrand = data.title;
      if (data.brand && !data.title.toLowerCase().startsWith(data.brand.toLowerCase())) {
        nameWithBrand = `${data.brand} ${data.title}`;
      }
      setName(nameWithBrand.split(/\s+/).slice(0, 5).join(" ").toLowerCase());
    }
    if (data.brand) setBrand(data.brand);
    if (data.description) {
      const prefix = data.model ? (data.brand ? `${data.brand} ${data.model}` : data.model) : "";
      setDescription(prefix ? `${prefix} — ${data.description}` : data.description);
    }
    if (data.condition) {
      const trimmed = data.condition.trim();
      const resolved = (CONDITIONS as readonly string[]).includes(trimmed)
        ? trimmed
        : FUZZY_CONDITIONS[trimmed.toLowerCase()] || "Good";
      setCondition(resolved);
    }
    if (data.category && (ITEM_TYPES as readonly string[]).includes(data.category)) setItemType(data.category);
    if (data.originalPrice) {
      const mapped = mapOriginalPrice(data.originalPrice);
      if (mapped) setOriginalValue(mapped);
    }
  }

  function clearAiFields() {
    setName("");
    setDescription("");
    setCondition("");
    setItemType("");
    setOriginalValue("");
    setBrand("");
  }

  async function handleAiAutofill() {
    const urls = photoDataUrls();
    if (urls.length === 0) {
      Alert.alert("ShareScan", "Add a photo from your library or camera first.");
      setAiScanEnabled(false);
      return;
    }
    // Names OpenAI and what is shared before the first photo leaves the device.
    if (!(await ensureAiConsent("ai_listings"))) {
      setAiScanEnabled(false);
      return;
    }
    setIsAiGenerating(true);
    try {
      const res = await apiRequest("POST", "/api/listings/ai-generate", { imageDataUrls: urls });
      const data = await res.json();
      applyAiData(data);
      if (data.catalogMatch?.msrp > 0) {
        const mapped = mapOriginalPrice(String(data.catalogMatch.msrp));
        if (mapped) setOriginalValue(mapped);
      }
      setAutofillTick((n) => n + 1);
      Alert.alert("Listing details generated", "Review and edit before publishing.");
    } catch {
      Alert.alert("Couldn't generate listing details. Try again.");
      setAiScanEnabled(false);
    } finally {
      setIsAiGenerating(false);
    }
  }

  const hasLocation = !!postalCode.trim() || !!coords;
  const errors: Record<string, string> = {};
  if (!name.trim()) errors.name = "Name is required";
  if (!itemType) errors.itemType = "Item type is required";
  if (description.trim().length < 10) errors.description = "Please provide a detailed description";
  if (!originalValue) errors.originalValue = "Original value is required";
  if (!condition) errors.condition = "Condition is required";
  if (photos.length === 0) errors.photos = "Please add at least one photo";
  if (!Object.values(modes).some(Boolean)) errors.modes = "Please select at least one option";
  if (wantsBorrowRent && valuationCanadaOnly && valuationError) errors.value = valuationError;
  if (wantsBorrowRent && valuation?.borrowRentBlocked) errors.value = overCapMessage(valuation.borrowRentCap);
  if (!hasLocation) errors.location = "Location is required - please enter a postal code";
  if (availability === "custom" && (availableFrom && !DATE_RE.test(availableFrom) || availableTo && !DATE_RE.test(availableTo))) {
    errors.dates = "Use the format YYYY-MM-DD";
  }

  const analyzeMutation = useMutation({
    mutationFn: async (assets: ImagePicker.ImagePickerAsset[]) => {
      // The photos go to OpenAI: ask first. Without agreement ShareScan is unavailable and the listing is filled in by hand.
      if (!(await ensureAiConsent("ai_listings"))) throw Object.assign(new Error("ShareScan needs your permission to send photos to OpenAI."), { aiDeclined: true });
      const formData = new FormData();
      await Promise.all(
        assets.map((asset, i) =>
          appendImageUpload(formData, "photos", asset, i, "screenshot"),
        ),
      );
      const res = await apiRequest("POST", "/api/smartscan/analyze", formData);
      return res.json() as Promise<{ analysis: ShareScanAnalysis }>;
    },
    onSuccess: ({ analysis }, assets) => {
      resetForm();
      setIsFromImport(true);
      setPhotos([assets[0]]);
      setName(analysis.name || "");
      setDescription(analysis.description || "");
      setItemType(CATEGORY_MAP[analysis.category] || "");
      setCondition(mapCondition(analysis.conditionRating));
      setOriginalValue(
        (analysis.suggestedValueRange && VALUE_RANGE_MAP[analysis.suggestedValueRange]) || ""
      );
      setImportVisible(false);
      setAutofillTick((n) => n + 1);
    },
    onError: (error: Error) => {
      if ((error as { aiDeclined?: boolean }).aiDeclined) return;
      Alert.alert("Couldn't read that listing", error.message);
    },
  });

  async function pickImportScreenshots() {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("Permission needed", "Please allow photo access to import a listing screenshot.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.9,
      allowsMultipleSelection: true,
      selectionLimit: 5,
      presentationStyle: ImagePicker.UIImagePickerPresentationStyle.FULL_SCREEN,
    });
    if (!result.canceled && result.assets.length > 0) {
      setImportPhotos((prev) => [...prev, ...result.assets].slice(0, 5));
    }
  }

  const createItemMutation = useMutation({
    mutationFn: async () => {
      const firstError = Object.values(errors)[0];
      if (firstError) throw new Error(firstError);

      const formData = new FormData();
      formData.append("name", name.trim());
      formData.append("description", description.trim());
      formData.append("itemType", itemType);
      formData.append("category", itemType);
      formData.append("condition", condition);
      formData.append("conditionRating", String(CONDITION_RATING[condition] ?? 7));
      formData.append("originalValue", originalValue);
      if (brand) formData.append("brand", brand);
      formData.append("country", country);
      Object.entries(modes).forEach(([key, value]) => {
        formData.append(key, String(value));
      });

      // Borrow and rent: make sure the estimate is for exactly what is being published (a field may not have been left yet), then send its
      // signed token. The owner never sends a value. If the AI could not be reached, borrow and rent are saved off and valued later.
      if (wantsBorrowRent) {
        // An estimate still running (it can take a minute) is waited for, not abandoned; a newer one that started meanwhile is waited for too.
        while (valuationPromiseRef.current) {
          const running = valuationPromiseRef.current;
          await running;
          if (valuationPromiseRef.current === running) break;
        }
        const text = currentText();
        if (valuationKeyRef.current !== valuationKey(text)) await requestValuation(text);
        if (valuationTokenRef.current) {
          formData.append("valuationToken", valuationTokenRef.current);
        } else if (!valuationUnavailableRef.current) {
          throw new Error(valuationError || "We couldn't estimate the item's value. Please try again, or turn off Borrow and Rent.");
        }
      }

      if (postalCode.trim()) formData.append("postalCode", postalCode.trim());
      if (coords) {
        formData.append("latitude", String(coords.lat));
        formData.append("longitude", String(coords.lon));
      }

      // Swapping: what the owner would like in return, and a heads-up when a match is listed.
      if (modes.isSwappable && swapDesiredItem.trim()) {
        formData.append("swapDesiredItem", swapDesiredItem.trim());
        formData.append("swapNotifyOnMatch", "true");
      }

      if (!modes.isGift) {
        if (availableFrom) formData.append("availableFromDate", availableFrom);
        if (availableTo) formData.append("availableToDate", availableTo);
      }

      if (modes.isRentable) {
        if (rentalRate !== null) formData.append("dollarsPrice", String(rentalRate));
        if (rentalDeposit !== null) formData.append("rentalSecurityDeposit", String(rentalDeposit));
      }

      await Promise.all(
        photos.map((photo, index) =>
          appendImageUpload(formData, "photos", photo, index, "photo"),
        ),
      );

      const res = await apiRequest("POST", "/api/items", formData);
      return res.json();
    },
    onSuccess: async (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/user"] });

      // Check for wishlist matches before resetting the form (we need `name`)
      try {
        const res = await apiRequest("GET", "/api/all-wishlists");
        const wishlists: MatchWishlist[] = await res.json();
        const currentUserId = user?.id;
        const match = wishlists.find(
          (w) => w.userId !== currentUserId && isGoodMatch(name, w.itemName),
        );
        if (match) {
          setListedItem(data);
          setMatchedWishlist(match);
          resetForm();
          setMatchModalVisible(true);
          return;
        }
      } catch {
        // Matching failed silently — listing still succeeded
      }

      const pending = !!data?.borrowRentPending;
      resetForm();
      Alert.alert(
        "Listed!",
        pending
          ? "Your item is now live for neighbours to see. We couldn't estimate its value just now, so borrowing and renting are off for the moment. We'll value it and let you know, and you can turn them on then."
          : "Your item is now live for neighbours to see.",
        [{ text: "View it", onPress: () => router.push(`/item/${data.id}` as any) }],
      );
    },
    onError: (error: Error) => {
      Alert.alert("Couldn't list item", error.message);
    },
  });

  if (choiceVisible) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <View
          style={[
            styles.header,
            { paddingTop: topPad + 12, borderBottomColor: "transparent", backgroundColor: colors.primary },
          ]}
        >
          <View style={styles.headerTitleRow}>
            <Text style={[styles.title, { color: colors.foreground, flex: 1 }]}>Share</Text>
            <NotificationBell />
          </View>
        </View>

        <ScrollView contentContainerStyle={cm.fullScroll} showsVerticalScrollIndicator={false}>
          <Text style={[cm.sectionLabel, { color: colors.foreground }]}>How would you like to share?</Text>

          <Pressable
            style={[cm.option, { backgroundColor: colors.muted }]}
            onPress={() => setChoiceVisible(false)}
          >
            <View style={[cm.iconWrap, { backgroundColor: "#ccfbf1" }]}>
              <Feather name="plus" size={20} color="#0f766e" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[cm.optTitle, { color: colors.foreground }]}>List an item</Text>
              <Text style={[cm.optSub, { color: colors.mutedForeground }]}>
                Add item details or use ShareScan
              </Text>
            </View>
            <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
          </Pressable>

          <Pressable
            style={[cm.option, { backgroundColor: colors.muted }]}
            onPress={() => {
              setChoiceVisible(false);
              setImportVisible(true);
            }}
          >
            <View style={[cm.iconWrap, { backgroundColor: "#ccfbf1" }]}>
              <Feather name="download" size={20} color="#0f766e" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[cm.optTitle, { color: colors.foreground }]}>Import a listing</Text>
              <Text style={[cm.optSub, { color: colors.mutedForeground }]}>
                Turn screenshots into a listing in seconds
              </Text>
            </View>
            <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
          </Pressable>

          <Pressable
            style={[cm.option, { backgroundColor: colors.muted }]}
            onPress={() => {
              setChoiceVisible(false);
              router.push("/(tabs)/wishlist" as never);
            }}
          >
            <View style={[cm.iconWrap, { backgroundColor: "#ccfbf1" }]}>
              <HeartPeopleIcon size={20} color="#0f766e" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[cm.optTitle, { color: colors.foreground }]}>See what people need</Text>
              <Text style={[cm.optSub, { color: colors.mutedForeground }]}>
                Fulfill a wishlist and earn ShareCoins
              </Text>
            </View>
            <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
          </Pressable>

          <Text style={[cm.sectionLabel, { color: colors.foreground, marginTop: 20 }]}>My ShareChest</Text>

          <Pressable
            style={[cm.option, { backgroundColor: colors.muted }]}
            onPress={() => router.push("/my-shared-items" as never)}
          >
            <View style={[cm.iconWrap, { backgroundColor: "#ccfbf1" }]}>
              <Image
                source={require("../../assets/icons/sharechest-chest.png")}
                style={{ width: 20, height: 20 }}
                resizeMode="contain"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[cm.optTitle, { color: colors.foreground }]}>Manage your shared items</Text>
              <Text style={[cm.optSub, { color: colors.mutedForeground }]}>
                View, edit, or check the status of your items.
              </Text>
            </View>
            <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
          </Pressable>
        </ScrollView>
      </View>
    );
  }

  if (importVisible) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <View
          style={[
            im.headerRow,
            { paddingTop: topPad + 12, borderBottomColor: colors.border, backgroundColor: colors.background },
          ]}
        >
          <View style={{ flex: 1 }} />
          <NotificationBell />
          <Pressable
            onPress={() => {
              setImportVisible(false);
              setImportPhotos([]);
              setChoiceVisible(true);
            }}
            hitSlop={8}
            style={{ marginLeft: 8 }}
          >
            <Feather name="x" size={22} color={colors.mutedForeground} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={im.scroll} showsVerticalScrollIndicator={false}>
          <View style={[im.titleRow]}>
            <View style={[im.sparkleWrap, { backgroundColor: "#ccfbf1" }]}>
              <Feather name="zap" size={14} color="#0f766e" />
            </View>
            <Text
              style={[im.title, { color: colors.foreground }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.5}
              ellipsizeMode="clip"
            >
              Import a Listing
            </Text>
          </View>

          <Text style={[im.subtitle, { color: colors.mutedForeground }]}>
            Upload screenshots of your listing from any marketplace to generate a new listing. Screenshots of the full listing page work best.
          </Text>

          <Pressable
            style={[im.dropzone, { borderColor: colors.primary, backgroundColor: colors.muted }]}
            onPress={pickImportScreenshots}
          >
            {importPhotos.length > 0 ? (
              <View style={im.thumbRow}>
                {importPhotos.map((asset, idx) => (
                  <View key={asset.assetId || asset.uri} style={im.thumbWrap}>
                    <Image source={{ uri: asset.uri }} style={im.thumb} />
                    <Pressable
                      style={[im.thumbRemove, { backgroundColor: colors.card }]}
                      onPress={() => setImportPhotos((prev) => prev.filter((_, i) => i !== idx))}
                      hitSlop={6}
                    >
                      <Feather name="x" size={12} color={colors.foreground} />
                    </Pressable>
                  </View>
                ))}
                {importPhotos.length < 5 && (
                  <View style={[im.thumbAdd, { borderColor: colors.border }]}>
                    <Feather name="plus" size={20} color={colors.mutedForeground} />
                  </View>
                )}
              </View>
            ) : (
              <>
                <View style={[im.uploadCircle, { borderColor: colors.primary }]}>
                  <Feather name="upload" size={20} color={colors.primary} />
                </View>
                <Text style={[im.dropTitle, { color: colors.foreground }]}>Drop screenshots here</Text>
                <Text style={[im.dropSub, { color: colors.mutedForeground }]}>or tap to browse your files</Text>
                <Text style={[im.dropHint, { color: colors.mutedForeground }]}>
                  Up to 5 screenshots · JPG, PNG, WEBP
                </Text>
              </>
            )}
          </Pressable>

          <Pressable
            style={[
              im.scanBtn,
              {
                backgroundColor: colors.primary,
                opacity: importPhotos.length === 0 || analyzeMutation.isPending ? 0.5 : 1,
              },
            ]}
            disabled={importPhotos.length === 0 || analyzeMutation.isPending}
            onPress={() => analyzeMutation.mutate(importPhotos)}
          >
            {analyzeMutation.isPending ? (
              <ActivityIndicator color={colors.primaryForeground} />
            ) : (
              <>
                <Feather name="zap" size={16} color={colors.primaryForeground} />
                <Text style={[im.scanBtnText, { color: colors.primaryForeground }]}>Scan listing</Text>
              </>
            )}
          </Pressable>
        </ScrollView>
      </View>
    );
  }

  if (!user) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <View style={[styles.header, { paddingTop: topPad + 12, backgroundColor: colors.primary, borderBottomColor: "transparent" }]}>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Text style={[styles.title, { color: colors.foreground, flex: 1 }]}>Share an Item</Text>
            <NotificationBell />
          </View>
        </View>
        <View style={styles.centered}>
          <Feather name="upload" size={48} color={colors.mutedForeground} />
          <Text style={[styles.emptyTitle, { color: colors.foreground }]}>Sign in to share</Text>
          <Pressable
            style={[styles.signInBtn, { backgroundColor: colors.primary }]}
            onPress={() => router.push("/login")}
          >
            <Text style={[styles.signInBtnText, { color: colors.primaryForeground }]}>Sign In</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <PhotoEditorModal
        photo={editingPhotoIndex !== null && photos[editingPhotoIndex] ? photos[editingPhotoIndex] : null}
        onCancel={() => setEditingPhotoIndex(null)}
        onSave={(edited) => {
          const at = editingPhotoIndex;
          setEditingPhotoIndex(null);
          if (at === null) return;
          setPhotos((prev) => prev.map((p, i) => (i === at ? { ...p, ...edited, fileName: undefined, mimeType: "image/jpeg" } : p)));
        }}
      />
      <View
        style={[
          styles.header,
          { paddingTop: topPad + 12, backgroundColor: colors.primary, borderBottomColor: "transparent" },
        ]}
      >
        <View style={styles.headerTitleRow}>
          <Text style={[styles.title, { color: colors.foreground, flex: 1 }]}>Share an Item</Text>
          <NotificationBell />
        </View>
      </View>

      {analyzeMutation.isPending ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={[styles.emptyTitle, { color: colors.foreground }]}>Reading your screenshot…</Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + (isWeb ? 34 : 0) + 100 }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          scrollEnabled={!photoDragging}
        >
          {/* Photos card */}
          <View style={[wf.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[wf.heading, { color: colors.foreground }]}>Photos</Text>
            <Text style={[wf.helper, { color: colors.mutedForeground, marginTop: -11 }]}>
              Minimum 1 photo required
            </Text>
            {photos.length === 0 ? (
              <Pressable
                style={[styles.photoBox, { borderColor: colors.border, backgroundColor: colors.muted }]}
                onPress={pickPhoto}
              >
                <View style={styles.photoPlaceholder}>
                  <Feather name="upload" size={28} color={colors.mutedForeground} />
                  <Text style={[styles.photoText, { color: colors.mutedForeground }]}>Tap to upload photos</Text>
                </View>
              </Pressable>
            ) : (
              <View style={{ gap: 12 }}>
                <View style={wf.rowCenter}>
                  <Feather name="check" size={16} color="#16a34a" />
                  <Text style={{ color: "#16a34a", fontSize: 13, fontFamily: "Inter_500Medium" }}>
                    {photos.length} photo{photos.length > 1 ? "s" : ""} added
                  </Text>
                </View>
                <ReorderablePhotoGrid
                  photos={photos.map((p) => ({ key: p.assetId ?? p.uri, uri: p.uri }))}
                  onEdit={setEditingPhotoIndex}
                  onRemove={(idx) => setPhotos((prev) => prev.filter((_, i) => i !== idx))}
                  onReorder={(from, to) => setPhotos((prev) => moveItem(prev, from, to))}
                  onDragActive={setPhotoDragging}
                  trailing={
                    photos.length < 5 ? (
                      <Pressable style={[wf.thumbAdd, { borderColor: colors.border }]} onPress={pickPhoto}>
                        <Feather name="plus" size={20} color={colors.mutedForeground} />
                      </Pressable>
                    ) : null
                  }
                />
              </View>
            )}
                {!isFromImport ? (
                  <View style={[wf.scanRow, { marginTop: 12 }, photos.length === 0 && { opacity: 0.5 }]}>
                    <View style={[wf.rowCenter, { flex: 1 }]}>
                      <Sparkles size={16} color="#F97316" />
                      <View style={{ flex: 1 }}>
                        <Text style={wf.scanTitle}>ShareScan</Text>
                        <Text style={[wf.scanSub, { color: colors.mutedForeground }]}>Generate your listing with AI</Text>
                      </View>
                    </View>
                    {isAiGenerating ? (
                      <ActivityIndicator color="#14b8a6" />
                    ) : (
                      <Switch
                        disabled={photos.length === 0}
                        value={aiScanEnabled}
                        onValueChange={(checked) => {
                          setAiScanEnabled(checked);
                          if (checked) handleAiAutofill();
                          else clearAiFields();
                        }}
                        trackColor={{ true: WEB_GREEN }}
                      />
                    )}
                  </View>
                ) : null}
            {showErrors && errors.photos ? <Text style={wf.error}>{errors.photos}</Text> : null}
          </View>

          {/* Details card */}
          <View style={[wf.card, { backgroundColor: colors.card, borderColor: colors.border, gap: 20 }]}>
            {/* What are you sharing? */}
            <View style={{ gap: 12 }}>
              <Text style={[wf.heading, { color: colors.foreground }]}>What are you sharing?</Text>
              <TextInput
                style={[styles.input, { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.card }]}
                placeholder="e.g., Baby Stroller, Power Drill..."
                placeholderTextColor={colors.mutedForeground}
                value={name}
                onChangeText={setName}
                onBlur={() => { commitText(); detectItemCategory(name); }}
              />
              {showErrors && errors.name ? <Text style={wf.error}>{errors.name}</Text> : null}
              <Pressable
                style={[wf.select, { borderColor: colors.border, backgroundColor: colors.card }]}
                onPress={() => setItemTypeVisible(true)}
              >
                <Text style={{ flex: 1, fontSize: 15, fontFamily: "Inter_400Regular", color: itemType ? colors.foreground : colors.mutedForeground }}>
                  {itemType || "Item type"}
                </Text>
                <Feather name="chevron-down" size={18} color={colors.mutedForeground} />
              </Pressable>
              {showErrors && errors.itemType ? <Text style={wf.error}>{errors.itemType}</Text> : null}
            </View>

            {/* Features and Details */}
            <View style={[wf.section, { borderTopColor: colors.border }]}>
              <Text style={[wf.heading, { color: colors.foreground }]}>Features and Details</Text>
              <TextInput
                style={[
                  styles.input,
                  styles.textArea,
                  { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.card },
                ]}
                value={description}
                onChangeText={setDescription}
                onBlur={commitText}
                multiline
                numberOfLines={4}
              />
              {showErrors && errors.description ? <Text style={wf.error}>{errors.description}</Text> : null}
            </View>

            {/* Original Price */}
            <View style={[wf.section, { borderTopColor: colors.border }]}>
              <Text style={[wf.heading, { color: colors.foreground }]}>Original Price</Text>
              <View style={wf.grid4}>
                {ORIGINAL_VALUES.map((v) => {
                  const active = originalValue === v;
                  return (
                    <Pressable
                      key={v}
                      style={[wf.gridBtn, active ? wf.gridBtnActive : { backgroundColor: colors.card, borderColor: colors.border }]}
                      onPress={() => setOriginalValue(v)}
                    >
                      <Text style={[wf.gridBtnText, { color: active ? "#000" : colors.foreground }]}>{v}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {showErrors && errors.originalValue ? <Text style={wf.error}>{errors.originalValue}</Text> : null}
            </View>

            {/* Condition */}
            <View style={[wf.section, { borderTopColor: colors.border }]}>
              <Text style={[wf.heading, { color: colors.foreground }]}>Condition</Text>
              <View style={wf.grid4}>
                {CONDITIONS.map((c) => {
                  const active = condition === c;
                  return (
                    <Pressable
                      key={c}
                      style={[wf.gridBtn, active ? wf.gridBtnActive : { backgroundColor: colors.card, borderColor: colors.border }]}
                      onPress={() => setCondition(c)}
                    >
                      <Text style={[wf.gridBtnText, { color: active ? "#000" : colors.foreground }]}>{c}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {showErrors && errors.condition ? <Text style={wf.error}>{errors.condition}</Text> : null}
            </View>

            {/* ShareCoin tier preview */}
            {tier ? (
              <View style={[wf.section, { borderTopColor: colors.border }]}>
                {tierCoins !== null ? <ShareCoinValueCard tier={tier} value={tierCoins} /> : null}
              </View>
            ) : null}

            {/* Location */}
            <View style={wf.locationRow}>
              <Text style={[wf.heading, { color: colors.foreground }]}>Location</Text>
              <Pressable
                style={[wf.pill, { borderColor: colors.border }]}
                onPress={() => setLocationVisible(true)}
              >
                <Feather name="map-pin" size={14} color={colors.foreground} />
                <Text style={{ fontSize: 13, color: colors.foreground, fontFamily: "Inter_500Medium" }} numberOfLines={1}>
                  {locality || postalCode || "Set location"}
                </Text>
              </Pressable>
            </View>
            {showErrors && errors.location ? <Text style={wf.error}>{errors.location}</Text> : null}

            {/* Neighbours can */}
            <View style={[wf.section, { borderTopColor: colors.border }]}>
              <View>
                <Text style={[wf.heading, { color: colors.foreground }]}>Neighbours can</Text>
                <Text style={[wf.helper, { color: colors.mutedForeground, marginTop: 2 }]}>Select one or more options</Text>
              </View>
              <View style={wf.grid2}>
                {SHARE_MODES.map((m) => {
                  const active = modes[m.key];
                  const isGiftBtn = m.key === "isGift";
                  const disabled = !isGiftBtn && modes.isGift;
                  return (
                    <Pressable
                      key={m.key}
                      disabled={disabled}
                      style={[
                        wf.modeBtn,
                        active
                          ? isGiftBtn
                            ? { backgroundColor: "#ec4899", borderColor: "#ec4899" }
                            : wf.gridBtnActive
                          : { backgroundColor: colors.card, borderColor: colors.border },
                        disabled ? { opacity: 0.5 } : null,
                      ]}
                      onPress={() => toggleMode(m.key)}
                    >
                      <Feather name={m.icon} size={16} color={active ? (isGiftBtn ? "#fff" : "#000") : colors.foreground} />
                      <Text style={[wf.modeText, { color: active ? (isGiftBtn ? "#fff" : "#000") : colors.foreground }]}>{m.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {showErrors && errors.modes ? <Text style={wf.error}>{errors.modes}</Text> : null}

              {(modes.isLendable || modes.isRentable || modes.isSwappable) && tier ? (
                <View style={{ gap: 12, marginTop: 4 }}>
                  {/* Borrow card */}
                  {overBorrowRentCap && (modes.isLendable || modes.isRentable) ? (
                    <Text testID="over-cap-message" style={wf.error}>{overCapMessage(valuation?.borrowRentCap)}</Text>
                  ) : null}

                  {modes.isLendable && !overBorrowRentCap ? (
                    <View style={[wf.infoCard, { backgroundColor: "#f0fdfa", borderColor: "#ccfbf1" }]}>
                      <View style={[wf.rowCenter, { flexWrap: "wrap" }]}>
                        <ShareCoinIcon size={14} />
                        <Text style={{ fontSize: 14, color: "#0f766e", fontFamily: "Inter_700Bold" }}>Borrow Rate:</Text>
                        <Text style={wf.infoValue}>
                          {tierCoins ?? "—"}
                          <Text style={{ fontFamily: "Inter_400Regular", color: "#000" }}> ShareCoins<Text style={{ fontFamily: "Inter_300Light", fontSize: 12 }}>/week</Text></Text>
                        </Text>
                      </View>
                      <View style={[wf.infoDivider, { borderTopColor: "#ccfbf1", paddingLeft: 20 }]}>
                        <Text style={wf.infoLabel}>
                          Trust Deposit:{" "}
                          <Text style={wf.infoValueSm}>{valuation ? formatMoney(Math.round(valuation.borrowDepositBase)) : "—"}</Text>
                        </Text>
                        <Text style={wf.infoNote} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>Amount varies based on borrower's trust score.</Text>
                      </View>
                      {maxChargeBlock("#ccfbf1", 20, "borrower")}
                    </View>
                  ) : null}

                  {/* Rental card */}
                  {modes.isRentable && !overBorrowRentCap ? (
                    <View style={[wf.infoCard, { backgroundColor: "#ecfdf5", borderColor: "#d1fae5" }]}>
                      <View style={[wf.rowCenter, { flexWrap: "wrap" }]}>
                        <Feather name="dollar-sign" size={16} color="#059669" />
                        <Text style={{ fontSize: 14, color: "#047857", fontFamily: "Inter_700Bold" }}>Rental Rate:</Text>
                        <Text style={{ color: "#6b7280" }}>$</Text>
                        <TextInput
                          style={[wf.smallInput, { width: 64 }]}
                          onLayout={(e) => setRateInputX(e.nativeEvent.layout.x)}
                          keyboardType="number-pad"
                          value={rateInput !== null ? rateInput : rentalRate !== null ? String(rentalRate) : ""}
                          placeholder="—"
                          onFocus={() => setRateInput(rentalRate !== null ? String(rentalRate) : "")}
                          onChangeText={setRateInput}
                          onBlur={() => {
                            const val = parseInt(rateInput ?? "", 10);
                            if (isNaN(val) || val < 1) setRateInput(null);
                          }}
                        />
                        <Text style={{ fontSize: 12, color: "#6b7280" }}>/week</Text>
                      </View>
                      <View style={[wf.suggestRow, { marginLeft: rateInputX }]}>
                        <Sparkles size={12} color="#F97316" style={{ flexShrink: 0 }} />
                        <Text style={wf.suggestAi}>
                          Suggested: {rentalDefaultRate !== null ? `${formatMoney(rentalDefaultRate)}/wk` : "—"}
                        </Text>
                      </View>
                      <View style={[wf.infoDivider, { borderTopColor: "#d1fae5" }]}>
                        <View style={wf.rowCenter}>
                          <Text style={wf.infoLabel}>Security Deposit:</Text>
                          <Text style={{ color: "#6b7280" }}>$</Text>
                          <TextInput
                            style={[wf.smallInput, { width: 80 }]}
                            onLayout={(e) => setDepositInputX(e.nativeEvent.layout.x)}
                            keyboardType="number-pad"
                            value={depositInput !== null ? depositInput : rentalDeposit !== null ? String(rentalDeposit) : ""}
                            placeholder="—"
                            onFocus={() => setDepositInput(rentalDeposit !== null ? String(rentalDeposit) : "")}
                            onChangeText={(text) => {
                              // Never more than the item is worth.
                              const val = parseInt(text, 10);
                              const over = !!valuation && !isNaN(val) && val > valuation.replacementValue;
                              setDepositOverMax(over);
                              setDepositInput(over && valuation ? String(Math.round(valuation.replacementValue)) : text);
                            }}
                            onBlur={() => {
                              const val = parseInt(depositInput ?? "", 10);
                              if (isNaN(val) || val < 0) setDepositInput(null);
                            }}
                          />
                        </View>
                        <View style={[wf.suggestRow, { marginLeft: depositInputX }]}>
                          <Sparkles size={12} color="#F97316" style={{ flexShrink: 0 }} />
                          <Text style={wf.suggestAi}>
                            Suggested: {rentalDefaultDeposit !== null ? formatMoney(rentalDefaultDeposit) : "—"}
                          </Text>
                        </View>
                        {depositOverMax ? <Text testID="deposit-over-max" style={wf.error}>Cannot exceed the maximum charge if not returned.</Text> : null}
                      </View>
                      {maxChargeBlock("#d1fae5", 0, "renter")}
                      <View style={[wf.infoDivider, { borderTopColor: "#d1fae5", gap: 4 }]}>
                        <View style={wf.feeRow}>
                          <Text style={wf.feeLabel}>Platform fee</Text>
                          <Text style={[wf.feeValue, { color: "#059669" }]}>0% for 2026</Text>
                        </View>
                        <View style={wf.feeRow}>
                          <Text style={wf.feeLabel}>Multi-week rentals (14–27 days)</Text>
                          <Text style={[wf.feeValue, { color: "#0d9488" }]}>10% off</Text>
                        </View>
                        <View style={wf.feeRow}>
                          <Text style={wf.feeLabel}>Monthly rentals (28+ days)</Text>
                          <Text style={[wf.feeValue, { color: "#0d9488" }]}>20% off</Text>
                        </View>
                      </View>
                    </View>
                  ) : null}

                  {/* Swap card */}
                  {modes.isSwappable ? (
                    <View style={[wf.infoCard, { backgroundColor: "#e6fbf5", borderColor: "rgba(13,206,161,0.2)" }]}>
                      <View style={[wf.rowCenter, { flexWrap: "wrap" }]}>
                        <Feather name="repeat" size={16} color={WEB_GREEN} />
                        <Text style={{ fontSize: 14, color: "#0BB88C", fontFamily: "Inter_700Bold" }}>Swap Value:</Text>
                      <Pressable style={wf.swapBadge} onPress={() => setShowSwapTooltip((v) => !v)} accessibilityRole="button" accessibilityLabel="Swap value. Tap for details.">
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                          <Text style={{ fontSize: 12, color: "#0f766e", fontFamily: "Inter_500Medium" }}>{TIER_SUBTITLES[tier]}:</Text>
                          <ShareCoinIcon size={12} />
                          <Text style={{ fontSize: 12, color: "#0f766e", fontFamily: "Inter_500Medium" }}>{tierCoins ?? "—"}</Text>
                          <Feather name="info" size={11} color="#0f766e" />
                        </View>
                      </Pressable>
                      </View>
                      {showSwapTooltip ? (
                        <Text style={[wf.suggest, { color: "#6b7280", alignSelf: "flex-start" }]}>
                          ShareCoins cover the difference in value.
                        </Text>
                      ) : null}
                      <View style={[wf.infoDivider, { borderTopColor: "rgba(13,206,161,0.2)", gap: 8 }]}>
                        <Text style={{ fontSize: 12, color: "#0BB88C", fontFamily: "Inter_400Regular" }}>
                          What would you like to trade for?
                        </Text>
                        <TextInput
                          style={[wf.smallInput, { width: "100%", paddingVertical: 8 }]}
                          placeholder="e.g. baby monitor, stroller, or similar"
                          placeholderTextColor="#9ca3af"
                          value={swapDesiredItem}
                          onChangeText={setSwapDesiredItem}
                        />
                        {swapDesiredItem ? (
                          <View style={wf.rowCenter}>
                            <Feather name="bell" size={14} color="#6b7280" />
                            <Text style={{ flex: 1, fontSize: 12, color: "#6b7280" }}>
                              You'll be notified when a matching item is listed
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>

            {/* Availability Period — not for gifts */}
            {!modes.isGift ? (
              <View style={[wf.section, { borderTopColor: colors.border }]}>
                <Text style={[wf.heading, { color: colors.foreground }]}>Availability Period</Text>
                <View style={wf.availRow}>
                  {([{ key: "indefinitely", label: "Indefinitely" }, ...AVAILABILITY_OPTIONS] as { key: AvailabilityOption; label: string }[]).map((o) => {
                    const active = availability === o.key;
                    return (
                      <Pressable
                        key={o.key}
                        style={[wf.availBtn, active ? { backgroundColor: colors.primary, borderColor: colors.primary } : { borderColor: colors.border }]}
                        onPress={() => chooseAvailability(o.key)}
                      >
                        <Text style={{ fontSize: 13, fontFamily: "Inter_500Medium", color: active ? colors.primaryForeground : colors.foreground }}>
                          {o.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Pressable
                  style={[wf.customBtn, availability === "custom" ? { backgroundColor: colors.primary } : null]}
                  onPress={() => setAvailability("custom")}
                >
                  <Text style={{ fontSize: 12, fontFamily: "Inter_500Medium", color: availability === "custom" ? colors.primaryForeground : colors.mutedForeground }}>
                    Custom dates
                  </Text>
                </Pressable>
                {availability === "custom" ? (
                  <View style={[wf.customBox, { borderColor: colors.border, backgroundColor: colors.muted }]}>
                    <View style={{ flex: 1, gap: 6 }}>
                      <Text style={[styles.label, { color: colors.foreground }]}>Available From</Text>
                      <TextInput
                        style={[styles.input, { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.card }]}
                        placeholder="YYYY-MM-DD"
                        placeholderTextColor={colors.mutedForeground}
                        value={availableFrom}
                        onChangeText={setAvailableFrom}
                        autoCapitalize="none"
                        keyboardType="numbers-and-punctuation"
                      />
                    </View>
                    <View style={{ flex: 1, gap: 6 }}>
                      <Text style={[styles.label, { color: colors.foreground }]}>Available Until</Text>
                      <TextInput
                        style={[styles.input, { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.card }]}
                        placeholder="YYYY-MM-DD"
                        placeholderTextColor={colors.mutedForeground}
                        value={availableTo}
                        onChangeText={setAvailableTo}
                        autoCapitalize="none"
                        keyboardType="numbers-and-punctuation"
                      />
                    </View>
                  </View>
                ) : null}
                {showErrors && errors.dates ? <Text style={wf.error}>{errors.dates}</Text> : null}
              </View>
            ) : null}
          </View>

          <Pressable
            style={[styles.submitBtn, { backgroundColor: colors.primary, opacity: createItemMutation.isPending ? 0.7 : 1 }]}
            onPress={() => {
              if (isLocked(user, "canList")) {
                Alert.alert("Verify your email first", "Please verify your email address to list items.", [
                  { text: "Not now", style: "cancel" },
                  { text: "Verify email", onPress: () => router.push("/verify-email-prompt" as never) },
                ]);
                return;
              }
              setShowErrors(true);
              createItemMutation.mutate();
            }}
            disabled={createItemMutation.isPending || (wantsBorrowRent && isLoadingValuation)}
          >
            {createItemMutation.isPending ? (
              <ActivityIndicator color={colors.primaryForeground} />
            ) : wantsBorrowRent && isLoadingValuation ? (
              <Text testID="publish-waiting" style={[styles.submitBtnText, { color: colors.primaryForeground }]}>Estimating replacement value…</Text>
            ) : (
              <Text style={[styles.submitBtnText, { color: colors.primaryForeground }]}>List Item</Text>
            )}
          </Pressable>
        </ScrollView>
      )}

      {/* Item type picker (the web form's Select) */}
      <Modal visible={itemTypeVisible} transparent animationType="fade" onRequestClose={() => setItemTypeVisible(false)}>
        <Pressable style={wf.overlay} onPress={() => setItemTypeVisible(false)}>
          <View style={[wf.sheet, { backgroundColor: colors.card }]}>
            {ITEM_TYPES.map((type) => (
              <Pressable
                key={type}
                style={wf.sheetRow}
                onPress={() => {
                  setItemType(type);
                  setItemTypeVisible(false);
                }}
              >
                <Text style={{ flex: 1, fontSize: 15, color: colors.foreground, fontFamily: itemType === type ? "Inter_600SemiBold" : "Inter_400Regular" }}>
                  {type}
                </Text>
                {itemType === type ? <Feather name="check" size={16} color={colors.primary} /> : null}
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>

      {/* Change location */}
      <Modal visible={locationVisible} transparent animationType="fade" onRequestClose={() => setLocationVisible(false)}>
        <Pressable style={wf.overlay} onPress={() => setLocationVisible(false)}>
          <Pressable style={[wf.sheet, { backgroundColor: colors.card, gap: 14, padding: 18 }]} onPress={() => {}}>
            <Text style={[wf.heading, { color: colors.foreground }]}>Change location</Text>
            <Text style={[wf.helper, { color: colors.mutedForeground }]}>Search by city, neighbourhood or ZIP code.</Text>
            <TextInput
              style={[styles.input, { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.card }]}
              value={postalCode}
              onChangeText={(text) => {
                setPostalCode(text);
                setCoords(null);
                setLocality("");
              }}
              placeholder="Enter location"
              placeholderTextColor={colors.mutedForeground}
              autoCapitalize="characters"
            />
            <Pressable
              style={[wf.outlineBtn, { borderColor: colors.border }]}
              onPress={fillCurrentLocation}
              disabled={isLoadingLocation}
            >
              <Feather name="map-pin" size={16} color={colors.foreground} />
              <Text style={{ fontSize: 14, fontFamily: "Inter_500Medium", color: colors.foreground }}>
                {isLoadingLocation ? "Getting Location..." : "Use Current Location"}
              </Text>
            </Pressable>
            <Pressable style={[styles.submitBtn, { backgroundColor: colors.primary, marginTop: 0 }]} onPress={() => setLocationVisible(false)}>
              <Text style={[styles.submitBtnText, { color: colors.primaryForeground }]}>Apply</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Wishlist match modal */}
      <MatchModal
        visible={matchModalVisible}
        match={matchedWishlist}
        listedItem={listedItem}
        colors={colors}
        onDone={() => {
          setMatchModalVisible(false);
          setMatchedWishlist(null);
          router.push("/(tabs)");
        }}
      />
    </View>
  );
}

const im = StyleSheet.create({
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  scroll: {
    padding: 20,
    gap: 14,
    paddingBottom: 60,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sparkleWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    flex: 1,
  },
  subtitle: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    lineHeight: 18,
  },
  dropzone: {
    borderWidth: 2,
    borderStyle: "dashed",
    borderRadius: 16,
    minHeight: 130,
    alignItems: "center",
    justifyContent: "center",
    padding: 14,
    gap: 2,
  },
  uploadCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  dropTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
  },
  dropSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    marginTop: 2,
  },
  dropHint: {
    fontSize: 10,
    fontFamily: "Inter_400Regular",
    marginTop: 10,
  },
  thumbRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    justifyContent: "center",
  },
  thumbWrap: {
    width: 64,
    height: 64,
    borderRadius: 10,
    overflow: "visible",
  },
  thumb: {
    width: "100%",
    height: "100%",
    borderRadius: 10,
  },
  thumbRemove: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  thumbAdd: {
    width: 64,
    height: 64,
    borderRadius: 10,
    borderWidth: 1.5,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
  },
  scanBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    paddingVertical: 15,
  },
  scanBtnText: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
  },
});

const cm =StyleSheet.create({
  fullHeaderRow: {
    paddingHorizontal: 16,
    paddingBottom: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  fullScroll: {
    padding: 16,
    gap: 12,
  },
  heading: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    letterSpacing: -0.5,
  },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 14,
    borderRadius: 14,
  },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  optTitle: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
  },
  optSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    marginTop: 2,
  },
  sectionLabel: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    letterSpacing: -0.3,
    marginBottom: 8,
  },
});

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  title: {
    fontSize: 24,
    fontFamily: "Inter_700Bold",
    letterSpacing: -0.5,
  },
  subtitle: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
  },
  scroll: {
    padding: 16,
    gap: 18,
  },
  photoBox: {
    height: 96,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    overflow: "hidden",
  },
  photoPreview: {
    width: "100%",
    height: "100%",
  },
  photoPlaceholder: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  photoText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
  },
  photoThumbRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
  },
  photoThumbWrap: {
    width: 72,
    height: 72,
    borderRadius: 10,
    overflow: "visible",
  },
  photoThumb: {
    width: 72,
    height: 72,
    borderRadius: 10,
  },
  photoThumbRemove: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  photoThumbAdd: {
    width: 72,
    height: 72,
    borderRadius: 10,
    borderWidth: 1.5,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
  },
  field: {
    gap: 8,
  },
  label: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
  },
  textArea: {
    minHeight: 90,
    textAlignVertical: "top",
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
  },
  modeRow: {
    flexDirection: "row",
    gap: 10,
  },
  modeCard: {
    flex: 1,
    alignItems: "center",
    gap: 6,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  modeText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
  },
  submitBtn: {
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: "center",
    marginTop: 4,
  },
  submitBtnText: {
    color: "#fff",
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    padding: 32,
  },
  emptyTitle: {
    fontSize: 18,
    fontFamily: "Inter_600SemiBold",
  },
  signInBtn: {
    paddingHorizontal: 32,
    paddingVertical: 14,
    borderRadius: 14,
  },
  signInBtnText: {
    color: "#fff",
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
});

// Web-parity listing form
const wf = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 12 },
  heading: { fontSize: 16, fontFamily: "Inter_600SemiBold" },
  helper: { fontSize: 12, fontFamily: "Inter_400Regular" },
  error: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#dc2626" },
  rowCenter: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  section: { gap: 12, borderTopWidth: 1, paddingTop: 16 },
  thumbRow: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  thumbWrap: { width: 64, height: 64 },
  thumb: { width: 64, height: 64, borderRadius: 8, borderWidth: 1, borderColor: "#e5e7eb" },
  thumbAdd: { width: 64, height: 64, borderRadius: 8, borderWidth: 2, borderStyle: "dashed", alignItems: "center", justifyContent: "center" },
  firstBadge: { position: "absolute", top: -4, left: -4, width: 16, height: 16, borderRadius: 8, backgroundColor: "#22c55e", alignItems: "center", justifyContent: "center" },
  scanRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, padding: 12, borderRadius: 10, backgroundColor: "#f0fdfa" },
  scanTitle: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: "#1f2937" },
  scanSub: { fontSize: 12, fontFamily: "Inter_400Regular" },
  select: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 13 },
  grid4: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  gridBtn: { flexGrow: 1, flexBasis: "22%", minHeight: 48, borderWidth: 1, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 4, alignItems: "center", justifyContent: "center" },
  gridBtnActive: { backgroundColor: "#0DCEA1", borderColor: "#0DCEA1" },
  gridBtnText: { fontSize: 11, fontFamily: "Inter_500Medium", textAlign: "center" },
  tierBox: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, gap: 2 },
  tierSub: { fontSize: 10, fontFamily: "Inter_500Medium", color: "#0d9488" },
  tierValue: { fontSize: 14, fontFamily: "Inter_700Bold" },
  locationRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  pill: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, maxWidth: "60%" },
  grid2: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  modeBtn: { flexGrow: 1, flexBasis: "45%", minHeight: 56, borderWidth: 1, borderRadius: 8, paddingVertical: 8, alignItems: "center", justifyContent: "center", gap: 4 },
  modeText: { fontSize: 13, fontFamily: "Inter_500Medium" },
  infoCard: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 6 },
  infoValue: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: "#1f2937" },
  infoValueSm: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#1f2937" },
  infoLabel: { fontSize: 12, fontFamily: "Inter_500Medium", color: "#374151" },
  infoNote: { fontSize: 10, fontFamily: "Inter_400Regular", color: "#9ca3af", marginTop: 2 },
  infoDivider: { borderTopWidth: 1, paddingTop: 8, marginTop: 4, gap: 2 },
  smallInput: { borderWidth: 1, borderColor: "#e5e7eb", borderRadius: 6, paddingHorizontal: 6, paddingVertical: 4, fontSize: 14, fontFamily: "Inter_600SemiBold", color: "#1f2937", backgroundColor: "#fff" },
  suggest: { fontSize: 10, fontFamily: "Inter_400Regular", color: "#047857" },
  suggestAi: { fontSize: 11, fontFamily: "Inter_400Regular", color: "#F59E0B" },
  suggestRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  feeRow: { flexDirection: "row", justifyContent: "space-between" },
  feeLabel: { fontSize: 12, color: "#4b5563", fontFamily: "Inter_400Regular" },
  feeValue: { fontSize: 12, fontFamily: "Inter_400Regular" },
  swapBadge: { alignSelf: "flex-start", backgroundColor: "#fff", borderWidth: 1, borderColor: "#0f766e", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  availRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  availBtn: { flexGrow: 1, borderWidth: 1, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10, alignItems: "center" },
  customBtn: { alignItems: "center", paddingVertical: 8, borderRadius: 8, marginTop: -8 },
  customBox: { flexDirection: "row", gap: 12, padding: 12, borderWidth: 1, borderRadius: 10 },
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center", padding: 24 },
  sheet: { width: "100%", maxWidth: 400, borderRadius: 16, overflow: "hidden" },
  sheetRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 18, paddingVertical: 14 },
  outlineBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderWidth: 1, borderRadius: 12, paddingVertical: 12 },
});

// Tier preview row
const tp = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1.5,
  },
  title: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
  },
  sub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    marginTop: 1,
  },
});

// Match modal
const mm = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    width: "100%",
    maxWidth: 400,
    backgroundColor: "#fff",
    borderRadius: 20,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 20,
    elevation: 12,
  },
  header: {
    backgroundColor: "#0f766e",
    paddingVertical: 28,
    paddingHorizontal: 24,
    alignItems: "center",
    gap: 6,
  },
  iconWrap: {
    marginBottom: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  niceText: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    color: "#fff",
    textAlign: "center",
  },
  matchedWith: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    color: "rgba(255,255,255,0.9)",
    textAlign: "center",
  },
  body: {
    padding: 20,
    gap: 14,
  },
  matchCard: {
    borderWidth: 2,
    borderRadius: 14,
    padding: 14,
  },
  matchItemName: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: "#111827",
    flex: 1,
  },
  matchDesc: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#6b7280",
    marginBottom: 4,
  },
  avatarRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#0f766e",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: {
    color: "#fff",
    fontSize: 14,
    fontFamily: "Inter_700Bold",
  },
  avatarName: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: "#374151",
  },
  dateText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: "#0f766e",
  },
  coinsText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: "#0f766e",
  },
  confirmText: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#6b7280",
    textAlign: "center",
    lineHeight: 20,
  },
  gotItBtn: {
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: "center",
    marginTop: 4,
  },
  gotItText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
    color: "#fff",
  },
});
