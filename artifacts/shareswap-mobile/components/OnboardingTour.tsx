import { Feather } from "@expo/vector-icons";
import { FINISH, stepsFor } from "@workspace/onboarding-content";
import { isLiquidGlassAvailable } from "expo-glass-effect";
import { useRouter } from "expo-router";
import React, { useEffect, useSyncExternalStore } from "react";
import { BackHandler, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";
import { getAnchor, padRect, subscribeAnchors } from "@/lib/tourAnchors";
import { RING_RADIUS, dimPathWithHole } from "@/lib/tourDim";
import { tabBarRect, tabIndexFor, tabRouteFor, tabSpotlightRect, type BarKind } from "@/lib/tabSpotlight";

const STEPS = stepsFor("mobile");

/** Opens a tab. A navigation that fails must never take the tour down with it: the card still explains the step. */
function open(router: ReturnType<typeof useRouter>, route: string) {
  try {
    if (typeof router.navigate === "function") router.navigate(route as never);
    else router.push(route as never);
  } catch {
    /* ignore */
  }
}
const DIM = "rgba(0,0,0,0.65)";

function barKind(): BarKind {
  if (Platform.OS === "web") return "web";
  // The same choice the tab layout makes: the glass bar on iOS 26, the classic bar everywhere else.
  try {
    return isLiquidGlassAvailable() ? "floating" : "classic";
  } catch {
    return "classic";
  }
}

/**
 * The first-run tour on mobile: a dimmed screen with a ring around one bottom tab, a card that says what it is, and Back / Next / Skip.
 * Next opens the tab it is talking about, so the real screen sits behind the dimming. It never waits on anything it cannot control
 * (the ring is worked out from the screen size, see lib/tabSpotlight.ts), and Skip, Next and the system back gesture always work.
 */
export function OnboardingTour() {
  const { active, step, setStep, finish } = useOnboarding();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { width, height } = useWindowDimensions();

  const index = Math.min(Math.max(step, 0), STEPS.length - 1);
  const current = STEPS[index];
  const route = tabRouteFor(current.target);
  const walletRect = useSyncExternalStore(subscribeAnchors, () => getAnchor("wallet"));

  // Show the screen the step is about. A navigation that fails must not take the tour down with it.
  useEffect(() => {
    if (active && route) open(router, route);
  }, [active, route]);

  // The back button skips the tour (Android); on iOS the Skip button is always on the card.
  useEffect(() => {
    if (!active) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      void finish();
      return true;
    });
    return () => sub.remove();
  }, [active, finish]);

  if (!active) return null;

  const isLast = index === STEPS.length - 1;
  const bar = tabBarRect({ screenWidth: width, screenHeight: height, bottomInset: insets.bottom, kind: barKind(), android: Platform.OS === "android" });
  const ring = current.target === "wallet"
    ? (walletRect ? padRect(walletRect) : null)
    : tabSpotlightRect(tabIndexFor(current.target), bar);

  const goTo = (action: "list" | "browse") => {
    void finish();
    open(router, action === "list" ? "/(tabs)/share" : "/(tabs)");
  };

  const card = (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.primary }]} testID="tour-card">
      <View style={styles.dots}>
        {STEPS.map((s, i) => (
          <View key={s.id} style={[styles.dot, { backgroundColor: i === index ? colors.primary : colors.border, width: i === index ? 22 : 7 }]} />
        ))}
      </View>
      <Text style={[styles.title, { color: colors.foreground }]} testID="tour-title">{current.title}</Text>
      <Text style={[styles.text, { color: colors.mutedForeground }]} testID="tour-text">{current.text}</Text>
      <Text style={[styles.count, { color: colors.primary }]} testID="tour-step-count">Step {index + 1} of {STEPS.length}</Text>

      <View style={styles.row}>
        <Pressable
          testID="tour-back"
          accessibilityRole="button"
          accessibilityState={{ disabled: index === 0 }}
          disabled={index === 0}
          hitSlop={8}
          onPress={() => setStep(index - 1)}
          style={[styles.button, styles.outline, { borderColor: colors.border, opacity: index === 0 ? 0.4 : 1 }]}
        >
          <Feather name="chevron-left" size={16} color={colors.foreground} />
          <Text style={[styles.buttonText, { color: colors.foreground }]}>Back</Text>
        </Pressable>
        {!isLast ? (
          <Pressable
            testID="tour-next"
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => setStep(index + 1)}
            style={[styles.button, { backgroundColor: colors.primary }]}
          >
            <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>Next</Text>
            <Feather name="chevron-right" size={16} color={colors.primaryForeground} />
          </Pressable>
        ) : (
          // The last step: Back and the one way out, side by side.
          FINISH.mobile.actions.map((action) => (
            <Pressable
              key={action.key}
              testID={`tour-finish-${action.key}`}
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => goTo(action.key)}
              style={[styles.button, { backgroundColor: colors.primary }]}
            >
              <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>{action.label}</Text>
            </Pressable>
          ))
        )}
      </View>

      {!isLast ? (
        <Pressable testID="tour-skip" accessibilityRole="button" hitSlop={12} onPress={() => void finish()} style={styles.skip}>
          <Text style={[styles.skipText, { color: colors.mutedForeground }]}>Skip</Text>
        </Pressable>
      ) : null}
    </View>
  );

  return (
    // A plain overlay over the whole app, not a native Modal: iOS silently refuses to present a modal while another screen change or
    // modal is in flight, which left the tour invisible. Skip is always on the card, and the Android back button skips it too.
    <View style={styles.overlay} pointerEvents="box-none">
      <View style={styles.fill} testID="tour-overlay">
        {ring ? (
          <>
            {/* One dimming layer with a rounded opening of the ring's own radius: no square corners behind the border. */}
            <Svg width={width} height={height} style={StyleSheet.absoluteFill} testID="tour-dim">
              <Path d={dimPathWithHole(width, height, ring)} fill={DIM} fillRule="evenodd" />
            </Svg>
            <View
              testID="tour-ring"
              pointerEvents="none"
              style={[styles.ring, { left: ring.x, top: ring.y, width: ring.width, height: ring.height, borderColor: colors.primary }]}
            />
            <View style={[styles.cardAnchor, { bottom: height - bar.y + 12 }]}>{card}</View>
          </>
        ) : (
          <>
            <View style={[styles.dim, StyleSheet.absoluteFill]} />
            <View style={[styles.cardAnchor, styles.centered]}>{card}</View>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 9999, elevation: 9999 },
  fill: { flex: 1 },
  dim: { position: "absolute", backgroundColor: DIM },
  ring: { position: "absolute", borderWidth: 3, borderRadius: RING_RADIUS },
  cardAnchor: { position: "absolute", left: 0, right: 0, paddingHorizontal: 16 },
  centered: { top: 0, bottom: 0, justifyContent: "center" },
  card: { borderRadius: 18, borderWidth: 2, padding: 18, gap: 8 },
  dots: { flexDirection: "row", justifyContent: "center", gap: 4, marginBottom: 4 },
  dot: { height: 6, borderRadius: 3 },
  title: { fontSize: 19, fontFamily: "Inter_700Bold" },
  text: { fontSize: 14, lineHeight: 21, fontFamily: "Inter_400Regular" },
  count: { fontSize: 12, fontFamily: "Inter_600SemiBold", textAlign: "center", marginTop: 2 },
  row: { flexDirection: "row", gap: 10, marginTop: 6 },
  button: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, borderRadius: 12, paddingVertical: 12 },
  outline: { borderWidth: 1 },
  buttonText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  skip: { alignItems: "center", paddingVertical: 4 },
  skipText: { fontSize: 14, fontFamily: "Inter_500Medium" },
});
