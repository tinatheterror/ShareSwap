import { Feather } from "@expo/vector-icons";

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
import { Sparkles, Image as ImageIcon, Images, Upload as UploadIcon } from "lucide-react-native";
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
import { ItemForm, useItemForm } from "@/components/ItemForm";
import {
  CATEGORY_MAP,
  VALUE_RANGE_MAP,
  appendImageUpload,
  getImageMimeType,
  mapCondition,
  type ShareScanAnalysis,
} from "@/lib/itemFormConstants";

// ─── Matching + tier helpers ──────────────────────────────────────────────────

function isGoodMatch(listingName: string, wishlistName: string): boolean {
  const normalize = (s: string) =>
    s.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter((w) => w.length > 2);
  const lw = normalize(listingName);
  const ww = normalize(wishlistName);
  return lw.some((w) => ww.includes(w)) || ww.some((w) => lw.includes(w));
}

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
  const [importNotice, setImportNotice] = useState<string | null>(null);
  // The tab bar floats over every tab screen (position: absolute), so the Scan listing footer sits above it instead of under it.
  const importTabBarHeight = Platform.OS === "web" ? 84 : (Platform.OS === "ios" ? 49 : 56) + insets.bottom;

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

  const form = useItemForm({ mode: "create" });

  // Match modal state
  const [matchModalVisible, setMatchModalVisible] = useState(false);
  const [matchedWishlist, setMatchedWishlist] = useState<MatchWishlist | null>(null);
  const [listedItem, setListedItem] = useState<any>(null);

  // Pre-fill name when arriving from wishlist "I Have This Item!"
  React.useEffect(() => {
    if (params.prefill) {
      form.setName(params.prefill);
      setChoiceVisible(false);
    }
  }, [params.prefill]);

  const { ensureAiConsent } = useAiConsent();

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
      form.resetForm();
      form.setIsFromImport(true);
      form.setPhotos([assets[0]]);
      form.setName(analysis.name || "");
      form.setDescription(analysis.description || "");
      form.setItemType(CATEGORY_MAP[analysis.category] || "");
      form.setCondition(mapCondition(analysis.condition));
      form.setOriginalValue(
        (analysis.suggestedValueRange && VALUE_RANGE_MAP[analysis.suggestedValueRange]) || ""
      );
      setImportVisible(false);
      form.setAutofillTick((n) => n + 1);
    },
    onError: (error: Error) => {
      if ((error as { aiDeclined?: boolean }).aiDeclined) return;
      Alert.alert("Couldn't read that listing", error.message);
    },
  });

  async function pickImportScreenshots() {
    const room = IMPORT_MAX - importPhotos.length;
    if (room <= 0) { setImportNotice(`You can add up to ${IMPORT_MAX} screenshots.`); return; }
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("Permission needed", "Please allow photo access to import a listing screenshot.");
      return;
    }
    // The photo library, never the camera. Only JPG, PNG and WEBP are kept (an iPhone's HEIC is already decoded and sent as JPEG).
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.9,
      allowsMultipleSelection: true,
      selectionLimit: room,
      presentationStyle: ImagePicker.UIImagePickerPresentationStyle.FULL_SCREEN,
    });
    if (result.canceled || result.assets.length === 0) return;
    const accepted = result.assets.filter((asset) => IMPORT_ACCEPTED.includes(getImageMimeType(asset)));
    const rejected = result.assets.length - accepted.length;
    setImportPhotos((prev) => [...prev, ...accepted].slice(0, IMPORT_MAX));
    setImportNotice(rejected ? "Only JPG, PNG or WEBP images were added." : accepted.length > room ? `You can add up to ${IMPORT_MAX} screenshots.` : null);
  }

  const createItemMutation = useMutation({
    mutationFn: async () => {
      const formData = await form.buildFormData();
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
          (w) => w.userId !== currentUserId && isGoodMatch(form.name, w.itemName),
        );
        if (match) {
          setListedItem(data);
          setMatchedWishlist(match);
          form.resetForm();
          setMatchModalVisible(true);
          return;
        }
      } catch {
        // Matching failed silently — listing still succeeded
      }

      const pending = !!data?.borrowRentPending;
      form.resetForm();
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
              setImportNotice(null);
              setChoiceVisible(true);
            }}
            hitSlop={8}
            style={{ marginLeft: 8 }}
          >
            <Feather name="x" size={22} color={colors.mutedForeground} />
          </Pressable>
        </View>

        <ScrollView style={im.cardScrollView} contentContainerStyle={im.cardScroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          <View style={im.card} testID="import-card">
            <Text style={im.cardTitle} accessibilityRole="header">Import a Listing</Text>
            <View style={im.divider} />

            <View style={im.steps}>
              {IMPORT_STEPS.map(({ Icon, title, text }) => (
                <View key={title} style={im.stepRow}>
                  <View style={im.stepIcon}>
                    <Icon size={16} color={IMP.accent} strokeWidth={2} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={im.stepTitle}>{title}</Text>
                    <Text style={im.stepText}>{text}</Text>
                  </View>
                </View>
              ))}
            </View>

            <View style={im.divider} />

            <Pressable
              testID="import-dropzone"
              accessibilityRole="button"
              accessibilityLabel="Tap to upload screenshots"
              onPress={pickImportScreenshots}
              style={({ pressed }) => [im.zone, { backgroundColor: pressed ? IMP.mint : "transparent" }]}
            >
              <UploadIcon size={28} color={IMP.accent} strokeWidth={2} />
              <Text style={im.zoneTitle}>Tap to upload screenshots</Text>
              <Text style={im.zoneHint}>JPG, PNG or WEBP · Up to {IMPORT_MAX}</Text>

              {importPhotos.length > 0 && (
                <View style={im.zoneFiles} testID="import-selected">
                  <View style={im.thumbRow}>
                    {importPhotos.map((asset, idx) => (
                      <View key={asset.assetId || asset.uri} style={im.thumbWrap}>
                        <Image source={{ uri: asset.uri }} style={im.thumb64} />
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Remove screenshot ${idx + 1}`}
                          style={im.thumbX}
                          onPress={() => { setImportPhotos((prev) => prev.filter((_, i) => i !== idx)); setImportNotice(null); }}
                          hitSlop={8}
                        >
                          <Feather name="x" size={12} color="#fff" />
                        </Pressable>
                      </View>
                    ))}
                  </View>
                  <Text style={im.zoneCount}>{importPhotos.length} of {IMPORT_MAX} added</Text>
                </View>
              )}
            </Pressable>

            {importNotice ? <Text style={im.notice} accessibilityRole="alert">{importNotice}</Text> : null}
          </View>
        </ScrollView>

        {/* Stuck to the bottom of the screen, disabled until a screenshot is added */}
        <View style={[im.footer, { marginBottom: importTabBarHeight, paddingBottom: 12, backgroundColor: IMP.card, borderTopColor: IMP.line }]}>
          <Pressable
            testID="import-scan"
            accessibilityRole="button"
            accessibilityState={{ disabled: importPhotos.length === 0 || analyzeMutation.isPending, busy: analyzeMutation.isPending }}
            style={[im.scan, { opacity: importPhotos.length === 0 || analyzeMutation.isPending ? 0.5 : 1 }]}
            disabled={importPhotos.length === 0 || analyzeMutation.isPending}
            onPress={() => analyzeMutation.mutate(importPhotos)}
          >
            {analyzeMutation.isPending ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <>
                <Sparkles size={16} color="#fff" strokeWidth={2} />
                <Text style={im.scanText}>Scan listing</Text>
              </>
            )}
          </Pressable>
        </View>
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
        <ItemForm
          form={form}
          mode="create"
          submitLabel="List Item"
          showShareScan
          submitting={createItemMutation.isPending}
          onSubmit={() => createItemMutation.mutate()}
        />
      )}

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

const IMPORT_MAX = 5;
const IMPORT_ACCEPTED = ["image/jpeg", "image/png", "image/webp"];
// The Import a Listing card's palette.
const IMP = { accent: "#12CC9C", mint: "#DCF6EF", text: "#1A1A1A", secondary: "#555", line: "#E6E6E6", card: "#FAFAFA" };
const IMPORT_STEPS = [
  { Icon: ImageIcon, title: "1. Screenshot your listing", text: "Take screenshots of your listing from any marketplace." },
  { Icon: Images, title: "2. Upload up to 5 screenshots", text: "Screenshot the listing and each photo full screen, or upload your original photos." },
  { Icon: Sparkles, title: "3. Generate your listing", text: "AI extracts the details to create your new listing." },
];

const im = StyleSheet.create({
  // Hugs the card, so Scan listing sits right under it; a long list of thumbnails still scrolls above the footer.
  cardScrollView: { flexGrow: 0 },
  cardScroll: { padding: 12, paddingBottom: 0 },
  card: {
    width: "100%", maxWidth: 680, alignSelf: "center",
    backgroundColor: "#FAFAFA", borderWidth: 1, borderColor: "#E6E6E6", borderRadius: 14,
    paddingTop: 18, paddingHorizontal: 14, paddingBottom: 14,
  },
  cardTitle: { fontSize: 18, fontFamily: "Inter_600SemiBold", color: "#1A1A1A", textAlign: "left" },
  divider: { height: 1, backgroundColor: "#E6E6E6", marginTop: 12 },
  steps: { gap: 12, paddingVertical: 12 },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  stepIcon: { width: 32, height: 32, borderRadius: 8, backgroundColor: "#DCF6EF", alignItems: "center", justifyContent: "center" },
  stepTitle: { fontSize: 14, fontFamily: "Inter_700Bold", color: "#1A1A1A" },
  stepText: { fontSize: 12.5, fontFamily: "Inter_400Regular", color: "#555", marginTop: 1 },
  zone: {
    marginTop: 12, minHeight: 190, borderWidth: 1.5, borderStyle: "dashed", borderColor: "#12CC9C", borderRadius: 12,
    alignItems: "center", justifyContent: "center", paddingVertical: 24, paddingHorizontal: 16, gap: 8,
  },
  zoneTitle: { fontSize: 14, fontFamily: "Inter_700Bold", color: "#1A1A1A", textAlign: "center" },
  zoneHint: { fontSize: 12, fontFamily: "Inter_400Regular", color: "#555", textAlign: "center" },
  zoneFiles: { alignItems: "center", gap: 8, marginTop: 6 },
  thumbRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 10 },
  thumbWrap: { width: 64, height: 64 },
  thumb64: { width: 64, height: 64, borderRadius: 8, borderWidth: 1, borderColor: "#E6E6E6" },
  thumbX: { position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: 10, backgroundColor: "#1A1A1A", alignItems: "center", justifyContent: "center" },
  zoneCount: { fontSize: 12, fontFamily: "Inter_400Regular", color: "#555" },
  notice: { marginTop: 8, textAlign: "center", fontSize: 12, fontFamily: "Inter_400Regular", color: "#dc2626" },
  footer: { paddingHorizontal: 12, paddingTop: 8 },
  scan: { height: 48, borderRadius: 10, backgroundColor: "#12CC9C", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  scanText: { color: "#fff", fontSize: 15, fontFamily: "Inter_700Bold" },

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
