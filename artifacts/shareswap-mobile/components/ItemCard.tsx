import { approxDistanceLabel } from "@/lib/location";
import { TrustScoreIcon } from "@/components/TrustScoreIcon";
import { Feather } from "@expo/vector-icons";
import { HandHeart, ArrowLeftRight, Coins } from "lucide-react-native";
import { useRouter } from "expo-router";
import React from "react";
import {
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useColors } from "@/hooks/useColors";
import { photoUrl } from "@/lib/api";
import {
  iname,
  iphotoRaw,
  coinsCount,
  weeklyPrice,
  getActionBtns,
  isGiftItem,
  type ActionBtn,
} from "@/lib/itemUtils";

export interface Item {
  id: number;
  name?: string;
  title?: string;
  description?: string;
  category?: string;
  // Sharing flags (web-aligned)
  shareType?: string;
  isLendable?: boolean;
  isRentable?: boolean;
  isSwappable?: boolean;
  isGift?: boolean;
  isAvailable?: boolean;
  // Pricing
  pricePerDay?: number | null;
  dollarsPrice?: string | number | null;
  shareCoinPrice?: number | null;
  shareCoinsReward?: number | null;
  securityDeposit?: number | null;
  // Media
  imageUrl?: string | null;
  photos?: string[] | null;
  // Meta
  condition?: string;
  location?: string;
  neighbourhood?: string;
  city?: string | null;
  /** Kilometres between postal areas: approximate, shown as "~3 km". */
  distance?: number;
  owner?: {
    id: number;
    displayName?: string;
    username: string;
    avatarUrl?: string | null;
    trustScore?: number;
    trustLevel?: string;
    isVerified?: boolean;
    reputationLevel?: string;
  };
}

interface ItemCardProps {
  item: Item;
  compact?: boolean;
}

function iphoto(item: Item): string | undefined {
  return photoUrl(iphotoRaw(item)) ?? undefined;
}

export function ItemCard({ item, compact = false }: ItemCardProps) {
  const colors = useColors();
  const router = useRouter();
  const photo = iphoto(item);
  const c = coinsCount(item);
  const wkPrice = weeklyPrice(item);
  const isGift = isGiftItem(item);
  const actionBtns = getActionBtns(item, colors.primary);
  const condLabel = item.condition || null;

  return (
    <Pressable
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: colors.card,
          borderColor: isGift ? "#fce7f3" : colors.border,
          opacity: pressed ? 0.96 : 1,
          transform: [{ scale: pressed ? 0.985 : 1 }],
        },
      ]}
      onPress={() => router.push(`/item/${item.id}`)}
    >
      {/* Image */}
      <View style={[styles.imageWrap, { backgroundColor: isGift ? "#fdf2f8" : colors.muted }]}>
        {photo ? (
          <Image source={{ uri: photo }} style={styles.image} resizeMode="cover" />
        ) : (
          <View style={[styles.imagePlaceholder, { backgroundColor: isGift ? "#fce7f3" : colors.muted }]}>
            {isGift
              ? <Text style={{ fontSize: 28 }}>🎁</Text>
              : <Feather name="package" size={28} color={colors.mutedForeground} />}
          </View>
        )}
        {/* FREE badge */}
        {isGift && (
          <View style={styles.freeBadge}>
            <Text style={styles.freeBadgeText}>FREE</Text>
          </View>
        )}
        {/* Unavailable badge */}
        {item.isAvailable === false && !isGift && (
          <View style={styles.outBadge}>
            <Text style={styles.outBadgeText}>Currently Out</Text>
          </View>
        )}
      </View>

      {/* Content */}
      <View style={styles.body}>
        {/* Title */}
        <Text style={[styles.title, { color: colors.foreground }]} numberOfLines={1}>
          {iname(item)}
        </Text>

        {/* Description — compact hides it */}
        {!compact && item.description ? (
          <Text style={[styles.description, { color: colors.mutedForeground }]} numberOfLines={2}>
            {item.description}
          </Text>
        ) : null}

        {/* Location */}
        {(item.city || item.neighbourhood || item.location) ? (
          <View style={styles.metaRow}>
            <Feather name="map-pin" size={11} color={colors.mutedForeground} />
            <Text style={[styles.metaText, { color: colors.mutedForeground }]} numberOfLines={1}>
              {[item.city || item.neighbourhood || item.location, approxDistanceLabel(item.distance)].filter(Boolean).join(" · ")}
            </Text>
          </View>
        ) : null}

        {/* Condition + Verified Owner */}
        <View style={styles.metaRow}>
          {condLabel ? (
            <Text style={[styles.metaText, { color: colors.mutedForeground }]}>
              <Text style={{ fontFamily: "Inter_600SemiBold" }}>Condition:</Text> {condLabel}
            </Text>
          ) : null}
          {item.owner?.isVerified ? (
            <View style={[styles.verifiedPill, { borderColor: colors.primary + "30" }]}>
              <Feather name="check-circle" size={9} color={colors.primary} />
              <Text style={[styles.verifiedText, { color: colors.primary }]}>Verified Owner</Text>
            </View>
          ) : null}
        </View>

        {/* Pricing: ShareCoins | $/wk */}
        {!isGift && (c > 0 || wkPrice) ? (
          <View style={styles.pricingRow}>
            {c > 0 ? (
              <>
                <Coins size={13} color="#0DCEA1" strokeWidth={2} />
                <Text style={styles.coinsText}>{c} ShareCoins</Text>
              </>
            ) : null}
            {c > 0 && wkPrice ? (
              <Text style={[styles.metaText, { color: colors.mutedForeground }]}>{"  |  "}</Text>
            ) : null}
            {wkPrice ? (
              <>
                <Feather name="dollar-sign" size={12} color={colors.mutedForeground} />
                <Text style={[styles.metaText, { color: colors.mutedForeground }]}>{wkPrice}</Text>
              </>
            ) : null}
          </View>
        ) : null}

        {/* Action buttons */}
        <View style={styles.actionRow}>
          {actionBtns.map((btn) => (
            <Pressable
              key={btn.label}
              style={[styles.actionBtn, { backgroundColor: btn.bg }]}
              onPress={() => router.push(`/item/${item.id}`)}
            >
              {btn.family === "hand-heart"
                ? <HandHeart size={12} color="#fff" strokeWidth={2} />
                : btn.family === "arrow-lr"
                ? <ArrowLeftRight size={12} color="#fff" strokeWidth={2} />
                : <Feather name={btn.icon as any} size={11} color="#fff" />}
              <Text style={styles.actionBtnText}>{btn.label}</Text>
            </Pressable>
          ))}
        </View>

        {/* Owner row */}
        {item.owner && !compact ? (
          <View style={[styles.ownerRow, { borderTopColor: colors.border }]}>
            <View style={[styles.avatar, { backgroundColor: colors.primary + "25" }]}>
              {item.owner.avatarUrl ? (
                <Image source={{ uri: item.owner.avatarUrl }} style={styles.avatarImg} />
              ) : (
                <Text style={[styles.avatarLetter, { color: colors.primary }]}>
                  {(item.owner.displayName || item.owner.username || "?").charAt(0).toUpperCase()}
                </Text>
              )}
            </View>
            <Text style={[styles.ownerName, { color: colors.mutedForeground }]} numberOfLines={1}>
              {item.owner.displayName || item.owner.username}
            </Text>
            {item.owner.trustScore ? (
              <View style={styles.trustRow}>
                <TrustScoreIcon size={14} color={colors.primary} />
                <Text style={[styles.trustText, { color: colors.primary }]}>
                  {item.owner.trustScore}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  imageWrap: {
    width: "100%",
    aspectRatio: 1 / 0.9,
    position: "relative",
    overflow: "hidden",
  },
  image: {
    width: "100%",
    height: "100%",
  },
  imagePlaceholder: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  freeBadge: {
    position: "absolute",
    top: 8,
    right: 8,
    backgroundColor: "#ec4899",
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
  freeBadgeText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#fff",
  },
  outBadge: {
    position: "absolute",
    top: 8,
    left: 8,
    backgroundColor: "#f59e0b",
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
  outBadgeText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#fff",
  },
  body: {
    padding: 10,
    gap: 5,
  },
  title: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    letterSpacing: -0.1,
  },
  description: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    lineHeight: 16,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexWrap: "wrap",
  },
  metaText: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
  },
  verifiedPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    backgroundColor: "#fff",
  },
  verifiedText: {
    fontSize: 9,
    fontFamily: "Inter_600SemiBold",
  },
  pricingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  coinsText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#0DCEA1",
  },
  actionRow: {
    flexDirection: "row",
    gap: 5,
    flexWrap: "wrap",
    marginTop: 2,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 20,
    flexShrink: 1,
  },
  actionBtnText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#fff",
  },
  ownerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  avatar: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  avatarImg: {
    width: 22,
    height: 22,
  },
  avatarLetter: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
  },
  ownerName: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    flex: 1,
  },
  trustRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  trustText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
  },
});

export type { ItemCardProps };
