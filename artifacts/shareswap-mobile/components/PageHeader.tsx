import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NotificationBell } from "@/components/NotificationBell";
import { useColors } from "@/hooks/useColors";
import { leaveScreen } from "@/lib/leaveScreen";

// The one white page banner, the same on every screen: a "<" back button, the title (left-aligned, 20px) and the notification bell.
// It is the "List an Item" header; give a page its title here instead of drawing its own banner.
export function PageHeader({
  title,
  onBack,
  left,
  right,
  backTestID,
  icon,
  subtitle,
}: {
  title: string;
  /** Replaces the default back (the screen before this one, or the home tab when there is none). */
  onBack?: () => void;
  /** Replaces the whole back button (a screen with its own back handling). */
  left?: React.ReactNode;
  /** Replaces the notification bell; pass null for nothing. */
  right?: React.ReactNode;
  backTestID?: string;
  /** A page's own icon, shown in a tinted square before the title. */
  icon?: { name: React.ComponentProps<typeof Feather>["name"]; color: string; background: string };
  /** A line under the title. */
  subtitle?: string;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const topPad = Platform.OS === "web" ? 67 : insets.top;

  return (
    <View style={[styles.header, { paddingTop: topPad + 12 }]}>
      <View style={styles.row}>
        {left ?? (
          <Pressable
            testID={backTestID}
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={onBack ?? (() => leaveScreen(router))}
            hitSlop={8}
            style={styles.backBtn}
          >
            <Feather name="chevron-left" size={24} color={colors.foreground} />
          </Pressable>
        )}
        {icon ? (
          <View style={[styles.iconWrap, { backgroundColor: icon.background }]}>
            <Feather name={icon.name} size={20} color={icon.color} />
          </View>
        ) : null}
        <View style={styles.titles}>
          <Text style={[styles.title, { color: colors.foreground }]} numberOfLines={1} accessibilityRole="header">{title}</Text>
          {subtitle ? <Text style={[styles.subtitle, { color: colors.mutedForeground }]} numberOfLines={1}>{subtitle}</Text> : null}
        </View>
        {right === undefined ? <NotificationBell /> : right}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: 16,
    paddingBottom: 14,
    backgroundColor: "#fff",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "transparent",
    gap: 4,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  backBtn: { width: 32, alignItems: "center" },
  iconWrap: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  titles: { flex: 1 },
  subtitle: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 1 },
  title: { fontSize: 20, letterSpacing: -0.4, fontFamily: "Inter_700Bold" },
});
