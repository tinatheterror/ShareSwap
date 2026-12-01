import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { HandHeart, ArrowLeftRight, Coins } from "lucide-react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import React, { useState, useRef, useEffect } from "react";
import {
  ActivityIndicator,
  Dimensions,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { useAuth } from "@/context/AuthContext";
import { apiGet, photoUrl } from "@/lib/api";
import { reportAnchor } from "@/lib/tourAnchors";
import { LocationStep } from "@/components/LocationStep";
import { approxDistanceLabel, nextWiderRadius } from "@/lib/location";
import { NotificationBell } from "@/components/NotificationBell";
import { EmailVerificationBanner } from "@/components/EmailVerificationBanner";
import { DeletionPendingBanner } from "@/components/DeletionPendingBanner";
import { VerificationNudge } from "@/components/VerificationNudge";

const rentalRateIcon = require("../../assets/icons/rental-rate.png");

const SCREEN_W = Dimensions.get("window").width;
const GRID_GAP = 10;
const GRID_PAD = 16;
const SUGGEST_CARD_W = SCREEN_W - GRID_PAD * 2;
const SUGGEST_IMG_H = Math.round(SUGGEST_CARD_W * 0.68);

// ─── Types ────────────────────────────────────────────────────────────────────

interface BrowseItem {
  id: number;
  name?: string;
  title?: string;
  photos?: string[] | null;
  imageUrl?: string | null;
  shareType?: string;
  condition?: string | null;
  shareCoinsReward?: number | null;
  shareCoinPrice?: number | null;
  pricePerDay?: number | null;
  dollarsPrice?: string | number | null;
  city?: string | null;
  /** Kilometres between the member's postal area and the item's: approximate, so it is shown as "~3 km". */
  distance?: number;
  postalCode?: string | null;
  isGift?: boolean;
  isLendable?: boolean;
  isRentable?: boolean;
  isSwappable?: boolean;
  owner?: {
    id: number;
    username: string;
    displayName?: string | null;
    isVerified: boolean;
  };
  recommendationReasons?: string[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function iname(item: BrowseItem) {
  return item.name || item.title || "Item";
}
function iphoto(item: BrowseItem): string | undefined {
  const raw = (item.photos && item.photos.length > 0)
    ? item.photos[0]
    : item.imageUrl ?? null;
  return photoUrl(raw);
}
function coins(item: BrowseItem) {
  return Math.round(Number(item.shareCoinPrice || item.shareCoinsReward || 0));
}

const ITEM_CATEGORIES = [
  "Baby & Kids",
  "Clothing & Accessories",
  "Electronics",
  "Hobbies & Collectibles",
  "Home & Kitchen",
  "Tools & Equipment",
] as const;

function inferCategory(itemName: string): string {
  const name = itemName.toLowerCase();
  if (
    /baby|bassinet|stroller|crib|diaper|toddler|kid|child|toy|pacifier|bottle|carrier|pram|playpen|highchair|bouncer|nursery|onesie|sleepsuit|nappy/i.test(
      name,
    )
  ) {
    return "Baby & Kids";
  }
  if (
    /clothing|dress|shirt|pants|jacket|coat|shoes|boots|hat|scarf|bag|purse|accessory|jewelry|watch|crewneck|sweater|hoodie|tee|jeans|denim|leggings|bikini|swimsuit|skirt|blouse|cardigan|vest|beanie|sneaker|sandal|bra|top|bottom|romper|jumpsuit|suit|blazer|tie|socks|gloves|mittens|belt|sunglasses|glasses|cap|toque|parka|fleece|polo|shorts|tracksuit|activewear|sportswear|yoga|gym|alo|lululemon|nike|adidas/i.test(
      name,
    )
  ) {
    return "Clothing & Accessories";
  }
  if (
    /phone|tablet|laptop|computer|camera|tv|television|speaker|headphone|charger|electronic|gaming|console|monitor|keyboard|mouse|printer|projector|drone|smartwatch|earbuds|airpods|gopro|playstation|xbox|nintendo|ipad|iphone|android|router|modem/i.test(
      name,
    )
  ) {
    return "Electronics";
  }
  if (
    /camping|tent|bike|bicycle|golf|sports|game|book|guitar|instrument|hobby|collect|fishing|kayak|ski|snowboard|surfboard|skateboard|scooter|rollerblade|yoga mat|dumbbell|weight|exercise|fitness|treadmill|elliptical|rowing|badminton|tennis|racket|hockey|football|soccer|baseball|basketball|volleyball|frisbee|puzzle|board game|lego|craft|sewing|knitting/i.test(
      name,
    )
  ) {
    return "Hobbies & Collectibles";
  }
  if (
    /kitchen|blender|mixer|pot|pan|plate|utensil|furniture|chair|table|lamp|decor|vacuum|appliance|oven|microwave|fridge|toaster|coffee|couch|sofa|mattress|bed|shelf|bookcase|wardrobe|dresser|curtain|rug|pillow|duvet|towel|fan|heater|air purifier|humidifier|dehumidifier|instant pot|air fryer|waffle|rice cooker|slow cooker|juicer|kettle|dishware|cutlery/i.test(
      name,
    )
  ) {
    return "Home & Kitchen";
  }
  if (
    /drill|saw|hammer|tool|wrench|screwdriver|mower|lawn|garden|ladder|equipment|pressure washer|generator|chainsaw|sander|grinder|level|measuring|tape measure|shovel|rake|hoe|wheelbarrow|hose|sprinkler|hedge trimmer|leaf blower|snow blower/i.test(
      name,
    )
  ) {
    return "Tools & Equipment";
  }
  return "Home & Kitchen";
}

// ─── Action buttons ────────────────────────────────────────────────────────

type IconFamily = "feather" | "mci" | "lucide-hand-heart" | "lucide-arrow-lr";
interface ActionBtn { label: string; icon: string; family: IconFamily; bg: string }

function makeBtn(label: string, icon: string, family: IconFamily, bg: string): ActionBtn {
  return { label, icon, family, bg };
}

function getActionBtns(item: BrowseItem, primary: string): ActionBtn[] {
  const btns: ActionBtn[] = [];
  if (item.isGift)     btns.push(makeBtn("Claim Gift", "gift",            "feather",           "#ec4899"));
  if (item.isLendable) btns.push(makeBtn("Borrow It",  "",                "lucide-hand-heart", primary));
  if (item.isRentable) btns.push(makeBtn("Rent It",    "dollar-sign",     "feather",           primary));
  if (item.isSwappable)btns.push(makeBtn("Swap It",    "",                "lucide-arrow-lr",   primary));
  if (btns.length > 0) return btns;
  const st = (item.shareType || "borrow").toLowerCase();
  if (st === "gift")  return [makeBtn("Claim Gift", "gift",            "feather",           "#ec4899")];
  if (st === "rent")  return [makeBtn("Rent It",    "dollar-sign",     "feather",           primary)];
  if (st === "swap")  return [makeBtn("Swap It",    "",                "lucide-arrow-lr",   primary)];
  return                     [makeBtn("Borrow It",  "",                "lucide-hand-heart", primary)];
}

function ActionButtons({ item, colors, router }: { item: BrowseItem; colors: any; router: any }) {
  const btns = getActionBtns(item, colors.primary);
  return (
    <View style={ab.row}>
      {btns.map((btn) => (
        <Pressable
          key={btn.label}
          style={[ab.btn, { backgroundColor: btn.bg }]}
          onPress={() => router.push(`/item/${item.id}` as never)}
        >
          {btn.family === "lucide-hand-heart"
            ? <HandHeart size={13} color="#fff" strokeWidth={2} />
            : btn.family === "lucide-arrow-lr"
            ? <ArrowLeftRight size={13} color="#fff" strokeWidth={2} />
            : btn.family === "mci"
            ? <MaterialCommunityIcons name={btn.icon as any} size={13} color="#fff" />
            : <Feather name={btn.icon as any} size={12} color="#fff" />}
          <Text style={ab.label}>{btn.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}
const ab = StyleSheet.create({
  row: { flexDirection: "row", gap: 5, marginTop: 8 },
  btn: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 7, borderRadius: 20, flexShrink: 1 },
  label: { fontSize: 11, fontFamily: "Inter_600SemiBold", color: "#fff", flexShrink: 1 },
});

// ─── Section header ───────────────────────────────────────────────────────────

function SectionHeader({
  emoji,
  icon,
  label,
  count,
  accentBg,
  accentText,
  sparkle,
  line,
}: {
  emoji: string;
  icon?: React.ReactNode;
  label: string;
  count?: number;
  accentBg: string;
  accentText: string;
  sparkle?: boolean;
  line?: boolean;
}) {
  return (
    <View style={sh.row}>
      <View style={[sh.icon, { backgroundColor: accentBg }]}>
        {icon ? icon : <Text style={sh.emoji}>{sparkle ? "✦" : emoji}</Text>}
      </View>
      <Text style={sh.label}>{label}</Text>
      {count != null && (
        <View style={[sh.badge, { backgroundColor: accentBg }]}>
          <Text style={[sh.badgeText, { color: accentText }]}>
            {count} available
          </Text>
        </View>
      )}
      {line && <View style={sh.line} />}
    </View>
  );
}
const sh = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 },
  icon: { width: 32, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  emoji: { fontSize: 16 },
  label: { fontSize: 16, fontFamily: "Inter_700Bold", color: "#1f2937" },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12 },
  badgeText: { fontSize: 11, fontFamily: "Inter_600SemiBold" },
  line: { flex: 1, height: 1.5, backgroundColor: "#e5e7eb" },
});

// ─── Suggested card (full-width carousel) ─────────────────────────────────

function SuggestedCard({ item, colors, router }: { item: BrowseItem; colors: any; router: any }) {
  const photo = iphoto(item);
  const c = coins(item);
  const isAiPick = item.recommendationReasons && item.recommendationReasons.length > 0;
  const weeklyPrice =
    item.dollarsPrice && Number(item.dollarsPrice) > 0
      ? `${Number(item.dollarsPrice).toFixed(0)}/wk`
      : item.pricePerDay && Number(item.pricePerDay) > 0
      ? `${(Number(item.pricePerDay) * 7).toFixed(0)}/wk`
      : null;
  return (
    <Pressable
      style={[scard.wrap, { backgroundColor: colors.card, width: SUGGEST_CARD_W }]}
      onPress={() => router.push(`/item/${item.id}` as never)}
    >
      <View style={scard.imgWrap}>
        {photo ? (
          <Image source={{ uri: photo }} style={scard.img} resizeMode="cover" />
        ) : (
          <View style={[scard.imgPlaceholder, { backgroundColor: colors.muted }]}>
            <Feather name="package" size={40} color={colors.mutedForeground} />
          </View>
        )}
        {isAiPick && (
          <View style={scard.aiPick}>
            <Text style={scard.aiPickText}>✦ AI Pick</Text>
          </View>
        )}
      </View>
      <View style={scard.body}>
        <Text style={[scard.title, { color: colors.foreground }]} numberOfLines={1}>
          {iname(item)}
        </Text>
        <View style={scard.row}>
          <Feather name="map-pin" size={12} color={colors.mutedForeground} />
          <Text style={[scard.meta, { color: colors.mutedForeground }]}>
            {[item.city || "Nearby", approxDistanceLabel(item.distance)].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <Text style={[scard.meta, { color: colors.mutedForeground }]}>
          Condition: {item.condition || "Good"}
        </Text>
        <View style={scard.coinsRow}>
          <Coins size={13} color="#0DCEA1" strokeWidth={2} />
          <Text style={[scard.coins, { color: colors.foreground }]}>
            {c > 0 ? `${c} ShareCoins` : "0 ShareCoins"}
          </Text>
          {weeklyPrice ? (
            <>
              <Text style={[scard.coinsSep, { color: colors.mutedForeground }]}>{"  |  "}</Text>
              <Image source={rentalRateIcon} style={scard.rateIcon} resizeMode="contain" />
              <Text style={[scard.coinsRate, { color: colors.mutedForeground }]}>{weeklyPrice}</Text>
            </>
          ) : null}
        </View>
        <ActionButtons item={item} colors={colors} router={router} />
      </View>
    </Pressable>
  );
}
const scard = StyleSheet.create({
  wrap: {
    borderRadius: 16,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.08,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  imgWrap: { position: "relative" },
  img: { width: SUGGEST_CARD_W, height: SUGGEST_IMG_H },
  imgPlaceholder: { width: SUGGEST_CARD_W, height: SUGGEST_IMG_H, alignItems: "center", justifyContent: "center" },
  aiPick: {
    position: "absolute",
    top: 10,
    right: 10,
    backgroundColor: "#0DCEA1",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  aiPickText: { fontSize: 12, fontFamily: "Inter_700Bold", color: "#fff" },
  body: { padding: 14, gap: 4 },
  title: { fontSize: 16, fontFamily: "Inter_700Bold", lineHeight: 22 },
  row: { flexDirection: "row", alignItems: "center", gap: 4 },
  coinsRow: { flexDirection: "row", alignItems: "center", gap: 3 },
  coinsSep: { fontSize: 13, fontFamily: "Inter_400Regular" },
  rateIcon: { width: 9, height: 13 },
  coinsRate: { fontSize: 13, fontFamily: "Inter_400Regular" },
  meta: { fontSize: 13, fontFamily: "Inter_400Regular" },
  coins: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
});

// ─── Category carousel (All Items, grouped) ────────────────────────────────

function CategoryCarousel({ items, colors, router }: { items: BrowseItem[]; colors: any; router: any }) {
  const [index, setIndex] = useState(0);
  return (
    <View>
      <FlatList
        data={items}
        horizontal
        snapToInterval={SUGGEST_CARD_W}
        decelerationRate="fast"
        showsHorizontalScrollIndicator={false}
        keyExtractor={(item) => String(item.id)}
        renderItem={({ item }) => (
          <SuggestedCard item={item} colors={colors} router={router} />
        )}
        onMomentumScrollEnd={(e) => {
          const idx = Math.round(e.nativeEvent.contentOffset.x / SUGGEST_CARD_W);
          setIndex(idx);
        }}
        scrollEnabled={items.length > 1}
      />
      {items.length > 1 && (
        <View style={styles.dotsRow}>
          {items.slice(0, 8).map((_, i) => (
            <View
              key={i}
              style={[
                styles.dot,
                {
                  backgroundColor: i === index ? colors.primary : "#d1d5db",
                  width: i === index ? 18 : 7,
                },
              ]}
            />
          ))}
        </View>
      )}
    </View>
  );
}

// ─── Gift card (carousel) ──────────────────────────────────────────────────

function GiftCard({ item, colors, router }: { item: BrowseItem; colors: any; router: any }) {
  const photo = iphoto(item);
  return (
    <Pressable
      style={[gcard.wrap, { backgroundColor: colors.card, borderColor: "#fce7f3" }]}
      onPress={() => router.push(`/item/${item.id}` as never)}
    >
      <View style={gcard.imgWrap}>
        {photo ? (
          <Image source={{ uri: photo }} style={gcard.img} resizeMode="cover" />
        ) : (
          <View style={[gcard.imgPlaceholder, { backgroundColor: "#fce7f3" }]}>
            <Text style={{ fontSize: 40 }}>🎁</Text>
          </View>
        )}
        <View style={gcard.freeBadge}>
          <Text style={gcard.freeBadgeText}>FREE</Text>
        </View>
      </View>
      <View style={gcard.body}>
        <Text style={[gcard.title, { color: "#1f2937" }]} numberOfLines={1}>
          {iname(item)}
        </Text>
        <View style={gcard.row}>
          <Feather name="map-pin" size={11} color="#6b7280" />
          <Text style={gcard.meta}>{[item.city || "Nearby", approxDistanceLabel(item.distance)].filter(Boolean).join(" · ")}</Text>
        </View>
        <View style={gcard.row}>
          <Text style={gcard.meta}>
            <Text style={{ fontFamily: "Inter_600SemiBold" }}>Condition:</Text>{" "}
            {item.condition || "Good"}
          </Text>
        </View>
        <Pressable
          style={gcard.btn}
          onPress={() => router.push(`/item/${item.id}` as never)}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Feather name="gift" size={13} color="#fff" />
            <Text style={{ fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#fff" }}>
              Claim Gift
            </Text>
          </View>
        </Pressable>
      </View>
    </Pressable>
  );
}
const gcard = StyleSheet.create({
  wrap: { borderRadius: 14, borderWidth: 1.5, overflow: "hidden" },
  imgWrap: { position: "relative" },
  img: { width: "100%", height: 180 },
  imgPlaceholder: { width: "100%", height: 180, alignItems: "center", justifyContent: "center" },
  freeBadge: { position: "absolute", top: 8, right: 8, backgroundColor: "#ec4899", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  freeBadgeText: { fontSize: 10, fontFamily: "Inter_700Bold", color: "#fff" },
  body: { padding: 12, gap: 5 },
  title: { fontSize: 15, fontFamily: "Inter_700Bold" },
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  meta: { fontSize: 12, fontFamily: "Inter_400Regular", color: "#374151" },
  btn: { backgroundColor: "#ec4899", borderRadius: 8, paddingVertical: 8, alignItems: "center", marginTop: 4 },
});

// ─── Main screen ───────────────────────────────────────────────────────────

export default function HomeScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const router = useRouter();
  const isWeb = Platform.OS === "web";

  const [search, setSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [suggestedIndex, setSuggestedIndex] = useState(0);
  const suggestedRef = useRef<FlatList>(null);
  // The ShareCoin balance badge: its place on screen is handed to the first-run tour, which rings it on the wallet step.
  const walletBadgeRef = useRef<View>(null);
  const measureWalletBadge = () => {
    walletBadgeRef.current?.measureInWindow((x, y, width, height) => {
      if (width > 0 && height > 0) reportAnchor("wallet", { x, y, width, height });
    });
  };
  useEffect(() => () => reportAnchor("wallet", null), []);
  const [locationModal, setLocationModal] = useState(false);
  const queryClient = useQueryClient();

  // Where the member is: the centre of their postal area, saved by the server. "Search a wider area" widens the radius for this visit only.
  const locationCity = user?.defaultCity ?? "";
  const userLat = user?.defaultLatitude != null ? Number(user.defaultLatitude) : null;
  const userLon = user?.defaultLongitude != null ? Number(user.defaultLongitude) : null;
  const [radius, setRadius] = useState(user?.locationRadius ?? 25);
  useEffect(() => {
    if (user?.locationRadius) setRadius(user.locationRadius);
  }, [user?.locationRadius]);
  const hasLocation = userLat !== null && userLon !== null;

  const topPad = isWeb ? 67 : insets.top;

  // Items within the radius, nearest first. An empty answer stays empty: the screen offers a wider search instead.
  const nearbyPath = (extra = "") => `/api/items/nearby?latitude=${userLat}&longitude=${userLon}&radius=${radius}${extra}`;
  const { data: nearbyItems = [], isLoading: loadingNearby, refetch: refetchNearby } = useQuery<BrowseItem[]>({
    queryKey: ["/api/items/nearby", userLat, userLon, radius],
    queryFn: () => apiGet<BrowseItem[]>(nearbyPath()),
    enabled: hasLocation,
  });

  // Gift items within the same radius
  const { data: giftItems = [], refetch: refetchGifts } = useQuery<BrowseItem[]>({
    queryKey: ["/api/items/nearby", "gift", userLat, userLon, radius],
    queryFn: () => apiGet<BrowseItem[]>(nearbyPath("&type=gift")),
    enabled: hasLocation,
  });

  // A search looks through the items within the member's radius, the same as browsing; a wider radius widens both.
  const allItems = nearbyItems;
  const loadingAll = loadingNearby;

  // Recommended items, kept to those within the radius
  const { data: recommendedAll = [], refetch: refetchRec } = useQuery<BrowseItem[]>({
    queryKey: ["/api/recommendations"],
    queryFn: () => apiGet<BrowseItem[]>("/api/recommendations?limit=10"),
    enabled: !!user,
  });
  const nearbyIds = new Set(nearbyItems.map((i) => i.id));
  const recommended = recommendedAll.filter((i) => nearbyIds.has(i.id));
  const widerRadius = nextWiderRadius(radius);

  async function handleRefresh() {
    setRefreshing(true);
    await Promise.all([hasLocation ? refetchNearby() : Promise.resolve(), hasLocation ? refetchGifts() : Promise.resolve(), refetchRec()]);
    setRefreshing(false);
  }

  // Filter by search
  const filtered = search.trim()
    ? allItems.filter((i) =>
        iname(i).toLowerCase().includes(search.toLowerCase()),
      )
    : allItems;

  const isGiftItem = (i: BrowseItem) => !!(i.isGift || (i.shareType || "").toLowerCase() === "gift");

  // Dedupe gifts (already in allItems sometimes)
  const giftList = giftItems.length
    ? giftItems
    : allItems.filter(isGiftItem);

  // Suggested = recommendations or first 10 non-gift items
  const suggestedList = recommended.length
    ? recommended
    : allItems.filter((i) => !isGiftItem(i)).slice(0, 10);

  // Group by category
  // Free gifts have their own section while browsing, which is hidden during a search, so a search lists them with the rest.
  const nonGiftItems = search.trim() ? filtered : filtered.filter((i) => !isGiftItem(i));
  const categoryGroups: [string, BrowseItem[]][] = ITEM_CATEGORIES.map(
    (cat): [string, BrowseItem[]] => [
      cat,
      nonGiftItems.filter((i) => inferCategory(iname(i)) === cat),
    ]
  ).filter(([, items]) => items.length > 0);

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {/* ── Sticky header ── */}
      <View style={[styles.header, { paddingTop: topPad + 12, backgroundColor: colors.primary }]}>
        <View style={styles.headerTitleRow}>
          <Text style={[styles.headerTitle, { flex: 1 }]} numberOfLines={2}>Browse the ShareChest</Text>
          <NotificationBell />
        </View>
        <Text style={styles.headerSub}>
          A trusted collection of items available{locationCity ? ` near ${locationCity}` : " near you"}
        </Text>

        {/* Search + Location stacked, Wallet beside */}
        <View style={styles.searchRow}>
          <View style={styles.searchLocationCol}>
            <View style={[styles.searchBar, { backgroundColor: "#fff" }]}>
              <Feather name="search" size={13} color="#9ca3af" />
              <TextInput
                style={styles.searchInput}
                placeholder="Search items..."
                placeholderTextColor="#9ca3af"
                value={search}
                onChangeText={setSearch}
                returnKeyType="search"
              />
              {search.length > 0 && (
                <Pressable onPress={() => setSearch("")} hitSlop={6}>
                  <Feather name="x" size={13} color="#9ca3af" />
                </Pressable>
              )}
            </View>

            <Pressable style={[styles.locationPill, { backgroundColor: "#fff" }]} onPress={() => setLocationModal(true)}>
              <Feather name="map-pin" size={14} color="#0DCEA1" />
              <Text style={styles.locationText} numberOfLines={1}>
                {locationCity || "Nearby"}
              </Text>
            </Pressable>
          </View>

          <Pressable
            ref={walletBadgeRef}
            onLayout={measureWalletBadge}
            style={({ pressed }) => [
              styles.walletBadge,
              { backgroundColor: "rgba(255,255,255,0.95)" },
              pressed && styles.walletBadgeGlow,
            ]}
            onPress={() => router.push("/sharecoin-wallet" as never)}
          >
            <View style={styles.walletBadgeInner}>
              <Text style={styles.walletBadgeLabel}>Total Balance</Text>
              <View style={styles.walletBadgeRow}>
                <Coins size={12} color="#0DCEA1" strokeWidth={2} />
                <Text style={styles.walletBadgeAmount}>{user ? `${Math.round(Number(user.shareCoins ?? 0))} ShareCoins` : "–"}</Text>
              </View>
            </View>
          </Pressable>
        </View>
      </View>

      {/* ── Email verification banner ── */}
      <EmailVerificationBanner />

      {/* ── Account deletion pending: the date and a way to cancel ── */}
      <View style={{ paddingHorizontal: 16 }}>
        <DeletionPendingBanner />
      </View>

      {/* ── Identity verification nudge (one-time, dismissible) ── */}
      <VerificationNudge />

      {/* ── Scrollable body ── */}
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.body,
          { paddingBottom: insets.bottom + 90 },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={colors.primary}
          />
        }
      >
        {/* ── Suggested for You ── */}
        {!search && suggestedList.length > 0 && (
          <View style={styles.section}>
            <SectionHeader
              emoji=""
              sparkle
              line
              label="Suggested for You"
              accentBg="#0DCEA120"
              accentText="#065f46"
            />
            <FlatList
              ref={suggestedRef}
              data={suggestedList}
              horizontal
              pagingEnabled={false}
              snapToInterval={SUGGEST_CARD_W}
              decelerationRate="fast"
              disableIntervalMomentum={true}
              showsHorizontalScrollIndicator={false}
              keyExtractor={(item) => String(item.id)}
              renderItem={({ item }) => (
                <SuggestedCard item={item} colors={colors} router={router} />
              )}
              onMomentumScrollEnd={(e) => {
                const idx = Math.round(
                  e.nativeEvent.contentOffset.x / SUGGEST_CARD_W
                );
                setSuggestedIndex(idx);
              }}
              scrollEnabled={suggestedList.length > 1}
            />
            {suggestedList.length > 1 && (
              <View style={styles.dotsRow}>
                {suggestedList.slice(0, 8).map((_, i) => (
                  <View
                    key={i}
                    style={[
                      styles.dot,
                      {
                        backgroundColor:
                          i === suggestedIndex ? colors.primary : "#d1d5db",
                        width: i === suggestedIndex ? 18 : 7,
                      },
                    ]}
                  />
                ))}
              </View>
            )}
          </View>
        )}

        {/* ── Free Gifts ── */}
        {!search && giftList.length > 0 && (
          <View style={styles.section}>
            <SectionHeader
              emoji="🎁"
              icon={<Feather name="gift" size={16} color="#db2777" />}
              label="Free Gifts"
              count={giftList.length}
              accentBg="#fce7f3"
              accentText="#9d174d"
            />
            {/* Swipeable carousel */}
            <ScrollView
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              decelerationRate="fast"
              snapToInterval={SCREEN_W - GRID_PAD * 2}
              contentContainerStyle={{ gap: GRID_GAP }}
            >
              {giftList.slice(0, 6).map((item) => (
                <View key={item.id} style={{ width: SCREEN_W - GRID_PAD * 2 }}>
                  <GiftCard item={item} colors={colors} router={router} />
                </View>
              ))}
            </ScrollView>
          </View>
        )}

        {/* ── All Items, grouped by category ── */}
        <View style={styles.section}>
          <SectionHeader
            emoji="🗂️"
            icon={<Feather name="grid" size={16} color="#0d9488" />}
            label={search ? `Results for "${search}"` : "All Items"}
            count={!search ? nonGiftItems.length : undefined}
            accentBg="#d1fae5"
            accentText="#065f46"
          />

          {!user ? (
            // Browsing needs an account (the items near you come from the member's saved area), so a signed-out visitor is asked
            // to sign in; "Nothing within X km" and "Search a wider area" would only be misleading.
            <View style={styles.centered} testID="sign-in-to-browse">
              <Feather name="log-in" size={40} color={colors.mutedForeground} />
              <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>Sign in to browse</Text>
              <Pressable
                testID="sign-in-button"
                accessibilityRole="button"
                onPress={() => router.push("/login")}
                style={({ pressed }) => [styles.signInBtn, { backgroundColor: colors.primary, opacity: pressed ? 0.85 : 1 }]}
              >
                <Text style={[styles.signInBtnText, { color: colors.primaryForeground }]}>Sign In</Text>
              </Pressable>
            </View>
          ) : loadingAll ? (
            <View style={styles.centered}>
              <ActivityIndicator size="large" color={colors.primary} />
            </View>
          ) : categoryGroups.length === 0 && search ? (
            <View style={styles.searchEmptyCard}>
              <View style={styles.searchEmptyIconCircle}>
                <Feather name="heart" size={28} color="#fff" />
              </View>
              <Text testID="nothing-nearby-search" style={styles.searchEmptyTitle}>Nothing within {radius} km</Text>
              <Text style={styles.searchEmptyDesc}>
                No "{search}" this close. {widerRadius !== null ? "Try a wider area, or add" : "Add"} it to your wishlist and we'll notify you when someone shares it!
              </Text>
              {widerRadius !== null ? (
                <Pressable
                  testID="search-wider"
                  accessibilityRole="button"
                  onPress={() => setRadius(widerRadius)}
                  style={({ pressed }) => [styles.searchEmptyBtn, { opacity: pressed ? 0.85 : 1, marginBottom: 8 }]}
                >
                  <Text style={styles.searchEmptyBtnText}>Search a wider area</Text>
                </Pressable>
              ) : null}
              <Pressable
                style={({ pressed }) => [styles.searchEmptyBtn, { opacity: pressed ? 0.85 : 1 }]}
                onPress={() => router.push({ pathname: "/(tabs)/wishlist", params: { prefill: search, addNew: "1" } } as never)}
              >
                <MaterialCommunityIcons name="star-four-points-outline" size={16} color="#fff" />
                <Text style={styles.searchEmptyBtnText}>Add Your Wishlist</Text>
              </Pressable>
            </View>
          ) : categoryGroups.length === 0 ? (
            <View style={styles.centered} testID="nothing-nearby">
              <Feather name="package" size={40} color={colors.mutedForeground} />
              <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>Nothing within {radius} km</Text>
              {widerRadius !== null ? (
                <Pressable
                  testID="search-wider"
                  accessibilityRole="button"
                  onPress={() => setRadius(widerRadius)}
                  style={({ pressed }) => [styles.searchEmptyBtn, { opacity: pressed ? 0.85 : 1, marginTop: 12 }]}
                >
                  <Text style={styles.searchEmptyBtnText}>Search a wider area</Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            categoryGroups.map(([cat, items]) => (
              <View key={cat} style={styles.categoryBlock}>
                <Text style={[styles.categoryTitle, { color: colors.foreground }]}>
                  {cat}
                </Text>
                <CategoryCarousel items={items} colors={colors} router={router} />
              </View>
            ))
          )}
        </View>
      </ScrollView>

      {/* ── Change location: the same postal-area step as setup, with a way out ── */}
      <Modal visible={locationModal} animationType="slide" onRequestClose={() => setLocationModal(false)}>
        <LocationStep
          initialPostalCode={user?.defaultPostalCode}
          initialRadius={user?.locationRadius}
          onCancel={() => setLocationModal(false)}
          onDone={() => setLocationModal(false)}
        />
      </Modal>

    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },

  header: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    gap: 7,
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  walletBadge: {
    width: 115,
    backgroundColor: "rgba(255,255,255,0.95)",
    borderRadius: 14,
    padding: 3,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.14,
    shadowRadius: 6,
    elevation: 5,
  },
  walletBadgeInner: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: "#0DCEA1",
    borderRadius: 11,
    paddingHorizontal: 8,
    paddingVertical: 5,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  walletBadgeGlow: {
    shadowColor: "#0DCEA1",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 14,
    elevation: 16,
  },
  walletBadgeLabel: {
    fontSize: 7,
    fontFamily: "Inter_600SemiBold",
    color: "#6b7280",
    letterSpacing: 0.3,
    textTransform: "uppercase",
  },
  walletBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  walletBadgeCoin: {
    width: 12,
    height: 12,
  },
  walletBadgeAmount: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#111827",
  },
  headerTitle: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    color: "#000000",
    lineHeight: 28,
  },
  headerSub: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "rgba(0,0,0,0.6)",
    marginTop: -4,
    flexShrink: 1,
  },
  searchRow: {
    flexDirection: "row",
    gap: 8,
    alignItems: "stretch",
  },
  searchLocationCol: {
    flex: 1,
    gap: 6,
  },
  locationPill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 3,
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  locationText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#374151",
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 3,
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  searchInput: {
    flex: 1,
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#1f2937",
    padding: 0,
  },

  body: { paddingTop: 16, gap: 0 },
  section: { paddingHorizontal: 16, marginBottom: 24 },
  hscroll: { gap: 10, paddingRight: 4 },
  categoryBlock: { marginBottom: 22 },
  categoryTitle: { fontSize: 16, fontFamily: "Inter_700Bold", marginBottom: 12 },
  centered: { paddingVertical: 40, alignItems: "center", gap: 12 },
  emptyText: { fontSize: 14, fontFamily: "Inter_400Regular", textAlign: "center" },
  signInBtn: {
    paddingHorizontal: 32,
    paddingVertical: 14,
    borderRadius: 14,
    marginTop: 4,
  },
  signInBtnText: {
    color: "#fff",
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  searchEmptyCard: {
    margin: 16,
    borderRadius: 20,
    backgroundColor: "#d1fae5",
    padding: 28,
    alignItems: "center",
    gap: 12,
  },
  searchEmptyIconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: "#0DCEA1",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  searchEmptyTitle: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: "#0d9488",
    textAlign: "center",
  },
  searchEmptyDesc: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    color: "#374151",
    textAlign: "center",
    lineHeight: 21,
  },
  searchEmptyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#0DCEA1",
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 24,
    marginTop: 4,
  },
  searchEmptyBtnText: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: "#fff",
  },
  dotsRow: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 5, marginTop: 12 },
  dot: { height: 7, borderRadius: 4 },
});
